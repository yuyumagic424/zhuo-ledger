/**
 * 截图识别：支付截图 → 结构化交易草稿。
 *
 * 边界与分类模块一致：**AI 只产出草稿，不写库**。识别的结果会变成
 * `RawRecord`，交给 `importRecords` 走完整条确定性管线（查重 → 分类 → 分档），
 * 用户在审核页确认后才可能入库。
 *
 * 三个刻意的设计：
 *
 * 1. **一次一张图，不是一次一堆图**。多图塞进一个请求，模型会把两张图的
 *    余额、优惠行混进来；一张一请求，失败也只丢一张。
 * 2. **让模型输出「元」的字符串**。模型算「分」必错（`18.5` → `1850` 有时
 *    写成 `185`），而 `parseAmountToCents` 已经在导入链路上验证过一年真实数据。
 * 3. **缺日期用今天**。截图里最常见的信息是「刚刚」「12:31」，没有年月日；
 *    与其丢掉这笔，不如按今天记，用户在审核页能看到日期并改。
 */

import { centsToYuan, parseAmountToCents } from '../normalize/money'
import { parseDateTime } from '../normalize/datetime'
import { normalizeMerchant } from '../normalize/merchant'
import { toDataUrl } from '../util/base64'
import { t } from '../../i18n/strings'

import type { FlowType, RawRecord } from '../model/types'
import type { ChatPort } from './types'

/** 一张图 */
export interface VisionImage {
  /** `data:image/png;base64,...` */
  dataUrl: string
  /** 只用于提示与排查 */
  name?: string
}

/** 识别出的一笔，已经过金额/时间归一化 */
export interface VisionDraft {
  occurredAt: string
  date: string
  merchant: string
  merchantKey: string
  amountCents: number
  flowType: FlowType
  description?: string
  note?: string
  externalId?: string
  purchase?: PurchaseEvidence
  /** 模型原始输出的一行，排查用 */
  rawText: string
  /** 这笔来自第几张图（多图识别时用于关联附件） */
  imageIndex?: number
}

interface PurchaseEvidence {
  kind: 'order' | 'payment'
  platform: string
  orderId?: string
  orderedAt?: string
  paidAt?: string
  paymentId?: string
}

export interface VisionParseResult {
  drafts: VisionDraft[]
  /** 行级问题（时间认不出、金额为 0、重复） */
  warnings: string[]
}

export interface VisionDeps {
  port: ChatPort
  model: string
  /** 注入当前时间，测试可重现 */
  now?: () => string
  concurrency?: number
  onProgress?: (done: number, total: number) => void
}

export interface VisionResult {
  drafts: VisionDraft[]
  /** 实际发出的请求数（= 图片数） */
  batches: number
  warnings: string[]
}

/** 同时飞几张图。截图识别是重请求，2 路足够，也不容易触发限流 */
const DEFAULT_CONCURRENCY = 2

/** 单张图最多收多少笔，防止模型把整年账单背出来 */
const MAX_DRAFTS_PER_IMAGE = 80

function defaultNow(): string {
  return new Date().toISOString()
}

function pad2(value: string): string {
  return value.padStart(2, '0')
}

// ============================================================
// Prompt
// ============================================================

/**
 * 截图识别 prompt。
 *
 * 「按视觉顺序」「不要合并多笔」这两条是实测出来的：账单列表截图里
 * 模型天然想汇总成「共 5 笔」，那样金额就变成了总额，与逐笔对不上。
 */
