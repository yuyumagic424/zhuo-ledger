import { describe, expect, it, vi } from 'vitest'

import type { Entry, Txn } from '../src/core/model/types'
import type { MatchCandidate, MatchOutcome } from '../src/core/match/index'
import { matchTxns, merchantSimilarity } from '../src/core/match/index'
import { MemoryRepo } from '../src/core/store/index'

// ============================================================
// 测试数据工厂
// ============================================================

let seq = 0

function nextId(prefix: string): string {
  seq += 1
  return `${prefix}-${String(seq).padStart(3, '0')}`
}

function makeTxn(patch: Partial<Txn> = {}): Txn {
  const id = patch.id ?? nextId('txn')
  const date = patch.date ?? '2026-03-15'
  seq += 1
  return {
    id,
    batchId: 'batch-1',
    occurredAt: `${date}T10:00:00+08:00`,
    date,
    amountCents: 3200,
    direction: 'out',
    flowType: 'expense',
    merchant: '星巴克咖啡',
    merchantKey: '星巴克咖啡',
    tags: [],
    sourceRef: { source: 'alipay', batchId: 'batch-1', rowNo: seq },
    externalId: null,
    fingerprint: `fp-${id}`,
    dedupKey: `alipay|${id}`,
    ...patch,
  }
}

function makeEntry(patch: Partial<Entry> = {}): Entry {
  const id = patch.id ?? nextId('entry')
  const date = patch.date ?? '2026-03-15'
  seq += 1
  return {
    id,
    batchId: 'batch-1',
    occurredAt: `${date}T10:00:00+08:00`,
    date,
    amountCents: 3200,
    direction: 'out',
    flowType: 'expense',
    merchant: '星巴克咖啡',
    merchantKey: '星巴克咖啡',
    tags: [],
    fromAccountId: 'acc-alipay',
    accountOrigin: 'rule',
    sourceRef: { source: 'alipay', batchId: 'batch-1', rowNo: seq },
    externalId: null,
    fingerprint: `fp-${id}`,
    dedupKey: `alipay|${id}`,
    createdAt: '2026-03-15T02:00:00.000Z',
    updatedAt: '2026-03-15T02:00:00.000Z',
    ...patch,
  }
}

/** 断言并取出 candidate 分支，避免测试里到处写类型收窄 */
function candidatesOf(outcome: MatchOutcome | undefined): MatchCandidate[] {
  if (outcome === undefined) throw new Error('没有拿到 outcome')
  if (outcome.kind !== 'candidate') {
    throw new Error(`期望 candidate，实际是 ${outcome.kind}`)
  }
  return outcome.candidates
}

async function makeRepo(entries: Entry[], fingerprints: string[] = []): Promise<MemoryRepo> {
  const repo = new MemoryRepo()
  if (entries.length > 0) await repo.appendEntries(entries)
  if (fingerprints.length > 0) await repo.addFingerprints(fingerprints)
  return repo
}

// ============================================================
// merchantSimilarity：字符 bigram Dice 系数
// ============================================================

describe('merchantSimilarity', () => {
  it('完全相同返回 1（忽略大小写与空白）', () => {
    expect(merchantSimilarity('星巴克咖啡', '星巴克咖啡')).toBe(1)
    expect(merchantSimilarity('Starbucks Coffee', 'starbuckscoffee')).toBe(1)
  })

  it('两边都空返回 0，单边空也返回 0', () => {
    expect(merchantSimilarity('', '')).toBe(0)
    expect(merchantSimilarity('  ', '\t\n')).toBe(0)
    expect(merchantSimilarity('星巴克', '')).toBe(0)
    expect(merchantSimilarity('', '星巴克')).toBe(0)
  })

  it('部分重合落在 0~1 之间', () => {
    const score = merchantSimilarity('星巴克', '星巴克咖啡')
    expect(score).toBeGreaterThan(0)
    expect(score).toBeLessThan(1)
  })

  it('完全无关的商户为 0', () => {
    expect(merchantSimilarity('星巴克', '苹果应用商店')).toBe(0)
  })

  it('中英混合：同一家店的中英文混写仍然很高', () => {
    const high = merchantSimilarity('Starbucks星巴克', 'starbucks 星巴克咖啡')
    expect(high).toBeGreaterThan(0.8)
    expect(high).toBeLessThanOrEqual(1)

    // 中文和英文写法完全不同 → 不相似
    expect(merchantSimilarity('Starbucks', '星巴克')).toBe(0)
  })
})

