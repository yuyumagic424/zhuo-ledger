/**
 * 三级去重匹配（命中即停）：
 *
 * 0. 批内查重（优先于 repo）：同一批里 dedupKey 相同 → duplicate；都无单号且指纹相同 → 候选。
 * 1. L1 强 ID：`findByDedupKey` 命中 → 指向已入库条目的 duplicate
 * 2. L2 指纹：`hasFingerprint` 命中 → **candidate**（绝不硬判重复）。
 *    指纹按分钟粒度，12:31:05 与 12:31:40 的两笔真实消费会撞同一个指纹；
 *    有平台单号的记录靠 L1 去重，L2 只服务于无单号场景，必须保守。
 * 3. L3 模糊：同源 + 时间窗 + 金额容差 + 商户相似度 → candidates（按 score 降序）
 *
 * 性能约束：候选池按「所有 txn 的时间范围 ± dayWindow」一次性 `listEntries` 拉进内存，
 * 绝不在循环里对每笔 txn 查库。同一批 txn 里若全是 L1/L2 命中，则连候选池都不拉。
 *
 * 纯逻辑，无 IO、无 obsidian 依赖；唯一的外部调用是注入进来的 `Repo`。
 */

import type { Entry, Repo, Txn } from '../model/types'
import { merchantSimilarity } from './similarity'
import { t } from '../../i18n/strings'

export interface MatchOptions {
  /** L3 模糊匹配的时间窗，默认 3 天 */
  dayWindow?: number
  /** L3 金额容差，单位分，默认 100 */
  amountToleranceCents?: number
  /** L3 商户相似度阈值，默认 0.8 */
  merchantThreshold?: number
}

export interface MatchCandidate {
  entryId: string
  score: number
  reason: string
}

/**
 * 硬重复。
 *
 * - `entryId`：命中的已入库条目（L1）
 * - `txnId`：命中的同一批次里更早的 txn（批内查重）
 *
 * 两者互斥，至少有一个。
 *
 * `by: 'fingerprint'` 只为将来具备「按指纹反查条目」能力的 Repo 预留；
 * 当前实现里指纹只会产出 candidate，绝不会判 duplicate。
 */
export interface DuplicateOutcome {
  kind: 'duplicate'
  by: 'dedupKey' | 'fingerprint'
  entryId?: string
  txnId?: string
}

/**
 * 疑似重复，必须进黄色区让用户显式处理。
 *
 * - `candidates`：命中的已入库条目；指纹命中（L2）或批内指纹命中时为空数组
 * - `txnId`：批内指纹命中时指向同批次更早的 txn
 */
export interface CandidateOutcome {
  kind: 'candidate'
  candidates: MatchCandidate[]
  txnId?: string
}

export type MatchOutcome = DuplicateOutcome | CandidateOutcome | { kind: 'none' }

const DAY_MS = 24 * 60 * 60 * 1000

const DEFAULT_DAY_WINDOW = 3
const DEFAULT_AMOUNT_TOLERANCE_CENTS = 100
const DEFAULT_MERCHANT_THRESHOLD = 0.8
/** L3 打分权重：商户相似度 0.5 + 金额接近度 0.3 + 时间接近度 0.2 */
const WEIGHT_MERCHANT = 0.5
const WEIGHT_AMOUNT = 0.3
const WEIGHT_TIME = 0.2

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/

interface ResolvedOptions {
  dayWindow: number
  amountToleranceCents: number
  merchantThreshold: number
}

interface ScoredCandidate {
  candidate: MatchCandidate
  /** 仅用于同分排序，不对外暴露 */
  dayDiff: number
}

// ============================================================
// 日期工具
// ============================================================

function formatUtcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

/** 严格解析 YYYY-MM-DD，非法日期（如 2026-02-31）返回 null */
function parseDateOnly(value: string): number | null {
  const match = DATE_ONLY.exec(value)
  if (!match) return null

  const [, yearText, monthText, dayText] = match
  if (yearText === undefined || monthText === undefined || dayText === undefined) return null

  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const ms = Date.UTC(year, month - 1, day)
  if (Number.isNaN(ms)) return null

  const roundTrip = new Date(ms)
  if (
    roundTrip.getUTCFullYear() !== year ||
    roundTrip.getUTCMonth() !== month - 1 ||
    roundTrip.getUTCDate() !== day
  ) {
    return null
  }
  return ms
}

/** 在 YYYY-MM-DD 上偏移天数，非法输入返回 null */
function shiftDate(value: string, days: number): string | null {
  const ms = parseDateOnly(value)
  if (ms === null) return null
  return formatUtcDate(ms + days * DAY_MS)
}

function dateOf(record: { date: string; occurredAt: string }): string | null {
  if (parseDateOnly(record.date) !== null) return record.date

  const fromOccurredAt = record.occurredAt.slice(0, 10)
  return parseDateOnly(fromOccurredAt) !== null ? fromOccurredAt : null
}