export function buildVisionPrompt(today: string): string {
  return [
    '从这张支付截图里抽取每一笔交易明细。',
    '',
    `今天是 ${today}。截图里没有年份就按今年算，只有时间就按今天算。`,
    '',
    '## 输出格式',
    '只输出 JSON，不要解释：',
    '{"t":[{"t":"2026-03-02 12:31","m":"瑞幸咖啡","a":"18.00","d":"支出","c":"餐饮","n":""}]}',
    '',
    '字段：t=时间，m=商户/对方，a=金额（元，正数，字符串），d=收支，c=分类提示，n=备注',
    '',
    '电商订单与扣款可额外给出 kind（order 或 payment）、platform（购物平台，不是付款工具）、orderId、orderedAt、paidAt、paymentId（明确标出的付款工具交易号）。',
    '只有截图明确标注的平台订单号，才填 orderId；支付宝／微信支付交易号、商户流水号不要填作平台订单号。',
    'orderedAt / paidAt 只抄各自明确的完整日期，不用今天补全，不拿预计扣款、还款、物流时间充当支付时间。',
    '已成立、待收货的先用后付／月付订单用 kind=order，即便尚未实扣也用下单时间和应付金额；购物车、待付款未成立、已取消订单不要输出。已发生的扣款用 kind=payment。',
    '',
    '## 规则',
    '- 截图里有几笔就输出几笔，按从上到下的顺序，不要合并、不要汇总。',
    '- 只抽真实发生的交易或已成立的订单。余额、可用额度、优惠券、积分、还款提醒、广告，一律不要。',
    '- 金额只填数字，不带 ¥ 和正负号；支出和收入靠 d 区分。',
    '- d 只能填：支出 / 收入 / 退款 / 转账。默认是支出。',
    '- 商户名照抄截图原文，看不清就留空，不要编。',
    '- c 从这些里选一个：餐饮 / 交通 / 购物 / 医疗 / 娱乐 / 居住 / 通讯 / 教育 / 人情 / 其他，判断不了就留空。',
    '- 截图里没有任何交易（比如只是一张余额页），输出 {"t":[]}。',
  ].join('\n')
}

// ============================================================
// 响应解析
// ============================================================

/** 从可能带 markdown 围栏 / 前后废话的文本里剥出 JSON 主体 */
function extractJson(text: string): unknown {
  const trimmed = text.trim()
  const fenced = /```(?:json|JSON)?\s*([\s\S]*?)\s*```/.exec(trimmed)
  const body = fenced === null ? trimmed : (fenced[1] ?? '').trim()

  const direct = tryParse(body)
  if (direct !== null) return direct

  // 模型常在 JSON 前后写一句「识别结果如下：」
  const starts = [body.indexOf('{'), body.indexOf('[')].filter((index) => index >= 0)
  if (starts.length === 0) return null
  const start = Math.min(...starts)
  const end = Math.max(body.lastIndexOf('}'), body.lastIndexOf(']'))
  if (end <= start) return null
  return tryParse(body.slice(start, end + 1))
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

/** 取出条目数组：`{t:[...]}` / `{items:[...]}` / 裸数组 */
function rowsOf(root: unknown): Record<string, unknown>[] {
  const list = Array.isArray(root)
    ? root
    : root !== null && typeof root === 'object'
      ? ((root as Record<string, unknown>).t ??
        (root as Record<string, unknown>).items ??
        (root as Record<string, unknown>).list)
      : null

  if (!Array.isArray(list)) {
    // 模型只回了一笔的对象：也当数组收
    if (root !== null && typeof root === 'object' && !Array.isArray(root)) {
      return [root as Record<string, unknown>]
    }
    return []
  }

  return list.filter(
    (item): item is Record<string, unknown> => item !== null && typeof item === 'object',
  )
}

function textOf(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return ''
}

/** 收支词 → flowType；认不出默认支出（截图绝大多数是消费） */
export function resolveVisionFlow(raw: string): FlowType {
  const text = raw.trim().toLowerCase()
  if (text === '') return 'expense'
  if (['退款', '冲销', 'refund'].some((word) => text.includes(word))) return 'refund'
  if (['不计收支', '转账', 'transfer'].some((word) => text.includes(word))) return 'transfer'
  if (['收入', '收款', '入账', 'income', '+'].some((word) => text.includes(word))) {
    return 'income'
  }
  // 单独的英文 in（模型的简写）：不能直接用 includes('in')——'spending'、
  // 'dining' 都含这个子串，会把支出整批判成收入，净额差一倍。
  if (/(?:^|[^a-z])in(?:[^a-z]|$)/.test(text)) return 'income'
  return 'expense'
}

/**
 * 时间补全：完整日期 → 直接解析；`03-02` / `12:31` → 借今天的年份/日期。
 *
 * 认不出返回 null，由调用方退到「今天 00:00」并记 warning——
 * 丢一笔比记错日期更糟，日期用户能在审核页改。
 */
export function resolveVisionTime(raw: string, today: string): string | null {
  const text = raw
    .trim()
    .replace(/[年月]/g, '-')
    .replace(/日/g, '')
    .replace(/[.．]/g, '-')
    .replace(/\s+/g, ' ')
  if (text === '') return null

  const direct = parseDateTime(text)
  if (direct !== null) return direct

  const monthDay = /^(\d{1,2})[-/](\d{1,2})$/.exec(text)
  if (monthDay !== null) {
    const year = today.slice(0, 4)
    return parseDateTime(`${year}-${pad2(monthDay[1]!)}-${pad2(monthDay[2]!)}`)
  }

  const clock = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text)
  if (clock !== null) {
    return parseDateTime(
      `${today} ${pad2(clock[1]!)}:${clock[2]!}:${clock[3] ?? '00'}`,
    )
  }

  return null
}