// ============================================================
// L1：强 ID
// ============================================================

describe('matchTxns L1 强 ID', () => {
  it('同一 dedupKey 第二次出现 → duplicate by dedupKey，entryId 正确', async () => {
    const entry = makeEntry({ id: 'entry-l1', dedupKey: 'alipay|T-1001' })
    const repo = await makeRepo([entry])

    const txn = makeTxn({ id: 'txn-l1', dedupKey: 'alipay|T-1001' })
    const outcome = (await matchTxns([txn], repo)).get('txn-l1')

    expect(outcome).toEqual({ kind: 'duplicate', by: 'dedupKey', entryId: 'entry-l1' })
  })

  it('dedupKey 为空白串时不走 L1，继续走 L2（指纹 → 候选）', async () => {
    const entry = makeEntry({ id: 'entry-l1b', dedupKey: 'alipay|OTHER', fingerprint: 'fp-l1b' })
    const repo = await makeRepo([entry], ['fp-l1b'])

    const txn = makeTxn({ id: 'txn-l1b', dedupKey: '   ', fingerprint: 'fp-l1b' })
    expect((await matchTxns([txn], repo)).get('txn-l1b')).toEqual({
      kind: 'candidate',
      candidates: [],
    })
  })
})

// ============================================================
// L2：指纹（降级为候选，绝不硬判重复）
// ============================================================

describe('matchTxns L2 指纹', () => {
  it('dedupKey 为 null 但 fingerprint 相同 → candidate（空候选），不是 duplicate', async () => {
    const entry = makeEntry({ id: 'entry-l2', dedupKey: 'alipay|T-2001', fingerprint: 'fp-shared' })
    const repo = await makeRepo([entry], ['fp-shared'])

    const txn = makeTxn({
      id: 'txn-l2',
      dedupKey: null as unknown as string,
      fingerprint: 'fp-shared',
      // 故意让商户/时间都不一样，证明 L2 在 L3 之前命中
      merchant: '完全不同的商户',
      merchantKey: '完全不同的商户',
      date: '2026-03-20',
      occurredAt: '2026-03-20T10:00:00+08:00',
    })

    const outcome = (await matchTxns([txn], repo)).get('txn-l2')
    expect(outcome).toEqual({ kind: 'candidate', candidates: [] })
    expect(outcome).not.toHaveProperty('entryId')
  })

  it('指纹相同即命中，不要求指纹索引里有该条目本身', async () => {
    const repo = await makeRepo([], ['fp-only-index'])
    const txn = makeTxn({ id: 'txn-l2b', fingerprint: 'fp-only-index' })
    expect((await matchTxns([txn], repo)).get('txn-l2b')).toEqual({
      kind: 'candidate',
      candidates: [],
    })
  })

  // P0-2 回归：指纹按分钟粒度，12:31:05 与 12:31:40 会撞同一个指纹。
  // 指纹只能说明「疑似重复」，不能说明「一定重复」——两笔都是真实消费。
  it('同分钟不同秒、交易号不同的两笔 → 不是 duplicate', async () => {
    const entry = makeEntry({
      id: 'entry-same-minute',
      date: '2026-03-02',
      occurredAt: '2026-03-02T12:31:05+08:00',
      amountCents: 3200,
      merchant: '星巴克',
      merchantKey: '星巴克',
      fingerprint: 'fp-same-minute',
      dedupKey: 'alipay|SB-001',
    })
    const repo = await makeRepo([entry])

    const txn = makeTxn({
      id: 'txn-same-minute',
      date: '2026-03-02',
      occurredAt: '2026-03-02T12:31:40+08:00',
      amountCents: 3200,
      merchant: '星巴克',
      merchantKey: '星巴克',
      fingerprint: 'fp-same-minute',
      dedupKey: 'alipay|SB-002',
    })

    const outcome = (await matchTxns([txn], repo)).get('txn-same-minute')
    expect(outcome?.kind).not.toBe('duplicate')
    expect(outcome).toEqual({ kind: 'candidate', candidates: [] })
  })
})

