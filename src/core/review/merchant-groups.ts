/**
 * 黄色区按商户聚合。纯函数，无 IO。
 *
 * 为什么需要它：一年账单里「商户未识别」的 170 笔只对应 81 个商户，
 * 逐行审核意味着同一个「天豪」要让用户做 11 次同样的决定。
 * 聚合成一组之后，用户一次设定作用到整组，且能在组里看到
 * 「11 笔全是 15.00 元」这种只有并排看才认得出的线索。
 *
 * 只聚合 `merchant_unknown` + `accept`：删除、合并、疑似重复各有各的处理方式，
 * 混在一起批量改会把本不该动的账改掉。
 */

import { tierOf } from './tier'

import type { Decision, FlowType, ReviewAction, ReviewTier, Txn } from '../model/types'

export interface MerchantGroup {
  /** 分组键：flowType + merchantKey */
  key: string
  merchantKey: string
  /** 展示用商户名，取组内第一条的原文 */
  merchant: string
  flowType: FlowType
  txnIds: string[]
  count: number
  /** 合计金额（分） */
  totalCents: number
  /** 每笔金额都一样时给出该金额，否则不设 */
  uniformCents?: number
  firstAt: string
  lastAt: string
  categoryId?: string
  subCategoryId?: string
  tier: ReviewTier
  /** 组内 decision 的动作，全部为 accept 时只填 accept */
  actions: Partial<Record<ReviewAction, number>>
}

/** 档位严重度，数字越小越要紧。合并组时取最要紧的那一档。 */
const TIER_RANK: Record<ReviewTier, number> = { red: 0, orange: 1, yellow: 2, green: 3 }

/**
 * 达到这个置信度才算「分类已经定下来」。
 *
 * 分类器的兜底值是 0.3（`cat_other`），AI 给的是 0.8，用户手改是 1。
 * 三档正好落在这个阈值两侧。
 */
const SETTLED_CONFIDENCE = 0.75

function groupKeyOf(txn: Txn): string {
  return `${txn.flowType}\u0000${txn.merchantKey}`
}

/** 可变的分组累加器，最后再冻结成 MerchantGroup */
interface Accumulator {
  key: string
  merchantKey: string
  merchant: string
  flowType: FlowType
  txns: Txn[]
  tier: ReviewTier
  actions: Partial<Record<ReviewAction, number>>
  categoryId?: string
  subCategoryId?: string
}

function freeze(acc: Accumulator): MerchantGroup {
  const { txns } = acc

  let totalCents = 0
  let firstAt = txns[0]!.occurredAt
  let lastAt = txns[0]!.occurredAt
  for (const txn of txns) {
    totalCents += txn.amountCents
    if (txn.occurredAt < firstAt) firstAt = txn.occurredAt
    if (txn.occurredAt > lastAt) lastAt = txn.occurredAt
  }

  const uniform = txns.every((txn) => txn.amountCents === txns[0]!.amountCents)

  const group: MerchantGroup = {
    key: acc.key,
    merchantKey: acc.merchantKey,
    merchant: acc.merchant,
    flowType: acc.flowType,
    txnIds: txns.map((txn) => txn.id),
    count: txns.length,
    totalCents,
    firstAt,
    lastAt,
    tier: acc.tier,
    actions: acc.actions,
  }
  if (uniform) group.uniformCents = txns[0]!.amountCents
  if (acc.categoryId !== undefined) group.categoryId = acc.categoryId
  if (acc.subCategoryId !== undefined) group.subCategoryId = acc.subCategoryId
  return group
}

/**
 * 把「商户未识别」的行按商户聚成组，按笔数降序。
 *
 * 不属于 `merchant_unknown` 或动作不是 `accept` 的行直接忽略——
 * 它们要么该单独处理，要么已经有人替它们做了决定。
 */
export function groupByMerchant(txns: Txn[], decisions: Decision[]): MerchantGroup[] {
  const txnById = new Map<string, Txn>()
  for (const txn of txns) txnById.set(txn.id, txn)

  const buckets = new Map<string, Accumulator>()

  for (const decision of decisions) {
    if (decision.issueGroup !== 'merchant_unknown') continue
    if (decision.action !== 'accept') continue

    const txn = txnById.get(decision.txnId)
    if (txn === undefined) continue
    if (txn.merchantKey === '') continue

    const key = groupKeyOf(txn)
    let acc = buckets.get(key)
    if (acc === undefined) {
      acc = {
        key,
        merchantKey: txn.merchantKey,
        merchant: txn.merchant,
        flowType: txn.flowType,
        txns: [],
        tier: tierOf(decision),
        actions: {},
      }
      buckets.set(key, acc)
    }

    acc.txns.push(txn)
    acc.actions[decision.action] = (acc.actions[decision.action] ?? 0) + 1
    if (TIER_RANK[tierOf(decision)] < TIER_RANK[acc.tier]) acc.tier = tierOf(decision)

    // 分类只认「真的分过」的：AI 给了建议，或用户亲手改过。
    // 分类器的兜底值 `cat_other` 置信度只有 0.3，把它当已分类会让 UI
    // 显示成「其他」，用户以为是确定的分类。
    if (acc.categoryId === undefined && txn.categoryId !== undefined && txn.categoryId !== '') {
      const settled = decision.origin === 'ai' || decision.confidence >= SETTLED_CONFIDENCE
      if (settled) {
        acc.categoryId = txn.categoryId
        if (txn.subCategoryId !== undefined && txn.subCategoryId !== '') {
          acc.subCategoryId = txn.subCategoryId
        }
      }
    }
  }

  return [...buckets.values()]
    .map(freeze)
    .sort(
      (a, b) =>
        b.count - a.count ||
        b.totalCents - a.totalCents ||
        (a.merchantKey < b.merchantKey ? -1 : a.merchantKey > b.merchantKey ? 1 : 0),
    )
}