/** 金额：数字直接按「元」处理，字符串走统一的金额解析 */
function resolveAmount(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null
    return parseAmountToCents(raw.toFixed(2))
  }
  if (typeof raw !== 'string' || raw.trim() === '') return null

  // 模型常写成「18元」「¥18.00」「-18.50」：
  // - 尾部「元 / 圆 / 整」解析器不认，先去掉；
  // - 带负号的支出很常见，金额取绝对值，方向交给收支词，不能因此丢整笔。
  const text = raw.trim().replace(/[元圆整]+$/, '').trim()
  if (text === '') return null
  const cents = parseAmountToCents(text)
  if (cents === null) return null
  return Math.abs(cents)
}

function purchaseOf(row: Record<string, unknown>): PurchaseEvidence | undefined {
  const kind = textOf(row, ['kind']).toLowerCase()
  if (kind !== 'order' && kind !== 'payment') return undefined
  const platform = textOf(row, ['platform']).normalize('NFKC').toLowerCase()
  if (!/^[\p{L}\p{N}][\p{L}\p{N} -]{0,31}$/u.test(platform)) return undefined
  const rawId = row.orderId
  const orderId = typeof rawId === 'string' && /^[A-Za-z0-9-]{6,64}$/.test(rawId.trim())
    ? rawId.trim() : undefined
  const completeDate = (key: string): string | undefined => {
    const value = textOf(row, [key])
    if (!/^\d{4}[-/年]\d{1,2}[-/月]\d{1,2}/.test(value)) return undefined
    return resolveVisionTime(value, '') ?? undefined
  }
  const orderedAt = completeDate('orderedAt')
  const paidAt = completeDate('paidAt')
  const receipt = row.paymentId
  const paymentId = typeof receipt === 'string' && /^[A-Za-z0-9-]{6,96}$/.test(receipt.trim()) ? receipt.trim() : undefined
  return {
    kind,
    platform,
    ...(orderId === undefined ? {} : { orderId }),
    ...(orderedAt === undefined ? {} : { orderedAt }),
    ...(paidAt === undefined ? {} : { paidAt }),
    ...(paymentId === undefined ? {} : { paymentId }),
  }
}

function draftKey(draft: VisionDraft): string {
  const purchase = draft.purchase
  if (purchase !== undefined) {
    // Keep order and payment evidence separate until reconciliation; matching
    // date/merchant/amount alone must never hide a distinct platform order.
    return [
      purchase.kind, purchase.platform, purchase.orderId ?? '',
      draft.occurredAt, draft.amountCents, draft.merchantKey, purchase.paymentId ?? draft.externalId ?? '',
    ].join('|')
  }
  return [
    draft.occurredAt.slice(0, 16),
    String(draft.amountCents),
    draft.merchantKey,
    draft.flowType,
  ].join('|')
}