// ============================================================
// L3：模糊匹配
// ============================================================

describe('matchTxns L3 模糊匹配', () => {
  it('时间差 2 天 + 金额相同 + 商户名相似 → candidate', async () => {
    const entry = makeEntry({
      id: 'entry-l3',
      date: '2026-03-13',
      occurredAt: '2026-03-13T10:00:00+08:00',
      merchant: '星巴克咖啡店',
      merchantKey: '星巴克咖啡店',
      fingerprint: 'fp-entry-l3',
      dedupKey: 'alipay|entry-l3',
    })
    const repo = await makeRepo([entry])

    const txn = makeTxn({ id: 'txn-l3', date: '2026-03-15' })
    const candidates = candidatesOf((await matchTxns([txn], repo)).get('txn-l3'))

    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({ entryId: 'entry-l3' })
    expect(candidates[0]?.score).toBeGreaterThan(0)
    expect(candidates[0]?.score).toBeLessThanOrEqual(1)
    expect(typeof candidates[0]?.reason).toBe('string')
    expect(candidates[0]?.reason.length).toBeGreaterThan(0)
  })

  it('时间差 5 天（超出默认 3 天窗口）→ none', async () => {
    const entry = makeEntry({
      id: 'entry-l3-day',
      date: '2026-03-10',
      occurredAt: '2026-03-10T10:00:00+08:00',
      fingerprint: 'fp-entry-day',
      dedupKey: 'alipay|entry-day',
    })
    const repo = await makeRepo([entry])

    const txn = makeTxn({ id: 'txn-l3-day', date: '2026-03-15' })
    expect((await matchTxns([txn], repo)).get('txn-l3-day')).toEqual({ kind: 'none' })
  })

  it('金额差 200 分（超出默认 ±100 分容差）→ none', async () => {
    const entry = makeEntry({
      id: 'entry-l3-amount',
      amountCents: 3400,
      fingerprint: 'fp-entry-amount',
      dedupKey: 'alipay|entry-amount',
    })
    const repo = await makeRepo([entry])

    const txn = makeTxn({ id: 'txn-l3-amount', amountCents: 3200 })
    expect((await matchTxns([txn], repo)).get('txn-l3-amount')).toEqual({ kind: 'none' })
  })

  it('商户完全不同 → none', async () => {
    const entry = makeEntry({
      id: 'entry-l3-merchant',
      merchant: '苹果应用商店',
      merchantKey: '苹果应用商店',
      fingerprint: 'fp-entry-merchant',
      dedupKey: 'alipay|entry-merchant',
    })
    const repo = await makeRepo([entry])

    const txn = makeTxn({ id: 'txn-l3-merchant' })
    expect((await matchTxns([txn], repo)).get('txn-l3-merchant')).toEqual({ kind: 'none' })
  })

  it('跨源不匹配：支付宝的 txn 不会匹配到微信的 entry', async () => {
    const entry = makeEntry({
      id: 'entry-l3-wechat',
      sourceRef: { source: 'wechat', batchId: 'batch-wx', rowNo: 1 },
      fingerprint: 'fp-entry-wechat',
      dedupKey: 'wechat|entry-wechat',
    })
    const repo = await makeRepo([entry])

    const txn = makeTxn({ id: 'txn-l3-cross', sourceRef: { source: 'alipay', batchId: 'batch-1', rowNo: 1 } })
    expect((await matchTxns([txn], repo)).get('txn-l3-cross')).toEqual({ kind: 'none' })
  })

  it('多个候选按 score 降序返回', async () => {
    const repo = await makeRepo([
      makeEntry({
        id: 'entry-far',
        date: '2026-03-12',
        occurredAt: '2026-03-12T10:00:00+08:00',
        merchant: '星巴克咖',
        merchantKey: '星巴克咖',
        dedupKey: 'alipay|entry-far',
        fingerprint: 'fp-entry-far',
      }),
      makeEntry({
        id: 'entry-near',
        date: '2026-03-15',
        occurredAt: '2026-03-15T10:00:00+08:00',
        merchant: '星巴克咖啡',
        merchantKey: '星巴克咖啡',
        dedupKey: 'alipay|entry-near',
        fingerprint: 'fp-entry-near',
      }),
      makeEntry({
        id: 'entry-mid',
        date: '2026-03-13',
        occurredAt: '2026-03-13T10:00:00+08:00',
        merchant: '星巴克咖啡店',
        merchantKey: '星巴克咖啡店',
        dedupKey: 'alipay|entry-mid',
        fingerprint: 'fp-entry-mid',
      }),
    ])

    const txn = makeTxn({ id: 'txn-multi', date: '2026-03-15' })
    const candidates = candidatesOf((await matchTxns([txn], repo)).get('txn-multi'))

    expect(candidates.map((candidate) => candidate.entryId)).toEqual([
      'entry-near',
      'entry-mid',
      'entry-far',
    ])

    const scores = candidates.map((candidate) => candidate.score)
    expect(scores[0]).toBeGreaterThan(scores[1] ?? 0)
    expect(scores[1]).toBeGreaterThan(scores[2] ?? 0)
  })

  it('自定义 MatchOptions：收紧窗口 / 容差 / 阈值后同一笔变成 none', async () => {
    const entry = makeEntry({
      id: 'entry-opts',
      date: '2026-03-13',
      occurredAt: '2026-03-13T10:00:00+08:00',
      merchant: '星巴克咖啡店',
      merchantKey: '星巴克咖啡店',
      fingerprint: 'fp-entry-opts',
      dedupKey: 'alipay|entry-opts',
    })
    const repo = await makeRepo([entry])
    const txn = makeTxn({ id: 'txn-opts', date: '2026-03-15' })

    expect(candidatesOf((await matchTxns([txn], repo)).get('txn-opts'))).toHaveLength(1)
    expect((await matchTxns([txn], repo, { dayWindow: 1 })).get('txn-opts')).toEqual({
      kind: 'none',
    })
    expect((await matchTxns([txn], repo, { merchantThreshold: 0.999 })).get('txn-opts')).toEqual({
      kind: 'none',
    })

    // 金额差 50 分：默认 ±100 分容差内是候选，收紧到 ±10 分后不是
    const entryNearAmount = makeEntry({
      id: 'entry-opts-amount',
      date: '2026-03-15',
      occurredAt: '2026-03-15T10:00:00+08:00',
      amountCents: 3250,
      merchant: '星巴克咖啡店',
      merchantKey: '星巴克咖啡店',
      fingerprint: 'fp-entry-opts-amount',
      dedupKey: 'alipay|entry-opts-amount',
    })
    const repoAmount = await makeRepo([entryNearAmount])
    const txnAmount = makeTxn({ id: 'txn-opts-amount', date: '2026-03-15' })

    expect(candidatesOf((await matchTxns([txnAmount], repoAmount)).get('txn-opts-amount'))).toHaveLength(1)
    expect(
      (await matchTxns([txnAmount], repoAmount, { amountToleranceCents: 10 })).get(
        'txn-opts-amount',
      ),
    ).toEqual({ kind: 'none' })
  })
})

