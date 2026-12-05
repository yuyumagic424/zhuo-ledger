/**
 * 导入管线：文件字节 → 批次 + Txn + Decision。
 *
 * 只做确定性的事：嗅探 → 解析 → 归一化 → 去重 → 分类 → 出审核建议 → 写库。
 *
 * **不写 entries**：入库要等用户审核确认（`appendEntries` 是另一个动作）。
 * 所以同一文件第二次导入时，查重完全依赖库里已有的 entries——这正是增量的核心。
 */

import { sha1Bytes, sha1Hex } from '../util/sha1'

import { locale, t, type MsgKey } from '../../i18n/strings'
import { classifyTransaction } from '../classify'
import { detectChanges } from '../change/detect'
import { resolveAccount } from '../account/resolve'
import { sniffSource } from '../ingest/sniff'
import { matchTxns } from '../match'
import { resolveFlowType } from '../normalize'
import { tierOf } from '../review'
import { planPurchases, type PurchasePlan } from '../purchase/reconcile'
import { isWechatTransferReview } from '../review/wechat-transfer'
import { matchImportedRefunds } from '../refund/import-match'
import { rawToTxn } from './to-txn'

import type { ClassifyResult } from '../classify'
import type { MatchOutcome } from '../match'
import type {
  Account,
  ChangeRecord,
  Decision,
  DropReason,
  Entry,
  ImportBatch,
  ParseInput,
  Parser,
  RawRecord,
  Repo,
  Rule,
  SourceId,
  Txn,
} from '../model/types'

export interface ImportOptions {
  /** 解析器集合，数组顺序即嗅探同分时的优先级 */
  parsers: Parser[]
  /** 用户规则；不传则从 `repo.listRules()` 读 */
  rules?: Rule[]
  /** 注入当前时间，便于测试出可重现的批次 */
  now?: () => string
}

export interface ImportStats {
  /** 原始数据行数 = parsed + failed */
  total: number
  /** 成功归一化成 Txn 的条数 */
  parsed: number
  /** 没变成 Txn 的行数（解析器跳过的 + 归一化失败的） */
  failed: number
  accept: number
  merge: number
  drop: number
  unknown: number
  /** decisions 的分档计数，加总等于 decisions.length */
  tier: { green: number; orange: number; yellow: number; red: number }
}

export interface ImportResult {
  batch: ImportBatch
  txns: Txn[]
  decisions: Decision[]
  warnings: string[]
  /** 所有没变成 Txn 的物理行号（升序去重） */
  failedRows: number[]
  /** 同一笔在平台侧变了（金额/方向/状态），M1 只记录不自动改 */
  changes?: ChangeRecord[]
  stats: ImportStats
}

/** 解析器版本，写进 ImportBatch.parserVersion。字段映射变了就升这个号 */
const PARSER_VERSION = 'm0'

/** 分类置信度低于该值认为「商户没认出来」，进黄色区 */
const MIN_CLASSIFY_CONFIDENCE = 0.5

/**
 * 指纹命中（L2）拿不到候选分时的兜底置信度。
 *
 * 必须低于 0.75：指纹按分钟粒度，命中只代表「疑似重复」，
 * 不能靠高置信度把它推进绿色区。
 */
const FINGERPRINT_SUSPECT_CONFIDENCE = 0.5

/** 一次最多在 warning 里列多少个行号 */
const MAX_LISTED_ROWS = 10

// ============================================================
// 删单理由与文案
// ============================================================

/** 用户可见的短文案，一句话。值在展示时现取，切语言不用重建已出的决策 */
const DROP_REASON_KEYS: Record<DropReason, MsgKey> = {
  duplicate: 'reason.drop.duplicate',
  card_repay: 'reason.drop.card_repay',
  wealth: 'reason.drop.wealth',
  transfer: 'reason.drop.transfer',
  closed: 'reason.drop.closed',
  refunded: 'reason.drop.refunded',
  invalid: 'reason.drop.invalid',
  coupon: 'reason.drop.coupon',
  reversal: 'reason.drop.reversal',
  self_transfer: 'reason.drop.self_transfer',
}

