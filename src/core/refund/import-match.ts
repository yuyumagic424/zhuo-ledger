import type { Entry, Txn } from '../model/types'

type Refund = Pick<Txn, 'id' | 'date' | 'occurredAt' | 'merchantKey' | 'amountCents' | 'sourceRef'>
const WINDOW_MS = 30 * 24 * 60 * 60 * 1000

function sameMerchant(a: string, b: string): boolean {
  if (a === '' || b === '') return false
  if (a === b) return true
  // Some WeChat exports add a platform-merchant suffix only to the refund row.
  const strip = (key: string): string => key.replace(/(?:平台)?商户$/, '')
  return strip(a).length >= 2 && strip(a) === strip(b)
}

export function matchImportedRefunds(
  refunds: Refund[],
  posted: Entry[],
  incoming: (Txn | Entry)[],
): Map<string, string> {
  const spent = new Set(posted.filter((e) => e.flowType === 'refund').map((e) => e.refundOf))
  const byAmount = new Map<number, Refund[]>()
  for (const e of [...posted, ...incoming]) {
    if (e.flowType !== 'expense' || spent.has(e.id)) continue
    const group = byAmount.get(e.amountCents) ?? []
    group.push(e)
    byAmount.set(e.amountCents, group)
  }
  const result = new Map<string, string>()
  const claims = new Map<string, number>()
  for (const r of refunds) {
    if (r.amountCents <= 0) continue
    const refundedAt = Date.parse(r.occurredAt)
    const candidates = (byAmount.get(r.amountCents) ?? []).filter((e) => {
      const delta = refundedAt - Date.parse(e.occurredAt)
      return e.sourceRef.source === r.sourceRef.source && e.date <= r.date &&
        delta >= 0 && delta <= WINDOW_MS && sameMerchant(e.merchantKey, r.merchantKey)
    })
    for (const candidate of candidates) claims.set(candidate.id, (claims.get(candidate.id) ?? 0) + 1)
    if (candidates.length === 1) result.set(r.id, candidates[0]!.id)
  }
  for (const [id, originalId] of result) {
    if (claims.get(originalId) !== 1) result.delete(id)
  }
  return result
}
