/**
 * commitDecisions：写库的唯一路径。
 *
 * 这组测试只关心两件事：
 * 1. 哪些 Decision 真的会变成 Entry（写入条件、幂等、空 dedupKey 护栏）；
 * 2. 写不进去 / 索引写失败时，调用方看到的结果是什么。
 *
 * 断言全部落在可见状态上（返回值 + Repo 里的 entries / 索引），
 * 不去数内部调用了谁几次。
 */

import { describe, expect, it, vi } from 'vitest'

import { commitDecisions } from '../src/core/pipeline/commit'
import { MemoryRepo } from '../src/core/store/memory-repo'

import type { Decision, ReviewAction, ReviewState, Txn } from '../src/core/model/types'

const NOW = '2026-11-13T04:00:00+08:00'

let seq = 0

function makeTxn(patch: Partial<Txn> = {}): Txn {
  seq += 1
  return {
    id: `txn-${seq}`,
    batchId: 'batch-commit',
    occurredAt: '2026-03-10T09:00:00+08:00',
    date: '2026-03-10',
    amountCents: 12800,
    direction: 'out',
    flowType: 'expense',
    merchant: '京东商城',
    merchantKey: '京东商城',
    tags: [],
    sourceRef: { source: 'alipay', batchId: 'batch-commit', rowNo: seq },
    externalId: `ext-${seq}`,
    fingerprint: `fp-${seq}`,
    dedupKey: `alipay|ext-${seq}`,
    ...patch,
  }
}

function decisionFor(txn: Txn, patch: Partial<Decision> = {}): Decision {
  return {
    txnId: txn.id,
    action: 'accept',
    confidence: 0.95,
    origin: 'rule',
    locked: false,
    state: 'confirmed',
    ...patch,
  }
}

/** accept 之外的动作：M0 都没有落库能力 */
const NON_ACCEPT_ACTIONS: ReviewAction[] = ['drop', 'merge', 'unknown']

/** confirmed 之外的状态都不算用户已确认 */
const UNCONFIRMED_STATES: ReviewState[] = ['pending', 'reviewing', 'posted', 'reverted']

// ============================================================
// 写入条件
// ============================================================

describe('写入条件', () => {
  it('accept + confirmed：写入 1 条，Entry id 为 e_ + txnId', async () => {
    const repo = new MemoryRepo()
    const txn = makeTxn({ id: 'txn-written' })

    const result = await commitDecisions([txn], [decisionFor(txn)], repo, () => NOW)

    expect(result).toEqual({ added: 1, skipped: 0 })
    const entries = await repo.listEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0]?.id).toBe('e_txn-written')
    expect(entries[0]?.txnId).toBe('txn-written')
  })

  it.each(UNCONFIRMED_STATES)('accept + %s：不写入，skipped 计 1', async (state) => {
    const repo = new MemoryRepo()
    const txn = makeTxn()

    const result = await commitDecisions(
      [txn],
      [decisionFor(txn, { state })],
      repo,
      () => NOW,
    )

    expect(result).toEqual({ added: 0, skipped: 1 })
    expect(await repo.listEntries()).toHaveLength(0)
  })

  it.each(NON_ACCEPT_ACTIONS)('%s + confirmed：不写入，skipped 计 1', async (action) => {
    const repo = new MemoryRepo()
    const txn = makeTxn()

    const result = await commitDecisions(
      [txn],
      [decisionFor(txn, { action })],
      repo,
      () => NOW,
    )

    expect(result).toEqual({ added: 0, skipped: 1 })
    expect(await repo.listEntries()).toHaveLength(0)
  })

  it('空 decisions：added 0、skipped 0，不写库', async () => {
    const repo = new MemoryRepo()

    const result = await commitDecisions([makeTxn()], [], repo, () => NOW)

    expect(result).toEqual({ added: 0, skipped: 0 })
    expect(await repo.listEntries()).toHaveLength(0)
  })

  it('txnId 在 txns 里不存在：不抛错，skipped 计 1', async () => {
    const repo = new MemoryRepo()
    const ghost: Decision = {
      txnId: 'txn-that-does-not-exist',
      action: 'accept',
      confidence: 0.95,
      origin: 'rule',
      locked: false,
      state: 'confirmed',
    }

    await expect(commitDecisions([], [ghost], repo, () => NOW)).resolves.toEqual({
      added: 0,
      skipped: 1,
    })
    expect(await repo.listEntries()).toHaveLength(0)
  })
})

// ============================================================
// 幂等：同一个强 ID 不能写两次
// ============================================================