export function dropReasonText(reason: DropReason): string {
  return t(DROP_REASON_KEYS[reason])
}

/**
 * 「不计收支」的细分理由，按顺序命中即停：
 * 还款 → 理财 → 转账/提现/充值 → 兜底 transfer。
 */
const TRANSFER_REASON_RULES: readonly { reason: DropReason; keywords: readonly string[] }[] = [
  { reason: 'card_repay', keywords: ['还款'] },
  { reason: 'wealth', keywords: ['零钱通', '理财通', '余额宝', '基金'] },
  { reason: 'transfer', keywords: ['转账', '提现', '充值'] },
]

/**
 * 拼接用于判断转账细分的文本：交易对方 + 商品 + **交易类型**。
 *
 * 不能用支付方式：支付方式「零钱通」只是钱从哪出，
 * 不代表这笔是理财申赎——个人转账也可能用零钱通付。
 */
function transferText(txn: Txn): string {
  return [txn.merchant, txn.description ?? '', txn.tradeType ?? ''].join(' ')
}

function inferTransferDropReason(txn: Txn): DropReason {
  const text = transferText(txn)
  for (const rule of TRANSFER_REASON_RULES) {
    if (rule.keywords.some((keyword) => text.includes(keyword))) return rule.reason
  }
  return 'transfer'
}

/**
 * 归一化层给出的删单建议只取决于平台状态文本（`resolveFlowType` 的第二个参数），
 * 所以这里直接用已存进 Txn 的 sourceStatus 反推，不必再碰原始字段。
 */
function statusDropReason(txn: Txn): DropReason | undefined {
  return resolveFlowType('', txn.sourceStatus ?? '').dropReason
}

// ============================================================
// Decision
// ============================================================

