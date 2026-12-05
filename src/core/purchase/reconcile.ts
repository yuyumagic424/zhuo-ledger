import type { Decision, Entry, PurchaseEvidence, SourceId, Txn } from '../model/types'
import { parseDateTime } from '../normalize/datetime'

const aliases: Record<string, string> = {
  '淘寶': 'taobao', '淘宝': 'taobao', '抖音': 'douyin', '抖音月付': 'douyin',
}

function explicitDate(value: string): string | undefined {
  return /^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(value) ? parseDateTime(value) ?? undefined : undefined
}

export function readPurchase(
  source: SourceId, pick: (name: string) => string, cents: number,
): PurchaseEvidence | undefined {
  // Only declared order fields; merchant reference and wallet transaction number
  // are never treated as a shopping-platform order number.
  const raw = (pick('购物平台') || (source === 'taobao' || source === 'douyin' ? source : '')).normalize('NFKC').trim().toLowerCase()
  const kind = pick('购物凭据类型')
  if (!raw || (kind !== 'order' && kind !== 'payment') || !/^[\p{L}\p{N} -]{1,32}$/u.test(raw)) return undefined
  const platform = Object.prototype.hasOwnProperty.call(aliases, raw) ? aliases[raw]! : raw
  const rawId = pick('平台订单号')
  const orderId = /^[A-Za-z0-9-]{6,64}$/.test(rawId) ? rawId : undefined
  const orderedAt = explicitDate(pick('下单时间'))
  const paidAt = explicitDate(pick('扣款时间'))
  const receipt = kind === 'payment' ? pick('支付凭据号') : ''
  const paymentId = /^[A-Za-z0-9-]{6,96}$/.test(receipt) ? receipt : undefined
  return {
    platform,
    ...(orderId === undefined ? {} : { orderId }),
    ...(orderedAt === undefined ? {} : { orderedAt }),
    ...(paidAt === undefined ? {} : { paidAt }),
    ...(paymentId === undefined ? {} : { paymentId }),
    ...(kind === 'order' ? { orderedCents: cents } : { paidCents: cents }),
  }
}

export function purchaseKey(p: PurchaseEvidence): string {
  return p.orderId ? `purchase:${p.platform}:${p.orderId}` : ''
}

export function combinePurchase(a: PurchaseEvidence, b: PurchaseEvidence): PurchaseEvidence | null {
  const key = purchaseKey(a)
  if (!key || key !== purchaseKey(b)) return null
  // Two charges with different facts might be partial or duplicate charges.
  // Treat them as conflicts rather than choosing the last seen payment.
  for (const field of ['orderedAt', 'paidAt', 'orderedCents', 'paidCents', 'paymentId'] as const) {
    if (a[field] !== undefined && b[field] !== undefined && a[field] !== b[field]) return null
  }
  const all = { ...a, ...b }
  if (all.orderedAt && all.paidAt && all.orderedAt.slice(0, 10) > all.paidAt.slice(0, 10)) return null
  return all
}

export function mergeManuallyLinkedPurchase(a: PurchaseEvidence, b: PurchaseEvidence): PurchaseEvidence | null {
  if (a.platform !== b.platform || (a.orderId && b.orderId && a.orderId !== b.orderId)) return null
  // Manual selection may bridge a missing order ID, never contradictory IDs.
  // Both pieces must contribute complementary, fully dated evidence.
  const complementary = (
    a.orderedAt && !a.paidAt && b.paidAt && !b.orderedAt ||
    b.orderedAt && !b.paidAt && a.paidAt && !a.orderedAt
  )
  if (!complementary) return null
  const orderId = a.orderId ?? b.orderId
  const date1 = (a.orderedAt ?? b.orderedAt)!.slice(0, 10)
  const date2 = (a.paidAt ?? b.paidAt)!.slice(0, 10)
  const elapsed = Date.parse(date2) - Date.parse(date1)
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > 90 * 86_400_000) return null
  return { ...a, ...b, ...(orderId === undefined ? {} : { orderId }) }
}

export function selectManuallyLinkedPurchase(decision: Decision, entryId: string): void {
  if (decision.issueGroup !== 'purchase_review' || (decision.purchaseUpdate && !decision.purchaseUpdate.manual)) return
  const selected = decision.purchaseOptions?.find((entry) => entry.id === entryId)
  if (selected) decision.purchaseUpdate = { id: selected.id, expected: selected, manual: true }
  else delete decision.purchaseUpdate
  // Selecting a counterpart does not confirm the operation.
  choosePurchase(decision, 'unknown')
}

export function purchaseDate(p: PurchaseEvidence, fallback: string): string {
  return p.orderedAt ?? p.paidAt ?? fallback
}

export function purchaseAmount(p: PurchaseEvidence, fallback: number): number {
  return p.paidCents ?? p.orderedCents ?? fallback
}

export function stampPurchase(txn: Txn, p: PurchaseEvidence): void {
  txn.purchase = p
  txn.occurredAt = purchaseDate(p, txn.occurredAt)
  txn.date = txn.occurredAt.slice(0, 10)
  txn.amountCents = purchaseAmount(p, txn.amountCents)
}

