import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { draftsToRecords, parseVisionResponse } from '../src/core/ai/vision'
import { fromJson, toJson } from '../src/core/export/json'
import { commitDecisions } from '../src/core/pipeline/commit'
import { importRecords } from '../src/core/pipeline/import'
import { choosePurchase, selectManuallyLinkedPurchase } from '../src/core/purchase/reconcile'
import { JsonlRepo, MemoryRepo } from '../src/core/store/index'
import { NodeFilePort } from './helpers/node-file-port'
import type { Repo } from '../src/core/model/types'

const order = { kind: 'order', platform: '淘寶', orderId: 'TAOBAO-TRUE-1', orderedAt: '2026-01-31', m: '模拟店铺', a: '15.00' }
const payment = { kind: 'payment', platform: '淘宝', orderId: 'TAOBAO-TRUE-1', paidAt: '2026-02-03', m: '模拟收款方', a: '12.88' }
const batch = (repo: Repo, rows: unknown[]) => importRecords({
  source: 'screenshot',
  fileName: 'synthetic.json',
  records: draftsToRecords(parseVisionResponse(JSON.stringify({ t: rows }), { today: '2026-02-05' }).drafts),
}, repo, { parsers: [] })

it('moves a provisional Taobao payment across JSONL month shards without writing a duplicate', async () => {
  const base = await mkdtemp(join(tmpdir(), 'purchase-shard-test-'))
  try {
    const repo = new JsonlRepo(base, new NodeFilePort())
    const first = await batch(repo, [payment])
    expect(first.decisions[0]?.action).toBe('unknown')
    expect(first.txns[0]?.date).toBe('2026-02-03')
    expect(await commitDecisions(first.txns, first.decisions, repo)).toMatchObject({ added: 0 })
    choosePurchase(first.decisions[0]!, 'accept')
    expect(await commitDecisions(first.txns, first.decisions, repo)).toMatchObject({ added: 1 })
    const [before] = await repo.listEntries()
    const second = await batch(repo, [order])
    expect(second.decisions[0]?.purchaseUpdate?.id).toBe(before?.id)
    expect(second.changes ?? []).toHaveLength(0)
    expect(second.txns[0]?.date).toBe('2026-01-31')
    expect(second.txns[0]?.amountCents).toBe(1288)
    choosePurchase(second.decisions[0]!, 'accept')
    expect(await commitDecisions(second.txns, second.decisions, repo)).toMatchObject({ added: 0, updatedPurchases: 1 })
    const reload = new JsonlRepo(base, new NodeFilePort())
    const entries = await reload.listEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ id: before?.id, date: '2026-01-31', amountCents: 1288 })
    const restored = fromJson(toJson(entries, { schemaVersion: 1, exportedAt: '2026-02-05', appVersion: 'test' }))
    expect(restored.entries[0]?.purchase).toEqual(entries[0]?.purchase)
    expect(await reload.listEntries({ from: '2026-02-01', to: '2026-02-28' })).toHaveLength(0)
    const again = await batch(reload, [order, payment])
    expect(again.decisions.map((d) => d.dropReason)).toEqual(['duplicate', 'duplicate'])
    expect(await commitDecisions(again.txns, again.decisions, reload)).toMatchObject({ added: 0 })
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

it('uses Douyin order date before payment and posts only one expense when both screenshots arrive together', async () => {
  const repo = new MemoryRepo()
  const ids = { platform: '抖音', orderId: 'DOUYIN-MONTHPAY' }
  const staged = await batch(repo, [{ ...order, ...ids, a: '90.00' }, { ...payment, ...ids, a: '90.00' }])
  const pending = staged.decisions.find((d) => d.issueGroup === 'purchase_review')!
  expect(staged.decisions.filter((d) => d.dropReason === 'duplicate')).toHaveLength(1)
  expect(staged.txns.find((t) => t.id === pending.txnId)?.date).toBe('2026-01-31')
  choosePurchase(pending, 'accept')
  expect(await commitDecisions(staged.txns, staged.decisions, repo)).toMatchObject({ added: 1 })
  expect(await repo.listEntries()).toMatchObject([{ date: '2026-01-31', amountCents: 9000 }])
})

it('does not conflate different or absent order numbers or competing payment amounts', async () => {
  const repo = new MemoryRepo()
  const ambiguous = await batch(repo, [order, { ...payment, orderId: undefined, a: '15.00' }])
  expect(ambiguous.decisions.map((d) => d.issueGroup)).toEqual(['purchase_review','purchase_review'])
  expect(ambiguous.decisions.some((d) => d.purchaseUpdate)).toBe(false)
  const conflict = await batch(repo, [order, payment, { ...payment, a: '14.99' }])
  expect(conflict.decisions.every((d) => d.issueGroup === 'purchase_conflict')).toBe(true)
  for (const d of conflict.decisions) choosePurchase(d, 'accept')
  expect(await commitDecisions(conflict.txns, conflict.decisions, repo)).toMatchObject({ added: 0 })
})

it('posts an order-only Douyin purchase at order time and later attaches its one payment', async () => {
  const repo = new MemoryRepo()
  const ids = { platform: '抖音', orderId: 'DOUYIN-ONDEFERRED-2' }
  const first = await batch(repo, [{ ...order, ...ids, a: '90.00' }])
  choosePurchase(first.decisions[0]!, 'accept')
  expect(await commitDecisions(first.txns, first.decisions, repo)).toMatchObject({ added: 1 })
  expect(await repo.listEntries()).toMatchObject([{ date: '2026-01-31', amountCents: 9000 }])
  const later = await batch(repo, [{ ...payment, ...ids, paymentId: 'receipt-INDEPENDENT-2', a: '85.00' }])
  expect(later.decisions[0]?.purchaseUpdate).toBeDefined()
  choosePurchase(later.decisions[0]!, 'accept')
  expect(await commitDecisions(later.txns, later.decisions, repo)).toMatchObject({ added: 0, updatedPurchases: 1 })
  expect(await repo.listEntries()).toMatchObject([{ date: '2026-01-31', amountCents: 8500 }])
})

it('holds two distinct receipts with identical dates and amounts until reviewed', async () => {
  const repo = new MemoryRepo()
  const staged = await batch(repo, [
    { ...payment, paymentId: 'receipt-distinct-1' },
    { ...payment, paymentId: 'receipt-distinct-2' },
  ])
  expect(staged.decisions.map((d) => d.issueGroup)).toEqual(['purchase_conflict', 'purchase_conflict'])
  expect(await commitDecisions(staged.txns, staged.decisions, repo)).toMatchObject({ added: 0 })
})

it('only links an unnumbered wallet payment after a person picks the right existing entry', async () => {
  const repo = new MemoryRepo()
  const actual = { ...payment, orderId: undefined, paymentId: 'ALIPAY-RECEIPT-1' }
  const other = { ...actual, paymentId: 'ALIPAY-RECEIPT-2', m: '同額的另一筆' }
  for (const row of [actual, other]) {
    const b = await batch(repo, [row])
    choosePurchase(b.decisions[0]!, 'accept')
    expect(await commitDecisions(b.txns, b.decisions, repo)).toMatchObject({ added: 1 })
  }
  const incoming = await batch(repo, [order])
  const decision = incoming.decisions[0]!
  expect(decision.purchaseUpdate).toBeUndefined()
  expect(decision.purchaseOptions).toHaveLength(2)
  const target = decision.purchaseOptions?.find((item) => item.purchase?.paymentId === actual.paymentId)!
  selectManuallyLinkedPurchase(decision, target.id)
  expect(decision.action).toBe('unknown')
  expect(await commitDecisions(incoming.txns, incoming.decisions, repo)).toMatchObject({ added: 0 })
  choosePurchase(decision, 'accept')
  expect(await commitDecisions(incoming.txns, incoming.decisions, repo)).toMatchObject({ added: 0, updatedPurchases: 1 })
  expect(await repo.getEntry(target.id)).toMatchObject({ date: '2026-01-31', amountCents: 1288 })
  expect(await repo.listEntries()).toHaveLength(2)
  const repeat = await batch(repo, [actual, order])
  expect(repeat.decisions.every((d) => d.dropReason === 'duplicate')).toBe(true)
})

it('does not guess a matching order across shopping platforms', async () => {
  const repo = new MemoryRepo()
  const earlier = await batch(repo, [{ ...payment, orderId: undefined }])
  choosePurchase(earlier.decisions[0]!, 'accept')
  await commitDecisions(earlier.txns, earlier.decisions, repo)
  const next = await batch(repo, [{ ...order, platform: '抖音' }])
  expect(next.decisions[0]?.purchaseOptions).toBeUndefined()
})

it('can manually link a wallet screenshot that displays no order number and no receipt number', async () => {
  const repo = new MemoryRepo()
  const first = await batch(repo, [{ ...payment, orderId: undefined }])
  choosePurchase(first.decisions[0]!, 'accept')
  await commitDecisions(first.txns, first.decisions, repo)
  const later = await batch(repo, [order])
  const d = later.decisions[0]!
  expect(d.purchaseOptions).toHaveLength(1)
  expect(d.purchaseUpdate).toBeUndefined()
  selectManuallyLinkedPurchase(d, d.purchaseOptions![0]!.id)
  choosePurchase(d, 'accept')
  expect(await commitDecisions(later.txns, later.decisions, repo)).toMatchObject({ added: 0, updatedPurchases: 1 })
  expect(await repo.listEntries()).toMatchObject([{ date: '2026-01-31', amountCents: 1288 }])
})