/** 命中即停的规则链，顺序见任务规格（不能调换） */
function decideFor(
  txn: Txn,
  match: MatchOutcome | undefined,
  classified: ClassifyResult,
  conflicted = false,
  purchase?: PurchasePlan,
): Decision {
  const base = {
    txnId: txn.id,
    state: 'pending' as const,
    locked: false,
    origin: 'rule' as const,
    ...(conflicted ? { conflict: true } : {}),
  }

  if (purchase?.type === 'conflict') {
    return { ...base, action: 'unknown', issueGroup: 'purchase_conflict', confidence: 0.5,
      reasonText: t('reason.purchaseConflict') }
  }
  if (purchase?.type === 'duplicate') {
    return { ...base, action: 'drop', dropReason: 'duplicate', confidence: 0.99,
      reasonText: dropReasonText('duplicate') }
  }
  if (purchase?.type === 'review' && (txn.purchase?.orderId || match?.kind !== 'duplicate')) {
    const previous = purchase.previous
    return {
      ...base, action: 'unknown', issueGroup: 'purchase_review', confidence: 0.5,
      reasonText: t(previous ? 'reason.purchaseUpdate' : txn.purchase?.orderedAt ? 'reason.purchaseOrder' : 'reason.purchasePayment'),
      ...(previous === undefined ? {} : { purchaseUpdate: { id: previous.id, expected: previous } }),
      ...(purchase.options === undefined ? {} : { purchaseOptions: purchase.options }),
    }
  }

  // 1. 硬重复：同 dedupKey（强 ID）命中，或同批次内同单号重复
  if (match !== undefined && match.kind === 'duplicate') {
    return {
      ...base,
      action: 'drop',
      dropReason: 'duplicate',
      confidence: 0.99,
      // 同单号但金额/方向对不上：这是「数据打架」，不是普通重复，
      // 标 conflict 进红区，用户必须看一眼变更记录再决定
      reasonText: conflicted ? t('reason.conflicted') : dropReasonText('duplicate'),
    }
  }

  // 普通微信转账先人工判定用途，充值及其他非消费类型维持既有规则。
  if (isWechatTransferReview(txn)) {
    return {
      ...base,
      action: 'unknown',
      confidence: 0.5,
      issueGroup: 'wechat_transfer',
      reasonText: t('reason.wechatTransfer'),
    }
  }

  // 2. 不计收支：还款 / 理财 / 提现，不参与收支统计
  if (txn.flowType === 'transfer') {
    const dropReason = inferTransferDropReason(txn)
    return {
      ...base,
      action: 'drop',
      dropReason,
      confidence: 0.95,
      reasonText: dropReasonText(dropReason),
    }
  }

  // 3. 交易关闭 / 支付失败不入账；真实付款后来被退款，仍按付款日入账。
  //
  //    退款方向（flowType === 'refund'）不参与判死：那条是「退款入账」，
  //    删掉它、却保留下游那笔支出，净支出会虚高。normalize 层已经把
  //    「收入 + 退款状态」判成 refund，这里必须尊重它。
  if (txn.flowType !== 'refund') {
    const statusReason = statusDropReason(txn)
    if (statusReason !== undefined && !(statusReason === 'refunded' && txn.flowType === 'expense')) {
      return {
        ...base,
        action: 'drop',
        dropReason: statusReason,
        confidence: 0.9,
        reasonText: dropReasonText(statusReason),
      }
    }
  }

  // 4. 疑似重复（L2 指纹 / L3 模糊 / 批内指纹）：M0 没有 merge 落库能力，
  //    `merge` 会让这笔账在用户点「确认」后静默消失。标 unknown 进黄色区，
  //    用户必须显式改成「录入」或「删除」。
  if (match !== undefined && match.kind === 'candidate') {
    const scores = match.candidates.map((candidate) => candidate.score)
    const confidence =
      scores.length > 0 ? Math.max(...scores) : FINGERPRINT_SUSPECT_CONFIDENCE
    return {
      ...base,
      action: 'unknown',
      confidence,
      issueGroup: 'dup_suspect',
      candidates: match.candidates.map((candidate) => candidate.entryId),
      reasonText: t('reason.suspectDup'),
    }
  }

  // 5. 其余：录入。分类没底气时进黄色区
  const decision: Decision = { ...base, action: 'accept', confidence: classified.confidence }
  if (classified.confidence < MIN_CLASSIFY_CONFIDENCE) {
    decision.issueGroup = 'merchant_unknown'
    decision.reasonText = t('reason.unknownMerchant')
  }
  return decision
}

// ============================================================
// 成对退款
// ============================================================

/** Re-evaluate unresolved refunds without changing manually discarded or hard-duplicate rows. */
export async function reconcileImportedRefunds(txns: Txn[], decisions: Decision[], repo: Repo): Promise<void> {
  const byId = new Map(txns.map((txn) => [txn.id, txn]))
  const refunds = decisions.filter((d) => d.action !== 'drop' && !d.conflict && byId.get(d.txnId)?.flowType === 'refund')
  if (refunds.length === 0) return
  const accepted = new Set(decisions.filter((d) => d.action === 'accept' && !d.conflict).map((d) => d.txnId))
  const candidates = txns.filter((txn) => txn.flowType === 'expense' && accepted.has(txn.id))
  const posted = await repo.listEntries()
  const postedKeys = new Set(posted.map((entry) => entry.dedupKey).filter(Boolean))
  const postedFingerprints = new Set(posted.map((entry) => entry.fingerprint).filter(Boolean))
  const alreadyPosted = (d: Decision): boolean => {
    const txn = byId.get(d.txnId)!
    return txn.dedupKey !== '' ? postedKeys.has(txn.dedupKey) : postedFingerprints.has(txn.fingerprint)
  }
  const matched = matchImportedRefunds(refunds.filter((d) => !alreadyPosted(d)).map((d) => byId.get(d.txnId)!), posted, candidates)
  for (const d of refunds) {
    if (alreadyPosted(d)) {
      d.action = 'drop'
      d.state = 'pending'
      d.dropReason = 'duplicate'
      d.confidence = 0.99
      delete d.issueGroup
      delete d.candidates
      d.reasonText = dropReasonText('duplicate')
      continue
    }

    if (matched.has(d.txnId)) {
      if (d.action !== 'accept' || d.issueGroup === 'refund_unpaired') {
        d.action = 'accept'
        d.state = 'pending'
        d.confidence = 0.9
        delete d.issueGroup
        delete d.candidates
        delete d.reasonText
      }
    } else {
      d.action = 'unknown'
      d.state = 'pending'
      d.issueGroup = 'refund_unpaired'
      d.confidence = 0.5
      delete d.candidates
      d.reasonText = t('reason.refundUnpaired')
    }
  }
}