// ============================================================
// 三级顺序与整体行为
// ============================================================

describe('matchTxns 整体行为', () => {
  it('L1 命中后不再走 L2 / L3', async () => {
    const entry = makeEntry({
      id: 'entry-short',
      dedupKey: 'alipay|T-3001',
      fingerprint: 'fp-short',
    })
    const repo = await makeRepo([entry], ['fp-short'])
    const hasFingerprint = vi.spyOn(repo, 'hasFingerprint')
    const listEntries = vi.spyOn(repo, 'listEntries')

    const txn = makeTxn({ id: 'txn-short', dedupKey: 'alipay|T-3001', fingerprint: 'fp-short' })
    const outcome = (await matchTxns([txn], repo)).get('txn-short')

    expect(outcome).toEqual({ kind: 'duplicate', by: 'dedupKey', entryId: 'entry-short' })
    expect(hasFingerprint).not.toHaveBeenCalled()
    // L1 命中即停，连候选池都不需要拉
    expect(listEntries).not.toHaveBeenCalled()
  })

  it('空 txns 返回空 Map，且不查库', async () => {
    const repo = await makeRepo([makeEntry({ id: 'entry-empty' })])
    const listEntries = vi.spyOn(repo, 'listEntries')

    const result = await matchTxns([], repo)
    expect(result.size).toBe(0)
    expect(listEntries).not.toHaveBeenCalled()
  })

  it('多笔 txn 各走各的支路，候选池只拉一次', async () => {
    const entryDup = makeEntry({
      id: 'entry-mix-l1',
      date: '2026-04-20',
      occurredAt: '2026-04-20T10:00:00+08:00',
      merchant: '无关商户甲',
      merchantKey: '无关商户甲',
      dedupKey: 'alipay|MIX-1',
      fingerprint: 'fp-mix-1',
    })
    const entryFp = makeEntry({
      id: 'entry-mix-l2',
      date: '2026-04-21',
      occurredAt: '2026-04-21T10:00:00+08:00',
      merchant: '无关商户乙',
      merchantKey: '无关商户乙',
      dedupKey: 'alipay|MIX-2',
      fingerprint: 'fp-mix-2',
    })
    const entryL3 = makeEntry({
      id: 'entry-mix-l3',
      date: '2026-03-14',
      occurredAt: '2026-03-14T10:00:00+08:00',
      merchant: '星巴克咖啡店',
      merchantKey: '星巴克咖啡店',
      dedupKey: 'alipay|MIX-3-entry',
      fingerprint: 'fp-mix-3-entry',
    })
    const repo = await makeRepo([entryDup, entryFp, entryL3], ['fp-mix-2'])
    const listEntries = vi.spyOn(repo, 'listEntries')

    const txns = [
      makeTxn({ id: 'txn-mix-l1', dedupKey: 'alipay|MIX-1', fingerprint: 'fp-mix-1' }),
      makeTxn({
        id: 'txn-mix-l2',
        dedupKey: null as unknown as string,
        fingerprint: 'fp-mix-2',
        date: '2026-03-16',
        occurredAt: '2026-03-16T10:00:00+08:00',
      }),
      makeTxn({
        id: 'txn-mix-l3',
        dedupKey: 'alipay|MIX-3-txn',
        fingerprint: 'fp-mix-3-txn',
        date: '2026-03-14',
        occurredAt: '2026-03-14T10:00:00+08:00',
      }),
      makeTxn({
        id: 'txn-mix-none',
        dedupKey: 'alipay|MIX-4-txn',
        fingerprint: 'fp-mix-4-txn',
        date: '2026-03-17',
        occurredAt: '2026-03-17T10:00:00+08:00',
        merchant: '苹果应用商店',
        merchantKey: '苹果应用商店',
        amountCents: 9999,
      }),
    ]

    const result = await matchTxns(txns, repo)

    expect(result.get('txn-mix-l1')).toEqual({
      kind: 'duplicate',
      by: 'dedupKey',
      entryId: 'entry-mix-l1',
    })
    expect(result.get('txn-mix-l2')).toEqual({ kind: 'candidate', candidates: [] })
    expect(candidatesOf(result.get('txn-mix-l3')).map((candidate) => candidate.entryId)).toEqual([
      'entry-mix-l3',
    ])
    expect(result.get('txn-mix-none')).toEqual({ kind: 'none' })

    // 关键性能约束：候选池一次性拉取，不在循环里对每笔 txn 调 listEntries
    expect(listEntries).toHaveBeenCalledTimes(1)
  })
})

