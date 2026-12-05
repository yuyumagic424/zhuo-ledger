/**
 * 2026-11-27 评审 P1 条目的回归断言。
 *
 * 每条对应 docs/review-2026-11-27.md 的一个 P1 编号；实现改动时都先确认
 * 这里会红（或曾经红过），再改到绿。
 */

import { describe, expect, it } from 'vitest'

import { parseClassifyResponse } from '../src/core/ai/parse'
import { parseVisionResponse, resolveVisionFlow } from '../src/core/ai/vision'
import { applyChanges } from '../src/core/change/apply'
import { detectChanges } from '../src/core/change/detect'
import { buildEntryPatch } from '../src/core/entry/edit'
import { GenericParser } from '../src/core/ingest/generic'
import { buildDedupKey, buildFingerprint } from '../src/core/normalize/fingerprint'
import { MemoryRepo } from '../src/core/store/memory-repo'

import type { Entry, Txn } from '../src/core/model/types'

function txn(overrides: Partial<Txn> = {}): Txn {
  return {
    id: 'batch:1',
    batchId: 'batch',
    sourceRef: { source: 'wechat', batchId: 'batch', rowNo: 1 },
    occurredAt: '2026-11-01T12:31:00+08:00',
    date: '2026-11-01',
    amountCents: 1800,
    direction: 'out',
    flowType: 'expense',
    merchant: '瑞幸咖啡',
    merchantKey: '瑞幸咖啡',
    tags: [],
    sourceStatus: '支付成功',
    externalId: 'wx1',
    fingerprint: 'f1',
    dedupKey: 'wechat|wx1',
    ...overrides,
  }
}

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: 'e_1',
    txnId: 'batch:1',
    batchId: 'batch',
    date: '2026-11-01',
    occurredAt: '2026-11-01T12:31:00+08:00',
    amountCents: 1800,
    direction: 'out',
    flowType: 'expense',
    merchant: '瑞幸咖啡',
    merchantKey: '瑞幸咖啡',
    tags: [],
    fromAccountId: 'acct_wechat_wallet',
    accountOrigin: 'rule',
    sourceRef: { source: 'wechat', batchId: 'batch', rowNo: 1 },
    externalId: 'wx1',
    fingerprint: 'f1',
    dedupKey: 'wechat|wx1',
    sourceStatus: '支付成功',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('P1-1 编辑账目后指纹与导入时一致', () => {
  it('只改备注，指纹不变', () => {
    const imported = buildFingerprint({
      source: 'wechat',
      accountId: 'external',
      occurredAt: '2026-11-01T12:31:00+08:00',
      amountCents: 1800,
      direction: 'out',
      merchantKey: '瑞幸咖啡',
    })

    const result = buildEntryPatch(
      entry({ fingerprint: imported }),
      {
        amount: '18.00',
        date: '2026-11-01',
        time: '12:31',
        merchant: '瑞幸咖啡',
        categoryId: '',
        subCategoryId: '',
        note: '同事请客',
        tags: [],
        reimbursement: 'none',
      },
    )

    expect(result.ok).toBe(true)
    expect(result.patch?.fingerprint).toBe(imported)
  })

  it('账户归档变了也不影响指纹', () => {
    const imported = buildFingerprint({
      source: 'wechat',
      accountId: 'external',
      occurredAt: '2026-11-01T12:31:00+08:00',
      amountCents: 1800,
      direction: 'out',
      merchantKey: '瑞幸咖啡',
    })

    const result = buildEntryPatch(
      entry({ fingerprint: imported, fromAccountId: 'acct_wechat_wallet' }),
      {
        amount: '18.00',
        date: '2026-11-01',
        time: '12:31',
        merchant: '瑞幸咖啡',
        categoryId: '',
        subCategoryId: '',
        note: '',
        tags: [],
        reimbursement: 'none',
      },
    )

    expect(result.patch?.fingerprint).toBe(imported)
  })
})

