import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { itemizedCategoryTotals } from '../src/core/entry/itemized-stats'
import { parseProductDrafts, saveBillDetails, type ProductDraft } from '../src/core/entry/product-edit'
import type { Category, Entry } from '../src/core/model/types'
import { JsonlRepo } from '../src/core/store/jsonl-repo'
import { NodeFilePort } from './helpers/node-file-port'

const when = '2026-11-10T11:00:27+08:00'
const bill: Entry = {
  id: 'bill-1', batchId: 'batch-1', date: '2026-11-10', occurredAt: when,
  flowType: 'expense', amountCents: 6200, direction: 'out', merchant: 'Example',
  merchantKey: 'example', sourceRef: { source: 'alipay', batchId: 'batch-1', rowNo: 1 },
  tags: [], fromAccountId: 'acct_external', accountOrigin: 'fallback', fingerprint: 'fingerprint-1',
  dedupKey: 'alipay|test-id', externalId: 'test-id', createdAt: when, updatedAt: when,
}
const category = (id: string, parentId?: string): Category => ({
  id, name: id, parentId, kind: 'expense', builtin: false, hidden: false, order: 0,
})
const categories = [category('food'), category('drinks', 'food'), category('sparkling', 'drinks'), category('eggs', 'food')]
const row = (id: string, patch: Partial<ProductDraft> = {}): ProductDraft => ({
  id, name: '', specification: '', unit: '', quantity: '', unitPriceCents: '',
  originalSubtotalCents: '', paidAmountCents: '', categoryId: '', ...patch,
})
const items = [
  row('eggs', { name: 'Eggs', specification: 'Grade A', unit: 'box', quantity: '2', unitPriceCents: '25.00', originalSubtotalCents: '50', paidAmountCents: '50', categoryId: 'eggs' }),
  row('water', { name: 'Sparkling water', paidAmountCents: '12.0', categoryId: 'sparkling' }),
]

describe('bill detail editor storage', () => {
  it('leaves unknown values absent and rejects invalid quantities, amounts and cent precision', () => {
    expect(parseProductDrafts([row('a', { name: 'Tea', quantity: '0.25' }), row('blank')])).toEqual([
      { id: 'a', name: 'Tea', quantity: 0.25 },
    ])
    expect(() => parseProductDrafts([row('a', { quantity: '0' })])).toThrow('invalid-quantity')
    expect(() => parseProductDrafts([row('a', { paidAmountCents: '1.001' })])).toThrow('invalid-item-money')
    expect(() => parseProductDrafts([row('a', { paidAmountCents: '-1' })])).toThrow('invalid-item-money')
  })

  it('reopens an edited bill as one original entry, guards concurrent stale edits and checks totals', async () => {
    const root = await mkdtemp(join(tmpdir(), 'personal-finance-products-'))
    const reopen = () => new JsonlRepo(root, new NodeFilePort())
    try {
      const repo = reopen()
      await repo.appendEntries([bill])
      const snapshot = (await repo.getEntry(bill.id))!
      await expect(saveBillDetails(repo, snapshot, {}, [row('bad', { paidAmountCents: '63' })], categories)).rejects.toThrow('allocation-mismatch')
      await expect(saveBillDetails(repo, snapshot, {}, [row('bad', { paidAmountCents: '61' })], categories)).rejects.toThrow('allocation-mismatch')
      await expect(saveBillDetails(repo, snapshot, {}, [row('bad', { name: 'Tea', categoryId: 'unknown' })], categories)).rejects.toThrow('missing-category')
      expect((await repo.getEntry(bill.id))?.productDetails).toBeUndefined()
      const results = await Promise.allSettled([
        saveBillDetails(repo, snapshot, {}, items, categories),
        saveBillDetails(repo, snapshot, {}, [row('old', { name: 'Old edit' })], categories),
      ])
      expect(results[0]?.status).toBe('fulfilled')
      expect(results[1]).toMatchObject({ status: 'rejected', reason: new Error('stale-entry') })

      const currentRepo = reopen()
      const persisted = await currentRepo.listEntries()
      expect(persisted).toHaveLength(1)
      expect(persisted[0]).toMatchObject({ amountCents: 6200, occurredAt: when, fingerprint: bill.fingerprint, productDetails: parseProductDrafts(items) })
      const totals = itemizedCategoryTotals(persisted, categories)
      expect(totals.direct.get('eggs')).toBe(5000)
      expect(totals.subtree.get('drinks')).toBe(1200)
      expect(totals.subtree.get('food')).toBe(6200)

      await saveBillDetails(currentRepo, persisted[0]!, {}, [items[0]!, row('water', { name: 'Sparkling water' })], categories)
      const incomplete = await reopen().listEntries()
      expect(incomplete[0]?.productDetails?.[1]).not.toHaveProperty('paidAmountCents')
      expect(itemizedCategoryTotals(incomplete, categories).direct.get('cat_other')).toBe(1200)
      await currentRepo.removeEntries([bill.id])
      await expect(saveBillDetails(currentRepo, incomplete[0]!, {}, items, categories)).rejects.toThrow('stale-entry')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
