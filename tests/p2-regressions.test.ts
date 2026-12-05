/**
 * 2026-11-27 评审 P2 条目的回归断言。
 *
 * 只固化「以前会错、现在对了」的行为；每条对应 docs/review-2026-11-27.md 的编号。
 */

import { describe, expect, it } from 'vitest'

import { resolveAccount } from '../src/core/account/resolve'
import { normalizeAttachmentDir } from '../src/core/attachments/paths'
import { csvCell } from '../src/core/export/format'
import { fromJson, toJson } from '../src/core/export/json'
import { excelSerialToText } from '../src/core/ingest/rows'
import { importRecords } from '../src/core/pipeline'
import { pairRefunds } from '../src/core/refund/pair'
import { MemoryRepo } from '../src/core/store/memory-repo'

import type { Entry, RawRecord, SourceId } from '../src/core/model/types'

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: 'e_1',
    batchId: 'batch_1',
    date: '2026-03-01',
    occurredAt: '2026-03-01T12:00:00+08:00',
    amountCents: 1800,
    direction: 'out',
    flowType: 'expense',
    merchant: '瑞幸咖啡',
    merchantKey: '瑞幸咖啡',
    tags: [],
    fromAccountId: 'external',
    accountOrigin: 'fallback',
    sourceRef: { source: 'wechat', batchId: 'batch_1', rowNo: 1 },
    externalId: 'wx1',
    fingerprint: 'fp1',
    dedupKey: 'wechat|wx1',
    createdAt: '2026-03-01T00:00:00.000Z',
    updatedAt: '2026-03-01T00:00:00.000Z',
    ...overrides,
  }
}

function raw(rowNo: number, date: string, amount: string, externalId: string): RawRecord {
  return {
    batchId: '',
    rowNo,
    fields: {
      交易时间: date,
      交易类型: '商户消费',
      交易对方: '瑞幸咖啡',
      商品: '拿铁',
      '收/支': '支出',
      '金额(元)': amount,
      支付方式: '零钱',
      当前状态: '支付成功',
      交易单号: externalId,
      商户单号: '',
      备注: '',
    },
    rawText: '',
  }
}

async function importRaw(
  repo: MemoryRepo,
  records: RawRecord[],
  source: SourceId = 'wechat',
) {
  return importRecords(
    { source, fileName: '微信支付账单.csv', records },
    repo,
    { parsers: [], now: () => '2026-03-31T00:00:00.000Z' },
  )
}

describe('P2-13/14 JSON 往返不再丢字段', () => {
  it('bank 来源能导入', () => {
    const exported = toJson(
      [entry({ sourceRef: { source: 'bank', batchId: 'b', rowNo: 1 } })],
      { schemaVersion: 1, exportedAt: 'now', appVersion: '0.0.1' },
    )
    const back = fromJson(exported)
    expect(back.entries[0]?.sourceRef.source).toBe('bank')
  })

  it('attachments / reimbursement / sourceStatus / tradeType 都能还原', () => {
    const full = entry({
      attachments: ['bz-bill-attachments/2026-03/bz-abc.png'],
      reimbursement: 'pending',
      sourceStatus: '已全额退款',
      tradeType: '商户消费',
    })
    const back = fromJson(
      toJson([full], { schemaVersion: 1, exportedAt: 'now', appVersion: '0.0.1' }),
    )
    expect(back.entries[0]).toEqual(full)
  })
})

describe('P2-28 CSV 公式注入', () => {
  it('= 开头的商户名被加文本前缀', () => {
    expect(csvCell('=cmd|\' /C calc\'!A0')).toBe("'=cmd|' /C calc'!A0")
  })

  it('金额列不加前缀，仍能被表格软件求和', () => {
    expect(csvCell('-128.00')).toBe('-128.00')
    expect(csvCell('+100.00')).toBe('+100.00')
  })
})

describe('P2-21 附件目录不接受 ..', () => {
  it('.. 段被丢掉，不会写出 vault 外', () => {
    expect(normalizeAttachmentDir('a/../../etc')).toBe('a/etc')
    expect(normalizeAttachmentDir('../..')).toBe('bz-bill-attachments')
  })
})