export function choosePurchase(decision: Decision, action: 'accept' | 'drop' | 'unknown'): void {
  if (decision.issueGroup !== 'purchase_review' && decision.issueGroup !== 'purchase_conflict') return
  if (action === 'accept' && decision.issueGroup === 'purchase_conflict') return
  decision.action = action
  decision.state = action === 'unknown' ? 'pending' : 'confirmed'
  decision.origin = 'user'
  decision.locked = action !== 'unknown'
  decision.confidence = action === 'unknown' ? 0.5 : 1
}

export interface PurchasePlan {
  type: 'review' | 'duplicate' | 'conflict'
  previous?: Entry
  options?: Entry[]
}

/**
 * Pair only rows with an explicit, identical platform order key. No timing or
 * amount resemblance can turn uncertain evidence into an automatic merge.
 */
export function planPurchases(txns: Txn[], entries: Entry[]): Map<string, PurchasePlan> {
  const plans = new Map<string, PurchasePlan>()
  const groups = new Map<string, Txn[]>()
  const ledger = new Map<string, Entry[]>()
  const receipts = new Map<string, Entry[]>()
  const receiptKey = (e: PurchaseEvidence) => e.paymentId ? JSON.stringify([e.platform, e.paymentId]) : ''
  for (const entry of entries) {
    if (!entry.purchase) continue
    const receipt = receiptKey(entry.purchase)
    if (receipt) receipts.set(receipt, [...(receipts.get(receipt) ?? []), entry])
    const key = purchaseKey(entry.purchase)
    if (!key) continue
    ledger.set(key, [...(ledger.get(key) ?? []), entry])
  }
  for (const txn of txns) {
    if (!txn.purchase) continue
    const receipt = receiptKey(txn.purchase)
    const checked = receipt ? receipts.get(receipt) ?? [] : []
    if (checked.length) {
      const seen = checked[0]!.purchase!
      const next = txn.purchase
      const same = checked.length === 1 && (!next.orderId || next.orderId === seen.orderId) &&
        (!next.orderedAt || next.orderedAt === seen.orderedAt) &&
        next.paidAt === seen.paidAt && next.paidCents === seen.paidCents
      if (same && !next.orderId) {
        plans.set(txn.id, { type: 'duplicate' })
        continue
      }
      if (!same) {
        plans.set(txn.id, { type: 'conflict' })
        continue
      }
    }
    const key = purchaseKey(txn.purchase)
    if (!key) {
      plans.set(txn.id, { type: 'review' })
      continue
    }
    groups.set(key, [...(groups.get(key) ?? []), txn])
  }
  for (const [key, group] of groups) {
    const existing = ledger.get(key) ?? []
    const first = group[0]!
    const previous = existing[0]
    let evidence: PurchaseEvidence | null = previous?.purchase ?? first.purchase!
    for (const txn of group) {
      if (evidence === null) break
      evidence = combinePurchase(evidence, txn.purchase!)
    }
    const date = evidence ? purchaseDate(evidence, first.occurredAt).slice(0, 10) : ''
    const amount = evidence ? purchaseAmount(evidence, first.amountCents) : 0
    const unstable = previous !== undefined && (
      previous.flowType !== 'expense' ||
      (amount !== previous.amountCents && (previous.productDetails?.length ?? 0) > 0) ||
      ((date !== previous.date || amount !== previous.amountCents) && entries.some((e) => e.refundOf === previous.id))
    )
    if (existing.length > 1 || evidence === null || unstable) {
      for (const txn of group) plans.set(txn.id, { type: 'conflict' })
      continue
    }
    if (previous && JSON.stringify(previous.purchase) === JSON.stringify(evidence)) {
      for (const txn of group) plans.set(txn.id, { type: 'duplicate' })
      continue
    }
    stampPurchase(first, evidence)
    const attached = [...new Set(group.flatMap((item) => item.attachments ?? []))]
    if (attached.length) first.attachments = attached
    plans.set(first.id, previous ? { type: 'review', previous } : { type: 'review' })
    for (const txn of group.slice(1)) plans.set(txn.id, { type: 'duplicate' })
  }
  const refundParents = new Set(entries.map((entry) => entry.refundOf).filter(Boolean))
  for (const txn of txns) {
    const plan = plans.get(txn.id)
    if (plan?.type !== 'review' || plan.previous || !txn.purchase) continue
    const proof = txn.purchase
    const options = entries.filter((entry) => {
      if (!entry.purchase || entry.flowType !== 'expense' || refundParents.has(entry.id)) return false
      const combined = mergeManuallyLinkedPurchase(entry.purchase, proof)
      return combined !== null &&
        ((entry.productDetails?.length ?? 0) === 0 || purchaseAmount(combined, entry.amountCents) === entry.amountCents)
    }).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30)
    if (options.length) plan.options = options
  }
  return plans
}