// ============================================================
// 批次
// ============================================================

function defaultNow(): string {
  return new Date().toISOString()
}

/**
 * 文件哈希，用于批次 id 与「同一文件重复导入」的快速判断。
 *
 * 用 sha1 而不是 sha256：这里不是安全场景，只需要稳定、短、跨平台。
 * 关键是不能用 `node:crypto`——移动端没有。
 */
function fileHashHex(bytes: Uint8Array): string {
  return sha1Bytes(bytes)
}

/** 批次 id 生成串行化：并发导入时「先查后返回」会撞同一个 id */
let batchIdChain: Promise<void> = Promise.resolve()

function serializeBatchId<T>(task: () => Promise<T>): Promise<T> {
  const run = batchIdChain.then(task, task)
  batchIdChain = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

/**
 * 批次 id：来源 + 文件哈希 + 时间戳；同一文件同秒内重复导入时追加序号。
 *
 * 必须每次导入都不同——Txn 的 id 是 `${batchId}:${rowNo}`，两批同 id 会撞车。
 */
/**
 * 本进程已分配但还没落库的批次 id。
 *
 * 并发导入时，第一个 id 分配完到 `putBatch` 落库之间有个窗口，第二个
 * `nextBatchId` 读 `listBatches()` 仍看不到它，会拿到同一个 id。串行化
 * `nextBatchId` 本身不够——它查的是仓储快照，不是「已分配」状态。这里
 * 把已分配的 id 记下来，作为 listBatches 之外的第二个占用来源。
 */
const reservedBatchIds = new WeakMap<Repo, Set<string>>()

function reservedFor(repo: Repo): Set<string> {
  let set = reservedBatchIds.get(repo)
  if (set === undefined) {
    set = new Set()
    reservedBatchIds.set(repo, set)
  }
  return set
}

async function nextBatchId(
  repo: Repo,
  source: SourceId,
  fileHash: string,
  createdAt: string,
): Promise<string> {
  const stamp = createdAt.replace(/\D/g, '').slice(0, 14)
  const base = `batch_${source}_${fileHash.slice(0, 8)}_${stamp}`
  const taken = new Set([
    ...(await repo.listBatches()).map((batch) => batch.id),
    ...reservedFor(repo),
  ])
  let candidate = base
  let seq = 2
  while (taken.has(candidate)) candidate = `${base}-${seq++}`
  reservedFor(repo).add(candidate)
  return candidate
}

/** 批次落库后释放预留 id：它已经在 listBatches 里，不必再占位 */
function releaseBatchId(repo: Repo, batchId: string): void {
  reservedFor(repo).delete(batchId)
}

/** 批次覆盖的记账日期范围（来自成功归一化的 txn） */
function periodOf(txns: Txn[]): { from?: string; to?: string } {
  let from: string | undefined
  let to: string | undefined
  for (const txn of txns) {
    if (from === undefined || txn.date < from) from = txn.date
    if (to === undefined || txn.date > to) to = txn.date
  }
  return { from, to }
}

/**
 * 「消失」检测：本次导出完整覆盖的区间里、来源相同、却不在本批次的已入库账目。
 *
 * 三条判定见 design §8.5，缺一条都会误伤：
 * 1. 来源相同；
 * 2. `periodFrom <= entry.date <= periodTo`（本次导出确实覆盖了那几天）；
 * 3. 本批次所有 txn 的 dedupKey / fingerprint 都不等于它。
 *
 * 只在**单一来源**时做：多文件混合导入的日期范围是并集，拿它判「完整覆盖」
 * 会把中间没导的月份整月判成消失。
 */
async function detectDisappeared(
  repo: Repo,
  txns: Txn[],
  batchId: string,
  now: string,
): Promise<ChangeRecord[]> {
  const sources = new Set(txns.map((txn) => txn.sourceRef.source))
  if (sources.size !== 1) return []

  const source = [...sources][0]
  if (source === undefined) return []

  const period = periodOf(txns)
  if (period.from === undefined || period.to === undefined) return []

  const seen = new Set<string>()
  for (const txn of txns) {
    if (txn.dedupKey !== '') seen.add(`k:${txn.dedupKey}`)
    if (txn.fingerprint !== '') seen.add(`f:${txn.fingerprint}`)
  }

  const entries = await repo.listEntries({
    from: period.from,
    to: period.to,
    source,
  })

  const records: ChangeRecord[] = []
  for (const entry of entries) {
    // 自动生成的退款冲销条目不在平台账单里出现，不能判成消失
    if (entry.flowType === 'refund' && entry.refundOf !== undefined) continue
    if (entry.dedupKey !== '' && seen.has(`k:${entry.dedupKey}`)) continue
    if (entry.fingerprint !== '' && seen.has(`f:${entry.fingerprint}`)) continue

    records.push({
      id: `chg_dis_${batchId}_${entry.id}`,
      entryId: entry.id,
      batchId,
      kind: 'disappeared',
      before: {
        amountCents: entry.amountCents,
        direction: entry.direction,
        flowType: entry.flowType,
        sourceStatus: entry.sourceStatus ?? '',
        merchant: entry.merchant,
        dedupKey: entry.dedupKey,
        fingerprint: entry.fingerprint,
      },
      after: {},
      detectedAt: now,
      state: 'detected',
    })
  }
  return records
}

// ============================================================
// 主入口
// ============================================================

/**
 * 不走文件解析的导入入口：直接给一批已经建好的原始行。
 *
 * 三个新入口都靠它复用整条确定性管线（归一化 → 查重 → 分类 → 分档）：
 * - 通用 App / 银行流水解析器（它们只是把列名收敛成统一字段名）
 * - 手动记一笔（`manual`）
 * - AI 截图识别（`screenshot`）
 *
 * 这样「新增一个录入方式」不需要再写一遍去重与审核逻辑，也不会漏掉
 * `decideFor` 的规则链。
 */
export interface ImportRecordsInput {
  /**
   * 来源。传函数时按每条记录决定来源——多文件合并导入（支付宝 + 微信 +
   * 银行流水一次拖进来）需要它：不同来源的字段映射不同，但去重必须在
   * 同一个批次里做，否则跨文件的重复无法判出来。
   */
  source: SourceId | ((record: RawRecord) => SourceId)
  fileName: string
  records: RawRecord[]
  /** 解析器/识别层已经收集到的提示 */
  warnings?: string[]
  /** 解析阶段就确定的行号（例如金额为负的行） */
  failedRows?: number[]
  /** 没有文件字节时按记录内容生成，保证同一批数据可重现 */
  fileHash?: string
  /** 由调用方预先算好的批次 id（解析器需要在 parse 时就知道） */
  batchId?: string
  createdAt?: string
}

/** 记录内容 → 稳定哈希，用于批次 id 与「同内容重复导入」的快速判断 */
function recordsHash(source: string, fileName: string, records: RawRecord[]): string {
  const payload = records.map((record) => `${record.rowNo}\t${record.rawText}`).join('\n')
  return sha1Hex(`${source}\u0000${fileName}\u0000${payload}`)
}

export async function importRecords(
  input: ImportRecordsInput,
  repo: Repo,
  opts: ImportOptions,
): Promise<ImportResult> {
  const createdAt = input.createdAt ?? (opts.now ?? defaultNow)()
  const sourceOf: (record: RawRecord) => SourceId =
    typeof input.source === 'function' ? input.source : () => input.source as SourceId
  const firstSource = input.records.length > 0 ? sourceOf(input.records[0]!) : (typeof input.source === 'string' ? input.source : 'generic')

  const fileHash =
    input.fileHash ?? recordsHash(typeof input.source === 'string' ? input.source : 'mixed', input.fileName, input.records)
  const batchId =
    input.batchId ?? (await serializeBatchId(() => nextBatchId(repo, firstSource, fileHash, createdAt)))

  const warnings: string[] = [...(input.warnings ?? [])]
  const failed = new Set<number>(input.failedRows ?? [])
  const unnormalized: number[] = []
  const txns: Txn[] = []

  // 手动录入/截图识别的记录在构造时还不知道 batchId，这里统一盖章后再落盘；
  // 原始行确实带上了批次归属，回放时才能对上。
  //
  // 来源必须在**盖戳前**按原对象问一次：盖章会产生新对象，
  // 调用方传进来的「记录 → 来源」映射（Map 以对象为键）就查不到了，
  // 于是整批退化成一个兜底来源，多文件导入时来源全错。
  const records: RawRecord[] = []
  const sources: SourceId[] = []
  for (const raw of input.records) {
    records.push(raw.batchId === batchId ? raw : { ...raw, batchId })
    sources.push(sourceOf(raw))
  }

  for (let index = 0; index < records.length; index += 1) {
    const raw = records[index]!
    /* 解析器已经判坏的行只留原文供回放，不再归一化一遍：
       否则同一次坏行既报「金额为空」又报「无法归一化」，用户看到两条互相矛盾的提示。 */
    if (failed.has(raw.rowNo)) continue
    const txn = rawToTxn(raw, sources[index]!, { batchId })
    if (txn === null) {
      failed.add(raw.rowNo)
      unnormalized.push(raw.rowNo)
      continue
    }
    txns.push(txn)
  }

  if (unnormalized.length > 0) {
    const sep = locale() === 'zh' ? '、' : ', '
    const listed = unnormalized.slice(0, MAX_LISTED_ROWS).join(sep)
    const more =
      unnormalized.length > MAX_LISTED_ROWS
        ? t('err.import.unnormalizedMore', { n: unnormalized.length })
        : ''
    warnings.push(t('err.import.unnormalized', { row: listed, more }))
  }

  // 支付方式归档成账户，供筛选、统计与详情页显示。重复写入无妨，读取按 id 去重。
  const accounts = new Map<string, Account>()
  for (const txn of txns) {
    if (txn.accountId === undefined) continue
    const account = resolveAccount(txn.payMethod, txn.sourceRef.source)
    accounts.set(account.id, account)
  }
  for (const account of accounts.values()) await repo.putAccount(account)

  const rules = opts.rules ?? (await repo.listRules())
  const purchases = txns.some((txn) => txn.purchase)
    ? planPurchases(txns, await repo.listEntries()) : new Map<string, PurchasePlan>()
  const outcomes = await matchTxns(txns, repo)

  // 变更检测：只看强 ID 命中的「同一笔」。命中后把已入库条目取回来比对，
  // 金额/方向/状态任一不同就记一条 ChangeRecord，交给用户在审核页处理。
  const matched = new Map<string, Entry>()
  for (const txn of txns) {
    const outcome = outcomes.get(txn.id)
    if (outcome === undefined || outcome.kind !== 'duplicate' || outcome.entryId === undefined) {
      continue
    }
    const entry = await repo.getEntry(outcome.entryId)
    if (entry !== null) matched.set(txn.id, entry)
  }
  const changes = detectChanges(txns.filter((txn) => !purchases.has(txn.id)), matched, batchId, createdAt)
  // 消失：本次导出区间完整覆盖、来源相同，却没出现在本批次（design §8.5）
  changes.push(...(await detectDisappeared(repo, txns, batchId, createdAt)))

  // 同单号但金额/方向对不上：平台改了单，或者两份文件互相打架。
  // 这类 txn 标 conflict 进红区——红区是唯一「必须展开确认」的档，
  // 以前没有任何代码产出 conflict，red 分档和 UI 红区等于死代码。
  const conflicted = new Set<string>()
  for (const change of changes) {
    if (change.kind === 'status_changed') continue
    const txnId = change.after.txnId
    if (typeof txnId === 'string' && txnId !== '') conflicted.add(txnId)
  }

  const decisions: Decision[] = []
  for (const txn of txns) {
    const classified = classifyTransaction(txn, rules)
    txn.categoryId = classified.categoryId
    if (classified.subCategoryId !== undefined) txn.subCategoryId = classified.subCategoryId
    decisions.push(decideFor(txn, outcomes.get(txn.id), classified, conflicted.has(txn.id), purchases.get(txn.id)))
  }

  await reconcileImportedRefunds(txns, decisions, repo)

  const failedRows = [...failed].sort((a, b) => a - b)
  const stats: ImportStats = {
    total: txns.length + failedRows.length,
    parsed: txns.length,
    failed: failedRows.length,
    accept: 0,
    merge: 0,
    drop: 0,
    unknown: 0,
    tier: { green: 0, orange: 0, yellow: 0, red: 0 },
  }
  for (const decision of decisions) {
    // decision.action 的四个取值在 ImportStats 里都有同名计数位
    stats[decision.action] += 1
    // 分档是派生值，只用于统计，不写进 Decision
    stats.tier[tierOf(decision)] += 1
  }

  const batch: ImportBatch = {
    id: batchId,
    source: firstSource,
    fileHash,
    fileName: input.fileName,
    parserVersion: PARSER_VERSION,
    createdAt,
    stats: { total: stats.total, parsed: stats.parsed, failed: stats.failed },
  }
  const period = periodOf(txns)
  if (period.from !== undefined) batch.periodFrom = period.from
  if (period.to !== undefined) batch.periodTo = period.to

  // 先落批次，再落原始行，最后落待审核 txn；entries 等用户确认。
  // changes 必须最后写：先写变更再写批次的话，导入中途失败会留下一批
  // 指向不存在批次的孤儿变更记录，审核页永远显示「平台侧变了」却点不动。
  await repo.putBatch(batch)
  releaseBatchId(repo, batchId)
  // 原始行全部保留（含归一化失败的行），映射修好后可以重放
  if (records.length > 0) await repo.putRawRecords(records)
  if (txns.length > 0) await repo.putTxns(txns)
  if (changes.length > 0) await repo.putChanges(changes)

  return {
    batch,
    txns,
    decisions,
    warnings,
    failedRows,
    ...(changes.length > 0 ? { changes } : {}),
    stats,
  }
}

/**
 * 导入一份账单文件。
 *
 * 认不出来源时抛错（含「无法识别」），其余情况一律允许部分成功：
 * 坏行进 `failedRows`，好行照常产出 Txn 与 Decision。
 */
export async function importBytes(
  input: ParseInput,
  repo: Repo,
  opts: ImportOptions,
): Promise<ImportResult> {
  const sniffed = sniffSource(input, opts.parsers)
  const parser = sniffed.parser
  if (parser === null) {
    throw new Error(
      t('err.import.unknownSource', {
        file: input.fileName,
        confidence: sniffed.confidence,
      }),
    )
  }

  const createdAt = (opts.now ?? defaultNow)()
  const fileHash = fileHashHex(input.bytes)
  // 与 importRecords 的同类路径一样串行化：两个同文件、同时间戳的并发导入
  // 若同时读到 listBatches() 的同一份快照，会拿到同一个 batchId， Txnc id
  // `${batchId}:${rowNo}` 随之撞车、两批数据混进一个批次。
  const batchId = await serializeBatchId(() => nextBatchId(repo, parser.id, fileHash, createdAt))

  const parsed = await parser.parse(input, batchId)

  return importRecords(
    {
      source: parsed.source,
      fileName: input.fileName,
      records: parsed.records,
      warnings: parsed.warnings,
      failedRows: parsed.failedRows,
      fileHash,
      batchId,
      createdAt,
    },
    repo,
    opts,
  )
}
