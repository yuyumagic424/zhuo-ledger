/**
 * RawRecord → Txn 归一化。
 *
 * 职责边界：只做「平台字段映射 + 调归一化函数」，不判删不删、不查库、不分类。
 * 返回 null 表示这条没法归一化（时间或金额解析不出来），由调用方记入 failedRows。
 *
 * 列名容错：账单导出的表头在全角/半角括号、全角空格、全角斜杠上并不统一
 * （`金额（元）` / `金额(元)` 都真实存在），所以匹配列名时先做规范化再比。
 */

import {
  buildDedupKey,
  buildFingerprint,
  normalizeMerchant,
  parseAmountToCents,
  parseDateTime,
  resolveFlowType,
} from '../normalize'
import { purchaseKey, readPurchase, stampPurchase } from '../purchase/reconcile'
import { resolveAccount } from '../account/resolve'
import { toHalfWidth } from '../normalize/text'
import { locale, t } from '../../i18n/strings'

import type { Direction, RawRecord, SourceId, Txn } from '../model/types'

export interface ToTxnContext {
  batchId: string
  /** 账户 ID，参与指纹计算；不传时用 'external' 兜底 */
  accountId?: string
}

/** 没识别出账户时参与指纹的兜底值。必须稳定——改了会让全库指纹失配 */
const FALLBACK_ACCOUNT_ID = 'external'

// ============================================================
// 字段映射表
// ============================================================

/** 目标字段名，同时也是 FIELD_MAPS 的键 */
type FieldKey =
  | 'externalId'
  | 'occurredAt'
  | 'merchant'
  | 'description'
  | 'amount'
  | 'flow'
  | 'status'
  | 'payMethod'
  | 'note'
  /** 交易类型：区分个人转账与真实商户消费（只有微信有这一列） */
  | 'tradeType'
  /** 成功退款金额（元）：支付宝有这一列，用于识别全额 / 部分退款 */
  | 'refundAmount'

/** 每个目标字段对应的候选列名，按优先级排列（取第一个存在且非空的） */
type FieldMap = Record<FieldKey, readonly string[]>

/** 支付宝账单（见 docs/design.md 5.2） */
const ALIPAY_FIELDS: FieldMap = {
  // 2026 版把「交易号」改成了「交易订单号」，三种写法都要认
  externalId: ['交易订单号', '交易号', '支付宝交易号'],
  // 2026 版只有「交易时间」，不再有付款时间 / 交易创建时间
  occurredAt: ['交易时间', '付款时间', '交易创建时间'],
  merchant: ['交易对方'],
  // 2026 版把「商品名称」改成了「商品说明」
  description: ['商品说明', '商品名称'],
  // 真实导出既有「金额（元）」，也有改过名的「交易金额（元）」
  amount: ['金额（元）', '金额(元)', '金额', '交易金额（元）', '交易金额(元)', '交易金额'],
  flow: ['收/支'],
  status: ['交易状态'],
  payMethod: ['收/付款方式'],
  note: ['备注'],
  /**
   * 支付宝没有「交易类型」列，但 2026 版多了一列「交易分类」（餐饮美食 /
   * 日用百货 / 服饰装扮 …）。它是平台自己的一级归类，正好当分类器的兜底，
   * 所以借 `tradeType` 通道带下去——不新加字段，也不改类型契约。
   */
  tradeType: ['交易分类'],
  refundAmount: ['成功退款（元）', '成功退款(元)', '成功退款'],
}

/** 微信账单（见 docs/design.md 5.3） */
const WECHAT_FIELDS: FieldMap = {
  externalId: ['交易单号'],
  occurredAt: ['交易时间', '交易日期'],
  merchant: ['交易对方'],
  description: ['商品'],
  amount: ['金额(元)', '金额（元）', '金额'],
  flow: ['收/支'],
  status: ['当前状态'],
  payMethod: ['支付方式'],
  note: ['备注'],
  tradeType: ['交易类型'],
  // 微信没有「成功退款」列，退款体现在「当前状态」上
  refundAmount: [],
}