/**
 * 模型响应 → 草稿列表。纯函数，**永不抛错**。
 *
 * 每条都尽量留下：金额为 0 或负数才丢弃（金额是唯一不能猜的字段）。
 */
export function parseVisionResponse(
  content: string,
  opts: { today?: string } = {},
): VisionParseResult {
  const today = (opts.today ?? new Date().toISOString()).slice(0, 10)
  const warnings: string[] = []
  const drafts: VisionDraft[] = []
  const seen = new Set<string>()

  const root = extractJson(content)
  if (root === null) {
    return { drafts, warnings: ['模型返回的不是 JSON，无法识别'] }
  }

  const rows = rowsOf(root)
  if (rows.length === 0) return { drafts, warnings }

  let badAmount = 0
  let badTime = 0
  let duplicates = 0

  for (const row of rows.slice(0, MAX_DRAFTS_PER_IMAGE)) {
    const amountCents = resolveAmount(row.a ?? row.amount ?? row['金额'] ?? row.money)
    if (amountCents === null || amountCents <= 0) {
      badAmount += 1
      continue
    }

    const purchase = purchaseOf(row)
    const timeText = textOf(row, ['t', 'time', 'date', '时间', '日期'])
    const occurredAt = (purchase?.kind === 'order' ? purchase.orderedAt : purchase?.paidAt)
      ?? resolveVisionTime(timeText, today)
    if (occurredAt === null) badTime += 1

    const merchant = textOf(row, ['m', 'merchant', '商户', '对方', 'name', 'title'])
    const description = textOf(row, ['desc', 'description', '商品', '摘要', 'item'])
    const note = textOf(row, ['n', 'note', '备注'])
    const externalId = textOf(row, ['id', 'orderNo', '单号', '交易号'])

    const draft: VisionDraft = {
      occurredAt: occurredAt ?? `${today}T00:00:00`,
      date: (occurredAt ?? today).slice(0, 10),
      merchant: merchant === '' ? description : merchant,
      merchantKey: normalizeMerchant(merchant === '' ? description : merchant),
      amountCents,
      flowType: resolveVisionFlow(textOf(row, ['d', 'direction', 'flow', '收支', '类型'])),
      rawText: JSON.stringify(row).slice(0, 500),
    }
    if (description !== '' && description !== draft.merchant) draft.description = description
    if (note !== '') draft.note = note
    if (externalId !== '') draft.externalId = externalId
    if (purchase !== undefined && draft.flowType === 'expense') draft.purchase = purchase

    const key = draftKey(draft)
    if (seen.has(key)) {
      duplicates += 1
      continue
    }
    seen.add(key)
    drafts.push(draft)
  }

  if (badAmount > 0) warnings.push(t('warn.vision.badAmount', { n: badAmount }))
  if (badTime > 0) warnings.push(t('warn.vision.badTime', { n: badTime }))
  if (duplicates > 0) warnings.push(t('warn.vision.duplicates', { n: duplicates }))

  return { drafts, warnings }
}

// ============================================================
// 草稿 → RawRecord
// ============================================================

/** flowType → 账单里的「收/支」写法 */
function flowWord(flow: FlowType): string {
  if (flow === 'income' || flow === 'refund') return '收入'
  if (flow === 'expense') return '支出'
  return '不计收支'
}

/**
 * 草稿 → 原始行。字段名用通用来源的统一字段名，下游由 `to-txn` 映射。
 *
 * `rowNo` 从 `startRow` 开始递增：同一批多张截图共用一个 batchId，
 * 行号不能重复，否则 `Txn.id` 会撞车。
 */
