/**
 * 手动记一笔：校验 + 原始行构造。
 *
 * 这里不测 UI，只测「用户输入什么形态都能收敛成一条可导入的 RawRecord」。
 */

import { describe, expect, it } from 'vitest'

import { buildManualRecord, flowWordOf, validateManualEntry } from '../src/core/manual/record'
import { importManualEntry } from '../src/core/manual/commit'
import { importRecords } from '../src/core/pipeline'
import { MemoryRepo } from '../src/core/store/memory-repo'

import type { ManualEntryInput } from '../src/core/manual/record'

const NOW = '2026-03-10T09:00:00+08:00'

function entry(overrides: Partial<ManualEntryInput> = {}): ManualEntryInput {
  return {
    date: '2026-03-02',
    time: '12:31',
    merchant: '瑞幸咖啡',
    amount: '18',
    flow: 'expense',
    ...overrides,
  }
}

describe('validateManualEntry', () => {
  it('合法输入返回分与 ISO 时间', () => {
    const result = validateManualEntry(entry())
    expect(result.ok).toBe(true)
    expect(result.amountCents).toBe(1800)
    expect(result.occurredAt?.slice(0, 16)).toBe('2026-03-02T12:31')
  })

  it('一次返回全部错误', () => {
    const result = validateManualEntry(entry({ date: '2026/3/2', merchant: '', amount: 'abc' }))
    expect(result.ok).toBe(false)
    expect(result.errors.length).toBeGreaterThanOrEqual(3)
  })

  it('金额必须大于 0，方向交给选项', () => {
    expect(validateManualEntry(entry({ amount: '0' })).ok).toBe(false)
    expect(validateManualEntry(entry({ amount: '-12' })).ok).toBe(false)
  })

  it('不存在日期被拒绝', () => {
    expect(validateManualEntry(entry({ date: '2026-02-30' })).ok).toBe(false)
  })

  it('时间补零：9:5 → 09:05', () => {
    const result = validateManualEntry(entry({ time: '9:5' }))
    expect(result.ok).toBe(true)
    expect(result.occurredAt?.slice(11, 16)).toBe('09:05')
  })

  it('不填时间按 00:00', () => {
    const result = validateManualEntry(entry({ time: '' }))
    expect(result.occurredAt?.slice(11, 16)).toBe('00:00')
  })
})

describe('buildManualRecord', () => {
  it('字段名与通用来源对齐', () => {
    const record = buildManualRecord(entry({ description: '拿铁', note: '同事请客' }))
    expect(record?.fields['交易时间']).toContain('2026-03-02')
    expect(record?.fields['交易对方']).toBe('瑞幸咖啡')
    expect(record?.fields['金额(元)']).toBe('18.00')
    expect(record?.fields['收/支']).toBe('支出')
    expect(record?.fields['商品']).toBe('拿铁')
    expect(record?.fields['备注']).toBe('同事请客')
  })

  it('退款带「已退款」状态，否则归一化会判成收入', () => {
    const record = buildManualRecord(entry({ flow: 'refund' }))
    expect(record?.fields['收/支']).toBe('收入')
    expect(record?.fields['交易状态']).toBe('已退款')
  })

  it('转账记成不计收支', () => {
    expect(flowWordOf('transfer')).toBe('不计收支')
    expect(buildManualRecord(entry({ flow: 'transfer' }))?.fields['收/支']).toBe('不计收支')
  })

  it('校验不过返回 null', () => {
    expect(buildManualRecord(entry({ merchant: '' }))).toBeNull()
  })

  it('构造出的记录能直接进管线', async () => {
    const repo = new MemoryRepo()
    const record = buildManualRecord(entry())
    expect(record).not.toBeNull()

    const result = await importRecords(
      { source: 'manual', fileName: '手动记一笔', records: [record!] },
      repo,
      { parsers: [], now: () => NOW },
    )

    expect(result.txns).toHaveLength(1)
    expect(result.txns[0]?.amountCents).toBe(1800)
    expect(result.txns[0]?.flowType).toBe('expense')
  })

  it('退款进管线后是 refund，而不是 income', async () => {
    const repo = new MemoryRepo()
    const record = buildManualRecord(entry({ flow: 'refund' }))
    const result = await importRecords(
      { source: 'manual', fileName: '手动记一笔', records: [record!] },
      repo,
      { parsers: [], now: () => NOW },
    )
    expect(result.txns[0]?.flowType).toBe('refund')
  })
})

describe('importManualEntry 重复判定', () => {
  it('同一笔记两次只入账一条', async () => {
    const repo = new MemoryRepo()
    const first = await importManualEntry(entry(), repo, { now: () => NOW })
    expect(first.added).toBe(1)
    expect(first.duplicate).toBe(false)

    const second = await importManualEntry(entry(), repo, { now: () => NOW })
    expect(second.added).toBe(0)
    expect(second.duplicate).toBe(true)

    expect(await repo.listEntries()).toHaveLength(1)
    // 命中重复时连批次都不该建：否则审核页会冒出一条来历不明的待审
    expect(await repo.listBatches()).toHaveLength(1)
  })

  it('改金额就是另一笔', async () => {
    const repo = new MemoryRepo()
    await importManualEntry(entry(), repo, { now: () => NOW })
    const second = await importManualEntry(entry({ amount: '19' }), repo, { now: () => NOW })
    expect(second.added).toBe(1)
    expect(await repo.listEntries()).toHaveLength(2)
  })

  it('改商户就是另一笔', async () => {
    const repo = new MemoryRepo()
    await importManualEntry(entry(), repo, { now: () => NOW })
    const second = await importManualEntry(entry({ merchant: 'Manner' }), repo, { now: () => NOW })
    expect(second.added).toBe(1)
    expect(await repo.listEntries()).toHaveLength(2)
  })
})