describe('dedupKey 复核（幂等）', () => {
  it('同一 dedupKey 提交两次：第二次 skipped，entries 仍只有 1 条', async () => {
    const repo = new MemoryRepo()
    const txn = makeTxn({ dedupKey: 'alipay|repeat-key' })
    const decisions = [decisionFor(txn)]

    const first = await commitDecisions([txn], decisions, repo, () => NOW)
    const second = await commitDecisions([txn], decisions, repo, () => NOW)

    expect(first).toEqual({ added: 1, skipped: 0 })
    expect(second).toEqual({ added: 0, skipped: 1 })
    expect(await repo.listEntries()).toHaveLength(1)
  })

  it('同一批里两条同 dedupKey：只写第一条，第二条 skipped', async () => {
    const repo = new MemoryRepo()
    const firstTxn = makeTxn({ dedupKey: 'alipay|batch-duplicate' })
    const secondTxn = makeTxn({ dedupKey: 'alipay|batch-duplicate' })

    const result = await commitDecisions(
      [firstTxn, secondTxn],
      [decisionFor(firstTxn), decisionFor(secondTxn)],
      repo,
      () => NOW,
    )

    expect(result).toEqual({ added: 1, skipped: 1 })
    expect(await repo.listEntries()).toHaveLength(1)
  })

  it('空 dedupKey 不参与复核：一次 commit 两条无单号条目都写入', async () => {
    const repo = new MemoryRepo()
    const firstTxn = makeTxn({
      id: 'txn-no-key-a',
      externalId: null,
      dedupKey: '',
      fingerprint: 'fp-no-key-a',
    })
    const secondTxn = makeTxn({
      id: 'txn-no-key-b',
      externalId: null,
      dedupKey: '',
      fingerprint: 'fp-no-key-b',
    })

    const result = await commitDecisions(
      [firstTxn, secondTxn],
      [decisionFor(firstTxn), decisionFor(secondTxn)],
      repo,
      () => NOW,
    )

    expect(result).toEqual({ added: 2, skipped: 0 })
    const ids = (await repo.listEntries()).map((entry) => entry.id).sort()
    expect(ids).toEqual(['e_txn-no-key-a', 'e_txn-no-key-b'])
  })

  it('库里已有无单号条目时，新的无单号条目仍能写入', async () => {
    const repo = new MemoryRepo()
    const firstTxn = makeTxn({
      id: 'txn-no-key-first',
      externalId: null,
      dedupKey: '',
      fingerprint: 'fp-no-key-first',
    })
    const secondTxn = makeTxn({
      id: 'txn-no-key-second',
      externalId: null,
      dedupKey: '',
      fingerprint: 'fp-no-key-second',
    })

    await commitDecisions([firstTxn], [decisionFor(firstTxn)], repo, () => NOW)
    const result = await commitDecisions([secondTxn], [decisionFor(secondTxn)], repo, () => NOW)

    expect(result).toEqual({ added: 1, skipped: 0 })
    expect(await repo.listEntries()).toHaveLength(2)
  })
})

// ============================================================
// 索引更新失败：账已落库，不能整体判失败
// ============================================================

describe('索引更新失败', () => {
  it('appendEntries 成功后 addFingerprints 抛错：返回成功 + warnings，entries 已落库', async () => {
    const repo = new MemoryRepo()
    const txn = makeTxn()
    const spy = vi.spyOn(repo, 'addFingerprints').mockRejectedValue(new Error('磁盘已满'))

    try {
      const result = await commitDecisions([txn], [decisionFor(txn)], repo, () => NOW)

      expect(result.added).toBe(1)
      expect(result.skipped).toBe(0)
      expect(result.warnings).toBeDefined()
      expect(result.warnings?.length).toBeGreaterThan(0)
      expect(result.warnings?.join(' ')).toContain('指纹')
      expect(await repo.listEntries()).toHaveLength(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('写入后 hasFingerprint / findByDedupKey 立即可用', async () => {
    const repo = new MemoryRepo()
    const txn = makeTxn({
      id: 'txn-indexed',
      fingerprint: 'fp-indexed',
      dedupKey: 'alipay|indexed-key',
    })

    await commitDecisions([txn], [decisionFor(txn)], repo, () => NOW)

    expect(await repo.hasFingerprint('fp-indexed')).toBe(true)
    const found = await repo.findByDedupKey('alipay|indexed-key')
    expect(found?.id).toBe('e_txn-indexed')
  })
})

// ============================================================
// 字段搬运
// ============================================================

describe('Txn 字段带进 Entry', () => {
  it('分类、金额、flowType、sourceRef 等字段原样写入', async () => {
    const repo = new MemoryRepo()
    const txn = makeTxn({
      id: 'txn-fields',
      batchId: 'batch-fields',
      occurredAt: '2026-03-10T12:31:05+08:00',
      date: '2026-03-10',
      amountCents: 3550,
      direction: 'out',
      flowType: 'expense',
      merchant: '美团外卖',
      merchantKey: '美团外卖',
      description: '午餐',
      categoryId: 'cat_food',
      subCategoryId: 'cat_food_lunch',
      payMethod: '零钱',
      note: '加班餐',
      tags: ['加班'],
      sourceStatus: '支付成功',
      tradeType: '商户消费',
      sourceRef: { source: 'wechat', batchId: 'batch-fields', rowNo: 12 },
      externalId: 'wx-1',
      fingerprint: 'fp-fields',
      dedupKey: 'wechat|wx-1',
    })

    const result = await commitDecisions([txn], [decisionFor(txn)], repo, () => NOW)

    expect(result).toEqual({ added: 1, skipped: 0 })
    const entry = (await repo.listEntries())[0]

    expect(entry).toMatchObject({
      txnId: 'txn-fields',
      batchId: 'batch-fields',
      occurredAt: '2026-03-10T12:31:05+08:00',
      date: '2026-03-10',
      amountCents: 3550,
      direction: 'out',
      flowType: 'expense',
      merchant: '美团外卖',
      merchantKey: '美团外卖',
      description: '午餐',
      categoryId: 'cat_food',
      subCategoryId: 'cat_food_lunch',
      payMethod: '零钱',
      note: '加班餐',
      tags: ['加班'],
      sourceStatus: '支付成功',
      tradeType: '商户消费',
      sourceRef: { source: 'wechat', batchId: 'batch-fields', rowNo: 12 },
      externalId: 'wx-1',
      fingerprint: 'fp-fields',
      dedupKey: 'wechat|wx-1',
      createdAt: NOW,
      updatedAt: NOW,
    })
  })
})