export function draftsToRecords(
  drafts: VisionDraft[],
  startRow = 1,
  attachmentsByImage?: Map<number, string[]>,
): RawRecord[] {
  return drafts.map((draft, offset) => {
    const fields: Record<string, string> = {
      交易时间: draft.occurredAt,
      交易对方: draft.merchant,
      '金额(元)': centsToYuan(draft.amountCents),
      '收/支': flowWord(draft.flowType),
    }
    if (draft.flowType === 'refund') fields['交易状态'] = '已退款'
    if (draft.description !== undefined) fields['商品'] = draft.description
    if (draft.note !== undefined) fields['备注'] = draft.note
    if (draft.externalId !== undefined) fields['交易号'] = draft.externalId
    if (draft.purchase !== undefined) {
      fields['购物凭据类型'] = draft.purchase.kind
      fields['购物平台'] = draft.purchase.platform
      if (draft.purchase.orderId !== undefined) fields['平台订单号'] = draft.purchase.orderId
      if (draft.purchase.orderedAt !== undefined) fields['下单时间'] = draft.purchase.orderedAt
      if (draft.purchase.paidAt !== undefined) fields['扣款时间'] = draft.purchase.paidAt
      if (draft.purchase.paymentId !== undefined) fields['支付凭据号'] = draft.purchase.paymentId
    }

    const record: RawRecord = {
      batchId: '',
      rowNo: startRow + offset,
      fields,
      rawText: draft.rawText,
    }

    // 同一张图识别出多笔时，每笔都挂同一张原图：用户点任意一笔都能看到付款截图
    const attachments =
      draft.imageIndex === undefined ? undefined : attachmentsByImage?.get(draft.imageIndex)
    if (attachments !== undefined && attachments.length > 0) {
      record.attachments = [...attachments]
    }
    return record
  })
}

// ============================================================
// 编排
// ============================================================

/**
 * 逐张识别。
 *
 * 单张失败只记 warning，其余照常返回：截图识别是增强功能，一张糊图
 * 不该让用户重传全部。
 */
export async function recognizeScreenshots(
  images: VisionImage[],
  deps: VisionDeps,
): Promise<VisionResult> {
  const now = deps.now ?? defaultNow
  const today = now().slice(0, 10)
  const prompt = buildVisionPrompt(today)
  const warnings: string[] = []
  const drafts: VisionDraft[] = []
  const seen = new Set<string>()

  if (images.length === 0) return { drafts, batches: 0, warnings }

  const concurrency = Math.min(images.length, Math.max(1, deps.concurrency ?? DEFAULT_CONCURRENCY))
  let cursor = 0
  let done = 0
  /** 跨图重复：用户常常把同一条账单截两次 */
  let crossDuplicates = 0

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= images.length) return

      const image = images[index]!
      const label = image.name ?? t('warn.vision.imageN', { n: index + 1 })

      try {
        const response = await deps.port.chat({
          model: deps.model,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: image.dataUrl } },
              ],
            },
          ],
          temperature: 0,
          json: true,
        })

        const parsed = parseVisionResponse(response.content, { today })
        for (const warning of parsed.warnings) {
          warnings.push(t('common.joinColon', { a: label, b: warning }))
        }

        for (const draft of parsed.drafts) {
          const key = draftKey(draft)
          if (seen.has(key)) {
            crossDuplicates += 1
            continue
          }
          seen.add(key)
          // 记住来自哪张图：上层据此把截图路径挂到每一笔上
          draft.imageIndex = index
          drafts.push(draft)
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        warnings.push(t('warn.vision.failed', { label, reason: message }))
      }

      done += 1
      if (deps.onProgress !== undefined) deps.onProgress(done, images.length)
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker))

  if (crossDuplicates > 0) {
    warnings.push(t('warn.vision.crossDuplicates', { n: crossDuplicates }))
  }

  return { drafts, batches: images.length, warnings }
}

/** 把本地图片字节转成 `VisionImage`（UI 层用，放这里省一层依赖） */
export function imageOfBytes(mime: string, bytes: Uint8Array, name?: string): VisionImage {
  return name === undefined
    ? { dataUrl: toDataUrl(mime, bytes) }
    : { dataUrl: toDataUrl(mime, bytes), name }
}
