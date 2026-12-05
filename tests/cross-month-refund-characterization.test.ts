import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createDefaultParsers } from '../src/core/ingest'
import { commitDecisions, importBytes, reconcileImportedRefunds } from '../src/core/pipeline'
import { toMarkdown } from '../src/core/export'
import { totalsOf } from '../src/core/export/format'
import { MemoryRepo } from '../src/core/store/memory-repo'
import { JsonlRepo } from '../src/core/store/jsonl-repo'
import type { Repo } from '../src/core/model/types'
import { NodeFilePort } from './helpers/node-file-port'

const wechat = [
  '微信支付账单明细',
  '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
]
async function preview(repo: Repo, month: string, row: string) {
  const bytes = new TextEncoder().encode([...wechat, row].join('\n'))
  const result = await importBytes({ fileName: `微信支付账单-${month}.csv`, bytes }, repo, {
    parsers: createDefaultParsers(),
  })
  expect(result.failedRows).toEqual([])
  expect(result.txns).toHaveLength(1)
  return result
}
async function post(repo: Repo, result: Awaited<ReturnType<typeof preview>>) {
  return commitDecisions(result.txns, result.decisions.map((d) => ({
    ...d, state: 'confirmed' as const,
  })), repo)
}
const purchase = (status: string) =>
  `2026-11-30 12:00:00,商户消费,拼多多,测试纸巾,支出,60.00,零钱,${status},420000000000900001,,`
const refund = '2026-12-01 12:05:00,拼多多平台商户-退款,拼多多,测试纸巾,收入,60.00,零钱,已退款,420000000000900002,,'

it.each(['支付成功', '已全额退款'])('posts the cross-month payment and refund independently (%s)', async (status) => {
  const repo = new MemoryRepo()
  expect((await post(repo, await preview(repo, '2026-11', purchase(status)))).added).toBe(1)
  expect((await post(repo, await preview(repo, '2026-12', refund))).added).toBe(1)
  expect((await post(repo, await preview(repo, '2026-12', refund))).added).toBe(0)
  const entries = await repo.listEntries()
  const original = entries.find((e) => e.flowType === 'expense')
  expect(entries.find((e) => e.flowType === 'refund')?.refundOf).toBe(original?.id)
  expect(totalsOf(entries.filter((e) => e.date.startsWith('2026-11')))).toMatchObject({ net: 6000 })
  expect(totalsOf(entries.filter((e) => e.date.startsWith('2026-12')))).toMatchObject({ net: -6000, income: 0 })
  expect(totalsOf(entries)).toMatchObject({ expense: 6000, refund: 6000, income: 0, net: 0 })
})

it('keeps refund-first imports pending until the original payment is available', async () => {
  const repo = new MemoryRepo()
  const pending = await preview(repo, '2026-12', refund)
  expect(pending.decisions[0]).toMatchObject({ action: 'unknown', issueGroup: 'refund_unpaired' })
  expect((await post(repo, pending)).added).toBe(0)
  // Posting cannot bypass the check just because a client accidentally marked it accepted.
  const forced = await commitDecisions(pending.txns, pending.decisions.map((d) => ({
    ...d, action: 'accept' as const, state: 'confirmed' as const,
  })), repo)
  expect(forced.added).toBe(0)
  expect(forced.pendingRefundIds).toEqual([pending.txns[0]!.id])
  expect(await repo.listEntries()).toEqual([])
  await post(repo, await preview(repo, '2026-11', purchase('已全额退款')))
  await reconcileImportedRefunds(pending.txns, pending.decisions, repo)
  expect(pending.decisions[0]?.action).toBe('accept')
  expect((await post(repo, pending)).added).toBe(1)
  expect(totalsOf(await repo.listEntries())).toMatchObject({ net: 0 })
})

it('does not guess between two same-merchant, same-amount original payments', async () => {
  const repo = new MemoryRepo()
  const first = await preview(repo, '2026-11', purchase('支付成功'))
  await post(repo, first)
  const other = { ...(await repo.listEntries())[0]!, id: 'other-expense', dedupKey: 'other' }
  await repo.appendEntries([other])
  const pending = await preview(repo, '2026-12', refund)
  expect(pending.decisions[0]).toMatchObject({ action: 'unknown', issueGroup: 'refund_unpaired' })
  expect((await post(repo, pending)).added).toBe(0)
  expect(totalsOf(await repo.listEntries())).toMatchObject({ net: 12000 })
})

it('writes both month reports from an on-disk ledger reopened between imports', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-finance-cross-month-'))
  const reopen = () => new JsonlRepo(root, new NodeFilePort())
  try {
    let repo = reopen()
    const held = await preview(repo, '2026-12', refund)
    expect((await post(repo, held)).added).toBe(0)
    repo = reopen()
    expect((await post(repo, await preview(repo, '2026-11', purchase('已全额退款')))).added).toBe(1)
    await reconcileImportedRefunds(held.txns, held.decisions, repo)
    expect((await post(repo, held)).added).toBe(1)
    const entries = await reopen().listEntries()
    const reports = toMarkdown(entries, { monthFiles: true })
    expect(reports.get('账单/2026-11.md')).toContain('净支出：60.00')
    expect(reports.get('账单/2026-12.md')).toContain('净支出：-60.00')
    await reconcileImportedRefunds(held.txns, held.decisions, reopen())
    expect(held.decisions[0]).toMatchObject({ action: 'drop', dropReason: 'duplicate' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