describe('P2-24 账户 ID 稳定', () => {
  it('全角与半角括号是同一张卡', () => {
    const wide = resolveAccount('招商银行（1234）', 'alipay')
    const narrow = resolveAccount('招商银行(1234)', 'alipay')
    expect(wide.id).toBe(narrow.id)
  })

  it('不同尾号的信用卡不合并', () => {
    const a = resolveAccount('招商银行信用卡(1234)', 'alipay')
    const b = resolveAccount('招商银行信用卡(5678)', 'alipay')
    expect(a.id).not.toBe(b.id)
  })
})

describe('P2-25 微信红包（单发）', () => {
  it('判成转账，不参与收支统计', async () => {
    const repo = new MemoryRepo()
    const record = raw(1, '2026-03-02 12:00:00', '88.00', 'wx-red')
    record.fields['交易类型'] = '微信红包（单发）'
    const result = await importRaw(repo, [record])
    expect(result.txns[0]?.flowType).toBe('transfer')
  })
})

describe('P2-20 退款不超额冲销', () => {
  it('两笔退款之和超过原支出时只配一笔', () => {
    const pairs = pairRefunds([
      entry({ id: 'e1', amountCents: 10000 }),
      entry({
        id: 'r1',
        flowType: 'refund',
        direction: 'in',
        amountCents: 6000,
        date: '2026-03-05',
        occurredAt: '2026-03-05T12:00:00+08:00',
      }),
      entry({
        id: 'r2',
        flowType: 'refund',
        direction: 'in',
        amountCents: 6000,
        date: '2026-03-06',
        occurredAt: '2026-03-06T12:00:00+08:00',
      }),
    ])
    expect(pairs).toHaveLength(1)
  })
})

describe('P2-26 1904 日期系统', () => {
  it('同一日期在两种系统下差 1462 天', () => {
    // 2026-03-01：1900 系统 46082，1904 系统 44620
    expect(excelSerialToText('44620', true)).toBe(excelSerialToText('46082', false))
  })
})

describe('P2-15 冲突产生 red 档', () => {
  it('同单号但金额变了：决策标 conflict，变更记一条', async () => {
    const repo = new MemoryRepo()
    const original = entry({ amountCents: 1800, dedupKey: 'wechat|wx1' })
    await repo.appendEntries([original])

    const result = await importRaw(repo, [raw(1, '2026-03-01 12:00:00', '25.00', 'wx1')])

    const decision = result.decisions[0]
    expect(decision?.conflict).toBe(true)
    expect(result.changes?.some((change) => change.kind === 'amount_changed')).toBe(true)
  })
})

describe('P2-16 消失的账目', () => {
  it('本次区间覆盖、来源相同、却不在本批次的已入库账目会产 disappeared', async () => {
    const repo = new MemoryRepo()
    await repo.appendEntries([
      entry({ id: 'e_gone', date: '2026-03-01', dedupKey: 'wechat|wx-gone', fingerprint: 'fp-gone' }),
    ])

    const result = await importRaw(repo, [
      raw(1, '2026-03-01 09:00:00', '10.00', 'wx-a'),
      raw(2, '2026-03-20 18:00:00', '20.00', 'wx-b'),
    ])

    const gone = (result.changes ?? []).filter((change) => change.kind === 'disappeared')
    expect(gone).toHaveLength(1)
    expect(gone[0]?.entryId).toBe('e_gone')
  })

  it('只导了半个月时不会把上半月判成消失', async () => {
    const repo = new MemoryRepo()
    await repo.appendEntries([
      entry({ id: 'e_early', date: '2026-03-01', dedupKey: 'wechat|wx-early', fingerprint: 'fp-early' }),
    ])

    // 本次只覆盖 3-20 之后
    const result = await importRaw(repo, [raw(1, '2026-03-20 18:00:00', '20.00', 'wx-late')])

    expect((result.changes ?? []).filter((c) => c.kind === 'disappeared')).toHaveLength(0)
  })
})

describe('P2-23 批量改分类', () => {
  it('updateEntries 一次改多条', async () => {
    const repo = new MemoryRepo()
    await repo.appendEntries([
      entry({ id: 'a' }),
      entry({ id: 'b', dedupKey: 'wechat|wx2', fingerprint: 'fp2' }),
    ])

    await repo.updateEntries([
      { id: 'a', patch: { categoryId: 'cat_food' } },
      { id: 'b', patch: { categoryId: 'cat_food' } },
    ])

    const entries = await repo.listEntries()
    expect(entries.every((item) => item.categoryId === 'cat_food')).toBe(true)
  })
})