/** 交易时刻（毫秒）。occurredAt 不可解析时退回记账日零点。 */
function timeOf(record: { date: string; occurredAt: string }): number | null {
  const parsed = Date.parse(record.occurredAt)
  if (!Number.isNaN(parsed)) return parsed
  return parseDateOnly(record.date)
}

// ============================================================
// 选项与打分
// ============================================================

function resolveOption(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
}

function resolveOptions(opts?: MatchOptions): ResolvedOptions {
  return {
    dayWindow: resolveOption(opts?.dayWindow, DEFAULT_DAY_WINDOW),
    amountToleranceCents: resolveOption(
      opts?.amountToleranceCents,
      DEFAULT_AMOUNT_TOLERANCE_CENTS,
    ),
    merchantThreshold: resolveOption(opts?.merchantThreshold, DEFAULT_MERCHANT_THRESHOLD),
  }
}

function merchantOf(record: { merchant: string; merchantKey: string }): string {
  const key = record.merchantKey?.trim()
  if (key) return key
  return record.merchant ?? ''
}

/** 已按 amountCents 升序排好的池里，找到第一个 ≥ target 的下标 */
function lowerBoundByAmount(pool: Entry[], target: number): number {
  let low = 0
  let high = pool.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if ((pool[mid]?.amountCents ?? 0) < target) low = mid + 1
    else high = mid
  }
  return low
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

function formatDays(days: number): string {
  return String(Math.round(days * 10) / 10)
}

function buildReason(days: number, amountDiff: number, similarity: number): string {
  const timeText = days === 0 ? t('match.sameTime') : t('match.timeDiff', { days: formatDays(days) })
  const amountText = amountDiff === 0 ? t('match.sameAmount') : t('match.amountDiff', { cents: amountDiff })
  return t('match.fuzzy', { time: timeText, amount: amountText, score: similarity.toFixed(2) })
}

/**
 * 单笔 txn 与单个 entry 的 L3 比对。不满足任一条返回 null。
 *
 * 条件：同源、时间差 ≤ dayWindow 天、金额差 ≤ 容差、商户相似度 > 阈值。
 */
function evaluate(txn: Txn, entry: Entry, opts: ResolvedOptions): ScoredCandidate | null {
  if (entry.sourceRef.source !== txn.sourceRef.source) return null

  const txnMs = timeOf(txn)
  const entryMs = timeOf(entry)
  if (txnMs === null || entryMs === null) return null

  const timeDiffMs = Math.abs(txnMs - entryMs)
  if (timeDiffMs > opts.dayWindow * DAY_MS) return null

  const amountDiff = Math.abs(txn.amountCents - entry.amountCents)
  if (amountDiff > opts.amountToleranceCents) return null

  const similarity = merchantSimilarity(merchantOf(txn), merchantOf(entry))
  // 阈值是开区间：必须严格大于
  if (!(similarity > opts.merchantThreshold)) return null

  const days = timeDiffMs / DAY_MS
  const timeScore = opts.dayWindow > 0 ? Math.max(0, 1 - days / opts.dayWindow) : 1
  const amountScore =
    opts.amountToleranceCents > 0 ? Math.max(0, 1 - amountDiff / opts.amountToleranceCents) : 1

  const score = round3(
    WEIGHT_MERCHANT * similarity + WEIGHT_AMOUNT * amountScore + WEIGHT_TIME * timeScore,
  )

  return {
    candidate: {
      entryId: entry.id,
      score,
      reason: buildReason(days, amountDiff, similarity),
    },
    dayDiff: days,
  }
}

// ============================================================
// 候选池
// ============================================================

/**
 * 一次性拉取候选池：覆盖所有 txn 的记账日期范围，前后各放宽 dayWindow 天。
 * 任何一笔 txn 的日期都解析不出来时，退回全量 listEntries（宁可多读，不漏匹配）。
 */
async function loadPool(txns: Txn[], repo: Repo, dayWindow: number): Promise<Entry[]> {
  let min = ''
  let max = ''

  for (const txn of txns) {
    const date = dateOf(txn)
    if (date === null) return repo.listEntries()
    if (min === '' || date < min) min = date
    if (max === '' || date > max) max = date
  }

  if (min === '' || max === '') return repo.listEntries()

  const from = shiftDate(min, -dayWindow) ?? min
  const to = shiftDate(max, dayWindow) ?? max
  return repo.listEntries({ from, to })
}

// ============================================================
// 批内查重
// ============================================================

/** 防御性取字符串：历史数据 / 反序列化可能给出 null */
function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 批内查重状态。
 *
 * 只登记「无单号」的指纹：有单号的记录靠 dedupKey 判定，
 * 指纹相同但单号不同就是两笔真实消费（例如同分钟两杯咖啡）。
 */
class BatchLedger {
  private readonly byDedupKey = new Map<string, string>()
  private readonly byFingerprint = new Map<string, string>()