/**
 * 通用来源的统一字段名。
 *
 * 通用 CSV 解析器、银行流水解析器、手动录入、截图识别都**在解析器里就把列名
 * 收敛成这套字段名**（见 `ingest/columns.ts` 的别名表），所以这里只需要
 * 一套映射。好处：新增一个 App 只需往别名表加一行，不用碰归一化。
 */
const CANONICAL_FIELDS: FieldMap = {
  externalId: ['交易号', '交易单号', '订单号', '交易流水号', '流水号'],
  occurredAt: ['交易时间', '交易日期', '付款时间', '日期'],
  merchant: ['交易对方', '对方户名', '商户名称', '商户'],
  description: ['商品', '商品名称', '摘要', '用途'],
  amount: ['金额(元)', '金额', '交易金额', '实付金额'],
  flow: ['收/支', '收支', '方向'],
  status: ['交易状态', '当前状态', '状态'],
  payMethod: ['支付方式', '付款方式'],
  note: ['备注', '附言'],
  tradeType: ['交易类型', '业务类型', '类型'],
  refundAmount: ['成功退款(元)', '退款金额'],
}

/**
 * 来源 → 字段映射。
 *
 * 平台专属的支付宝/微信有各自的表头；其余来源统一走 CANONICAL_FIELDS。
 * 没有列在这张表里的来源一律返回 null（坏行），保证不会静默按错的列名解析。
 */
const FIELD_MAPS: Partial<Record<SourceId, FieldMap>> = {
  alipay: ALIPAY_FIELDS,
  wechat: WECHAT_FIELDS,
  meituan: CANONICAL_FIELDS,
  douyin: CANONICAL_FIELDS,
  jd: CANONICAL_FIELDS,
  taobao: CANONICAL_FIELDS,
  pdd: CANONICAL_FIELDS,
  cmb: CANONICAL_FIELDS,
  bank: CANONICAL_FIELDS,
  manual: CANONICAL_FIELDS,
  screenshot: CANONICAL_FIELDS,
  generic: CANONICAL_FIELDS,
}

// ============================================================
// 列名匹配
// ============================================================

/**
 * 列名规范化：全角括号 → 半角、全角斜杠 → 半角、去掉所有空白与 BOM。
 * 只用于比较，不用于输出。
 */
function canonKey(name: string): string {
  return name
    .replace(/\uFEFF/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/／/g, '/')
    .replace(/[\s\u3000]+/g, '')
}

/** 把一行原始字段建成「规范化列名 → 值」的索引，重复列名保留第一个 */
function indexFields(fields: Record<string, string>): Map<string, string> {
  const index = new Map<string, string>()
  for (const key of Object.keys(fields)) {
    const canon = canonKey(key)
    if (index.has(canon)) continue
    index.set(canon, (fields[key] ?? '').trim())
  }
  return index
}

/** 按优先级取第一个「列存在且非空」的值，都没有则返回空串 */
function pick(index: Map<string, string>, aliases: readonly string[]): string {
  for (const alias of aliases) {
    const value = index.get(canonKey(alias))
    if (value !== undefined && value !== '') return value
  }
  return ''
}

// ============================================================
// 归一化
// ============================================================

/** 支付宝/微信用 `/` 表示「无内容」，全角 `／` 同样要清掉 */
function isSlashPlaceholder(value: string): boolean {
  return toHalfWidth(value).trim() === '/'
}

/** 支付宝/微信用 `/` 表示「无对方」，不要留成商户名 */
function cleanMerchant(value: string): string {
  return isSlashPlaceholder(value) ? '' : value
}

function optional(value: string): string | undefined {
  return value === '' ? undefined : value
}

/** 分 → 「12.34」显示文本；只用于 note 文案，不参与金额计算 */
function formatCents(cents: number): string {
  const fen = Math.abs(cents % 100)
  return `${Math.trunc(cents / 100)}.${String(fen).padStart(2, '0')}`
}