// ============================================================
// 批内去重（P0-3 回归）
//
// 用户把两份重叠导出拼成一个 CSV 时，同一批里会出现 [X, Y, X]。
// 批内查重必须优先于 repo 查询，否则两条 X 都会 accept → 写两条 entry。
// ============================================================

describe('matchTxns 批内去重', () => {
  it('同批 [X, Y, X] 且单号相同 → 第二个 X 判 duplicate，指向前一个 X', async () => {
    const repo = new MemoryRepo()
    const date = '2026-03-02'
    const occurredAt = `${date}T12:31:05+08:00`
    const txns = [
      makeTxn({ id: 'txn-x1', date, occurredAt, dedupKey: 'alipay|X', fingerprint: 'fp-x' }),
      makeTxn({
        id: 'txn-y',
        date,
        occurredAt: `${date}T12:35:00+08:00`,
        amountCents: 1850,
        merchant: '滴滴出行',
        merchantKey: '滴滴出行',
        dedupKey: 'alipay|Y',
        fingerprint: 'fp-y',
      }),
      makeTxn({ id: 'txn-x2', date, occurredAt, dedupKey: 'alipay|X', fingerprint: 'fp-x' }),
    ]

    const result = await matchTxns(txns, repo)

    expect(result.get('txn-x1')).toEqual({ kind: 'none' })
    expect(result.get('txn-y')).toEqual({ kind: 'none' })
    expect(result.get('txn-x2')).toEqual({ kind: 'duplicate', by: 'dedupKey', txnId: 'txn-x1' })
  })

  it('同批两笔都无单号且指纹相同 → 第二笔 candidate，指向前一笔', async () => {
    const repo = new MemoryRepo()
    const date = '2026-03-02'
    const occurredAt = `${date}T12:31:05+08:00`
    const common = {
      date,
      occurredAt,
      dedupKey: '',
      fingerprint: 'fp-batch-same',
      amountCents: 3200,
      merchant: '星巴克',
      merchantKey: '星巴克',
    }

    const txns = [
      makeTxn({ ...common, id: 'txn-n1' }),
      makeTxn({
        id: 'txn-n2',
        date,
        occurredAt: `${date}T12:35:00+08:00`,
        amountCents: 1850,
        merchant: '滴滴出行',
        merchantKey: '滴滴出行',
        dedupKey: '',
        fingerprint: 'fp-batch-other',
      }),
      makeTxn({ ...common, id: 'txn-n3' }),
    ]

    const result = await matchTxns(txns, repo)

    expect(result.get('txn-n1')).toEqual({ kind: 'none' })
    expect(result.get('txn-n2')).toEqual({ kind: 'none' })
    expect(result.get('txn-n3')).toEqual({
      kind: 'candidate',
      candidates: [],
      txnId: 'txn-n1',
    })
  })

  it('批内命中优先于 repo 查询', async () => {
    const entry = makeEntry({
      id: 'entry-batch',
      dedupKey: 'alipay|BATCH-X',
      fingerprint: 'fp-batch-x',
    })
    const repo = await makeRepo([entry])

    const txns = [
      makeTxn({ id: 'txn-b1', dedupKey: 'alipay|BATCH-X', fingerprint: 'fp-batch-x' }),
      makeTxn({ id: 'txn-b2', dedupKey: 'alipay|BATCH-X', fingerprint: 'fp-batch-x' }),
    ]

    const result = await matchTxns(txns, repo)

    // 第一笔命中 repo 里的已入库条目，第二笔命中批内的第一笔
    expect(result.get('txn-b1')).toEqual({
      kind: 'duplicate',
      by: 'dedupKey',
      entryId: 'entry-batch',
    })
    expect(result.get('txn-b2')).toEqual({ kind: 'duplicate', by: 'dedupKey', txnId: 'txn-b1' })
  })

  it('两笔都有单号时，指纹相同也不按指纹判候选（靠单号，是真的两笔消费）', async () => {
    const repo = new MemoryRepo()
    const date = '2026-03-02'
    const occurredAt = `${date}T12:31:05+08:00`
    const common = { date, occurredAt, amountCents: 3200, merchant: '星巴克', merchantKey: '星巴克' }

    const txns = [
      makeTxn({ ...common, id: 'txn-d1', dedupKey: 'alipay|D-1', fingerprint: 'fp-d' }),
      makeTxn({ ...common, id: 'txn-d2', dedupKey: 'alipay|D-2', fingerprint: 'fp-d' }),
    ]

    const result = await matchTxns(txns, repo)

    expect(result.get('txn-d1')).toEqual({ kind: 'none' })
    expect(result.get('txn-d2')).toEqual({ kind: 'none' })
  })
})