  /** 同一批里更早地出现过同一个 dedupKey 时返回那条 txn 的 id */
  findDedupKey(dedupKey: string): string | undefined {
    return this.byDedupKey.get(dedupKey)
  }

  /** 同一批里更早地出现过同一个指纹（且两笔都无单号）时返回那条 txn 的 id */
  findFingerprint(fingerprint: string): string | undefined {
    return this.byFingerprint.get(fingerprint)
  }

  rememberDedupKey(dedupKey: string, txnId: string): void {
    if (dedupKey !== '') this.byDedupKey.set(dedupKey, txnId)
  }

  rememberFingerprint(fingerprint: string, txnId: string): void {
    if (fingerprint !== '') this.byFingerprint.set(fingerprint, txnId)
  }
}

// ============================================================
// 主入口
// ============================================================

/**
 * 批量匹配。返回 `txn.id → MatchOutcome`，每笔 txn 一个结果。
 *
 * 命中即停：批内命中不再查库；L1 命中不再查 L2/L3；L2 命中不再查 L3。
 * 返回的 candidate 列表已按 score 降序排列。
 */
export async function matchTxns(
  txns: Txn[],
  repo: Repo,
  opts?: MatchOptions,
): Promise<Map<string, MatchOutcome>> {
  const outcomes = new Map<string, MatchOutcome>()
  if (txns.length === 0) return outcomes

  const options = resolveOptions(opts)
  const batch = new BatchLedger()

  // 惰性加载：整批都被 L1/L2 命中时，不必为 L3 拉候选池
  let poolPromise: Promise<Entry[]> | null = null
  const getPool = (): Promise<Entry[]> => {
    if (poolPromise === null) {
      // 按金额排序，让每笔 txn 用二分只扫容差区间。
      // 旧实现对每笔 txn 遍历整个池，5000 行时是千万级商户相似度计算，
      // 移动端会卡死；排序一次之后每次只碰金额相近的那几十条。
      poolPromise = loadPool(txns, repo, options.dayWindow).then((pool) =>
        [...pool].sort((a, b) => a.amountCents - b.amountCents),
      )
    }
    return poolPromise
  }

  for (const txn of txns) {
    const dedupKey = textOf(txn.dedupKey)
    const fingerprint = textOf(txn.fingerprint)

    // -------- 批内 L1：同批同单号（优先于 repo） --------
    if (dedupKey !== '') {
      const earlier = batch.findDedupKey(dedupKey)
      if (earlier !== undefined) {
        outcomes.set(txn.id, { kind: 'duplicate', by: 'dedupKey', txnId: earlier })
        continue
      }
      batch.rememberDedupKey(dedupKey, txn.id)
    }

    // -------- 批内 L2：同批同指纹，且两笔都没有单号 --------
    if (dedupKey === '' && fingerprint !== '') {
      const earlier = batch.findFingerprint(fingerprint)
      if (earlier !== undefined) {
        outcomes.set(txn.id, { kind: 'candidate', candidates: [], txnId: earlier })
        continue
      }
      batch.rememberFingerprint(fingerprint, txn.id)
    }

    // -------- repo L1：强 ID --------
    if (dedupKey !== '') {
      const hit = await repo.findByDedupKey(dedupKey)
      if (hit !== null) {
        outcomes.set(txn.id, { kind: 'duplicate', by: 'dedupKey', entryId: hit.id })
        continue
      }
    }

    // -------- repo L2：指纹只作候选，绝不硬判重复 --------
    // 指纹截到分钟，同分钟同额同商户的两笔不同消费会撞在一起；
    // Repo 也没有按指纹反查 entry 的能力，所以只能进黄色区等用户判断。
    if (fingerprint !== '' && (await repo.hasFingerprint(fingerprint))) {
      outcomes.set(txn.id, { kind: 'candidate', candidates: [] })
      continue
    }

    // -------- L3：同源模糊（金额区间二分，只比对金额相近的） --------
    const scored: ScoredCandidate[] = []
    const pool = await getPool()
    const tolerance = options.amountToleranceCents
    for (
      let cursor = lowerBoundByAmount(pool, txn.amountCents - tolerance);
      cursor < pool.length;
      cursor += 1
    ) {
      const entry = pool[cursor]
      if (entry === undefined) break
      if (entry.amountCents > txn.amountCents + tolerance) break
      const match = evaluate(txn, entry, options)
      if (match !== null) scored.push(match)
    }

    scored.sort(
      (a, b) =>
        b.candidate.score - a.candidate.score ||
        a.dayDiff - b.dayDiff ||
        a.candidate.entryId.localeCompare(b.candidate.entryId),
    )

    outcomes.set(
      txn.id,
      scored.length > 0
        ? { kind: 'candidate', candidates: scored.map((item) => item.candidate) }
        : { kind: 'none' },
    )
  }

  return outcomes
}