// ============================================================
// 微信个人交易
// ============================================================

/**
 * 微信里属于「个人之间收付款」的交易类型。
 *
 * 这些行在 `收/支` 列上照样是「收入」或「支出」，光看那一列会把亲戚朋友间的
 * 转账当成真实收支算进去（一个月可能几千元），只能靠交易类型区分。
 *
 * 判据只有这一份白名单：**不能**再用「商户单号为空 / 为 `/`」来猜，
 * 真实商户消费（`商户消费` + 商户单号 `/`）会被误判成个人转账而整笔丢掉。
 */
const WECHAT_PERSONAL_TRADE_TYPES: readonly string[] = [
  '转账',
  '赞赏码',
  '微信红包',
  '群收款',
  '二维码收款',
]

/**
 * 微信个人交易判定：`交易类型` 精确属于个人收付款类型。
 *
 * 例外：`收入` 且状态含「退款」的是退款入账（真实样本里「拼多多平台商户-退款」
 * 商户单号就是 `/`，但那是平台把钱退回来），不能当个人转账。
 *
 * 但「转账-退款」是反例：它冲销的是一笔**本来就不计收支**的转账，
 * 按退款入账留下来就凭空多出一笔收入。所以以「转账」开头的交易类型
 * 在例外判定**之前**直接返回 true。
 */
function isWechatPersonalTransfer(tradeType: string, flowRaw: string, status: string): boolean {
  const type = toHalfWidth(tradeType).trim()

  // 「转账」「转账-退款」都属于转账类：钱怎么来回都不进收支统计
  if (type === '转账' || type.startsWith('转账-')) return true

  // 精确相等不够：真实账单里红包写作「微信红包（单发）」「微信红包（群红包）」，
  // 全在括号里，`includes` 精确匹配永远不命中，那几笔会被当成真实收支。
  const personal = WECHAT_PERSONAL_TRADE_TYPES.some(
    (item) => type === item || type.startsWith(`${item}(`) || type.startsWith(`${item}（`),
  )
  if (!personal) return false

  const isRefundIncome = toHalfWidth(flowRaw).trim() === '收入' && status.includes('退款')
  return !isRefundIncome
}

/** 全额退款覆盖到 sourceStatus 的标记，与 resolveFlowType 的退款关键词对齐 */
const FULL_REFUND_STATUS = '已全额退款'

/** 部分退款在 tags 里的标记 */
const PARTIAL_REFUND_TAG = '部分退款'

/**
 * 一条原始记录 → 一个待审核 Txn。
 *
 * - 时间、金额任一解析失败都返回 null（金额转分失败时不能猜）
 * - **金额为负直接返回 null**：负号可能是退款、冲正或导出错误，猜方向会把
 *   一笔 −100 的异常写成 +100 的正常支出，所以只记坏行，不 `Math.abs`
 * - `id` 用 `${batchId}:${rowNo}`，同一批次内稳定可重现
 * - `sourceStatus` 必须带上：变更检测（成功 → 已退款）靠它
 */