describe('P1-2 状态变成退款', () => {
  it('原付款状态变成全额退款，不虚构退款日期', async () => {
    const repo = new MemoryRepo()
    const original = entry({ sourceStatus: '支付成功' })
    await repo.appendEntries([original])

    const changes = detectChanges(
      [
        txn({
          sourceStatus: '已全额退款',
          flowType: 'expense',
          amountCents: 1800,
        }),
      ],
      new Map([['batch:1', original]]),
      'b2',
    )

    const result = await applyChanges(repo, changes)
    expect(result.applied).toBe(1)

    const entries = await repo.listEntries()
    expect(entries).toHaveLength(1)

    const kept = entries.find((item) => item.id === original.id)
    expect(kept?.flowType).toBe('expense')
    expect(kept?.amountCents).toBe(1800)
    expect(kept?.sourceStatus).toBe('已全额退款')
    expect(kept?.occurredAt).toBe(original.occurredAt)
  })

  it('重复应用状态更新也不增加退款', async () => {
    const repo = new MemoryRepo()
    const original = entry({ sourceStatus: '支付成功' })
    await repo.appendEntries([original])

    const changes = detectChanges(
      [txn({ sourceStatus: '已全额退款' })],
      new Map([['batch:1', original]]),
      'b2',
    )
    await repo.putChanges(changes)

    await applyChanges(repo, await repo.listChanges())
    // 模拟同一份账单又被导入一次，产生新的 change id
    const again = detectChanges(
      [txn({ sourceStatus: '已全额退款', sourceRef: { source: 'wechat', batchId: 'b3', rowNo: 1 } })],
      new Map([['batch:1', original]]),
      'b3',
    )
    await applyChanges(repo, again)

    const refunds = (await repo.listEntries()).filter((item) => item.flowType === 'refund')
    expect(refunds).toHaveLength(0)
  })
})

describe('P1-7 截图金额带「元」或负号', () => {
  function parse(amount: unknown) {
    const content = JSON.stringify({
      t: [{ a: amount, m: '瑞幸咖啡', t: '2026-11-01 12:31' }],
    })
    return parseVisionResponse(content, { today: '2026-11-01' })
  }

  it.each([
    ['18元', 1800],
    ['18.5元', 1850],
    ['-18.50', 1850],
    ['¥18.00', 1800],
    [18, 1800],
  ])('%s → %i 分', (raw, cents) => {
    const result = parse(raw)
    expect(result.drafts).toHaveLength(1)
    expect(result.drafts[0]?.amountCents).toBe(cents)
  })
})

describe('P1-8 英文收支词不因子串误判', () => {
  it.each(['spending', 'Dining', 'grocery'])('%s → expense', (text) => {
    expect(resolveVisionFlow(text)).toBe('expense')
  })

  it.each(['in', 'income', 'transfer in'])('%s 仍按英文简写识别', (text) => {
    expect(['income', 'transfer']).toContain(resolveVisionFlow(text))
  })
})

describe('P1-6 通用 CSV 没有收/支列', () => {
  it('按支出处理，不整批判 transfer 删掉', async () => {
    const csv = [
      '交易时间,交易对方,商品,金额(元)',
      '2026-11-01 12:31:00,瑞幸咖啡,拿铁,18.00',
      '2026-11-02 09:00:00,盒马鲜生,蔬菜,32.50',
    ].join('\n')

    const result = await new GenericParser().parse(
      { fileName: '账单.csv', bytes: new TextEncoder().encode(csv) },
      'b1',
    )

    expect(result.records).toHaveLength(2)
    expect(result.records.map((record) => record.fields['收/支'])).toEqual(['支出', '支出'])
    expect(result.warnings.some((text) => text.includes('按支出处理'))).toBe(true)
  })
})

describe('P1-11 占位单号不做强 ID', () => {
  it.each(['--', '—', '无', '0.00', '00', 'N/A', 'null', '-', '/'])(
    '%s → null',
    (value) => {
      expect(buildDedupKey('bank', value)).toBeNull()
    },
  )

  it('真实单号仍然保留', () => {
    expect(buildDedupKey('bank', '20261127001')).toBe('bank|20261127001')
  })
})

describe('P1-12 AI 返回字符串编号', () => {
  it('{"i":"1","c":"2"} 仍然认得出分类', () => {
    const content = JSON.stringify({ r: [{ i: '1', c: '2' }] })
    const parsed = parseClassifyResponse(
      content,
      [{ merchantKey: '瑞幸咖啡', merchant: '瑞幸咖啡', flowType: 'expense' }],
      [
        { id: 'food', categoryId: 'cat_food', label: '餐饮' },
        { id: 'coffee', categoryId: 'cat_food', subCategoryId: 'cat_food_coffee', label: '咖啡' },
      ],
    )

    expect(parsed).toHaveLength(1)
    expect(parsed[0]?.categoryId).toBe('cat_food')
    expect(parsed[0]?.subCategoryId).toBe('cat_food_coffee')
  })
})