export function rawToTxn(raw: RawRecord, source: SourceId, ctx: ToTxnContext): Txn | null {
  const map = FIELD_MAPS[source]
  if (map === undefined) return null

  const index = indexFields(raw.fields ?? {})

  const occurredAt = parseDateTime(pick(index, map.occurredAt))
  if (occurredAt === null) return null

  const parsedAmount = parseAmountToCents(pick(index, map.amount))
  // 负数不猜方向：交给调用方记入 failedRows，warning 会写明「金额为负」
  if (parsedAmount === null || parsedAmount < 0) return null
  const amountCents = parsedAmount

  const merchant = cleanMerchant(pick(index, map.merchant))
  const merchantKey = normalizeMerchant(merchant)

  const flowRaw = pick(index, map.flow)
  const rawStatus = pick(index, map.status)

  // 「成功退款（元）」是状态线索，不是另一条实际发生的退款记录。
  // 不覆盖明确的关单或失败状态，以免把未付款的记录算成支出。
  const refundCents = parseAmountToCents(pick(index, map.refundAmount))
  const refundedCents = refundCents !== null && refundCents > 0 ? refundCents : 0
  const isFullRefund = refundedCents > 0 && refundedCents >= amountCents
  const isPartialRefund = refundedCents > 0 && refundedCents < amountCents
  const rawDrop = resolveFlowType(flowRaw, rawStatus).dropReason
  const sourceStatus = isFullRefund && rawDrop !== 'closed' && rawDrop !== 'invalid'
    ? FULL_REFUND_STATUS
    : rawStatus

  const { flowType: resolvedFlowType } = resolveFlowType(flowRaw, sourceStatus)

  // 微信的个人转账/收款在「收/支」列上与真实商户消费长得一样，必须再按
  // 「交易类型」纠一次，否则会被算进收支统计。
  const flowType =
    source === 'wechat' &&
    isWechatPersonalTransfer(pick(index, map.tradeType), flowRaw, sourceStatus)
      ? 'transfer'
      : resolvedFlowType

  const externalId = optional(pick(index, map.externalId)) ?? null
  // direction 是钱的**实际流向**，与 flowType 解耦：个人收款（+920.00）虽然
  // 不计收支，钱确实是进来的，仍为 'in'。平台没写方向时按「出」兜底。
  const direction: Direction = toHalfWidth(flowRaw).trim() === '收入' ? 'in' : 'out'
  const accountId = ctx.accountId ?? FALLBACK_ACCOUNT_ID

  const tags: string[] = []
  if (isPartialRefund) tags.push(PARTIAL_REFUND_TAG)

  const txn: Txn = {
    id: `${ctx.batchId}:${raw.rowNo}`,
    batchId: ctx.batchId,
    sourceRef: { source, batchId: ctx.batchId, rowNo: raw.rowNo },
    externalId,
    fingerprint: buildFingerprint({
      source,
      accountId,
      occurredAt,
      amountCents,
      direction,
      merchantKey,
    }),
    dedupKey: buildDedupKey(source, externalId) ?? '',
    occurredAt,
    date: occurredAt.slice(0, 10),
    amountCents,
    direction,
    flowType,
    merchant,
    merchantKey,
    tags,
  }

  const description = optional(pick(index, map.description))
  if (description !== undefined) txn.description = description

  const payMethod = optional(pick(index, map.payMethod))
  if (payMethod !== undefined && !isSlashPlaceholder(payMethod)) txn.payMethod = payMethod

  // 支付方式归档成账户：只写 Entry.fromAccountId，指纹保持 external 不变
  txn.accountId = resolveAccount(payMethod, source).id

  let note = optional(pick(index, map.note))
  // 微信账单用 "/"（含全角 ／）占位表示空，不能当作真实备注带进账本
  if (note !== undefined && isSlashPlaceholder(note)) note = undefined
  if (isPartialRefund) {
    const partialText = t('note.partialRefund', { amount: formatCents(refundedCents) })
    note = note === undefined ? partialText : note + (locale() === 'zh' ? '；' : '; ') + partialText
  }
  if (note !== undefined) txn.note = note

  if (sourceStatus !== '') txn.sourceStatus = sourceStatus

  // 票据附件跟着原始行走：截图录入的每一笔都要能在详情页看到原图
  if (raw.attachments !== undefined && raw.attachments.length > 0) {
    txn.attachments = [...raw.attachments]
  }

  const tradeType = pick(index, map.tradeType)
  if (tradeType !== '') txn.tradeType = tradeType
  if (flowType === 'expense' && rawDrop === undefined) {
    const evidence = readPurchase(source, (name) => pick(index, [name]), amountCents)
    if (evidence !== undefined) {
      stampPurchase(txn, evidence)
      txn.dedupKey = purchaseKey(evidence) ||
        (evidence.paymentId ? `receipt:${evidence.platform}:${evidence.paymentId}` : txn.dedupKey)
    }
  }

  return txn
}
