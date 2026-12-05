/**
 * 多来源导入：通用 App 账单 + 银行流水 + 无文件字节入口。
 *
 * 重点不是「能解析」，而是三条边界：
 * 1. 通用解析器不能抢支付宝/微信的单（置信度必须更低）
 * 2. 银行流水收入/支出分列要折叠成一个金额 + 方向
 * 3. `importRecords` 复用同一条管线，手动/截图入口不需要重写去重
 */

import { strToU8 } from 'fflate'
import { describe, expect, it } from 'vitest'

import { createDefaultParsers } from '../src/core/ingest/index'
import { BankParser } from '../src/core/ingest/bank'
import { GenericParser, detectAppSource, normalizeFlowWord } from '../src/core/ingest/generic'
import { sniffSource } from '../src/core/ingest/sniff'
import { importBytes, importRecords } from '../src/core/pipeline'
import { commitDecisions } from '../src/core/pipeline/commit'
import { MemoryRepo } from '../src/core/store/memory-repo'

import type { ParseInput, RawRecord } from '../src/core/model/types'

const NOW = '2026-03-10T09:00:00+08:00'

function inputOf(fileName: string, text: string): ParseInput {
  return { fileName, bytes: strToU8(text) }
}

// ============================================================
// 通用 App 账单
// ============================================================

const MEITUAN_CSV = [
  '美团订单明细',
  '导出时间：2026-03-10',
  '',
  '订单时间,订单号,商家名称,商品名称,实付金额,收支,交易状态,备注',
  '2026-03-02 12:31:05,MT20260302001,老乡鸡,香辣鸡腿饭,28.50,支出,已完成,',
  '2026-03-03 19:02:11,MT20260303002,美团打车,快车-3公里,18.00,支出,已完成,',
  '2026-03-05 08:15:00,MT20260305003,美团退款,退款,28.50,收入,已退款,',
].join('\r\n')

describe('通用 App 账单解析', () => {
  it('认出表头、跳过说明行，来源识别成美团', async () => {
    const parser = new GenericParser()
    const parsed = await parser.parse(inputOf('美团订单.csv', MEITUAN_CSV), 'b1')

    expect(parsed.source).toBe('meituan')
    expect(parsed.records).toHaveLength(3)
    expect(parsed.records[0]?.fields['交易对方']).toBe('老乡鸡')
    expect(parsed.records[0]?.fields['金额(元)']).toBe('28.50')
    expect(parsed.records[0]?.fields['收/支']).toBe('支出')
    expect(parsed.failedRows).toEqual([])
  })

  it('置信度低于支付宝/微信，不抢单', () => {
    const parsers = createDefaultParsers()
    const result = sniffSource(inputOf('美团订单.csv', MEITUAN_CSV), parsers)
    expect(new GenericParser().sniff(inputOf('美团订单.csv', MEITUAN_CSV))).toBeLessThan(0.7)
    expect(result.parser?.id).toBe('generic')
  })

  it('负号金额转成支出，不带负号进归一化', async () => {
    const csv = ['时间,商户,金额', '2026-03-02 10:00:00,便利店,-12.50'].join('\r\n')
    const parsed = await new GenericParser().parse(inputOf('random.csv', csv), 'b1')

    expect(parsed.records).toHaveLength(1)
    expect(parsed.records[0]?.fields['金额(元)']).toBe('12.50')
    expect(parsed.records[0]?.fields['收/支']).toBe('支出')
  })

  it('金额与时间都缺的行记坏行，不整批失败', async () => {
    const csv = [
      '时间,商户,金额',
      '2026-03-02 10:00:00,便利店,12.50',
      '合计,,12.50',
    ].join('\r\n')
    const parsed = await new GenericParser().parse(inputOf('x.csv', csv), 'b1')

    // 坏行也留一条空 fields 的原始记录，供审核页回放；好行仍只有一笔。
    expect(parsed.records.filter((record) => Object.keys(record.fields).length > 0)).toHaveLength(1)
    expect(parsed.records.find((record) => record.rowNo === 3)?.rawText).toBe('合计,,12.50')
    expect(parsed.failedRows).toEqual([3])
  })

  it('没有平台标记时落 generic', () => {
    expect(detectAppSource('random.csv', [['时间', '金额']])).toBe('generic')
    expect(detectAppSource('抖音订单.csv', [])).toBe('douyin')
  })

  /* 上架前全流程真机：一份无平台标记的通用 CSV，数据行里出现「美团外卖」
     这个商户名，整批被判成美团来源——dedupKey 跟着变，同一笔下次再导就成了两笔。
     平台标记只能看表头之前的说明行，不能扫数据行。 */
  it('数据行里的商户名不改变来源', async () => {
    const csv = [
      '交易时间,交易对方,金额(元),收/支',
      '2026-03-02 10:00:00,美团外卖,28.50,支出',
      '2026-03-03 10:00:00,京东,18.00,支出',
    ].join('\n')
    const parsed = await new GenericParser().parse(inputOf('x.csv', csv), 'b1')
    expect(parsed.source).toBe('generic')
  })

  it('收支词归一：借/贷、收/支、+/-', () => {
    expect(normalizeFlowWord('借')).toBe('支出')
    expect(normalizeFlowWord('贷方')).toBe('收入')
    expect(normalizeFlowWord('支出')).toBe('支出')
    expect(normalizeFlowWord('')).toBe('')
  })
})

// ============================================================
// 银行流水
// ============================================================

const BANK_CSV = [
  '账户明细查询',
  '账号：6222 **** 1234',
  '',
  '交易日期,交易时间,对方户名,交易摘要,收入,支出,余额,交易流水号',
  '2026-03-02,12:31:05,星巴克,消费,,32.00,10000.00,B001',
  '2026-03-05,09:00:00,某某公司,工资,8000.00,,18000.00,B002',
  '2026-03-06,18:00:00,,账户管理费,,3.00,17997.00,B003',
].join('\r\n')

describe('银行流水解析', () => {
  it('收入/支出分列折叠成金额 + 方向，日期与时刻合并', async () => {
    const parser = new BankParser()
    const parsed = await parser.parse(inputOf('招商银行流水.csv', BANK_CSV), 'b1')

    expect(parsed.records).toHaveLength(3)
    const first = parsed.records[0]!
    expect(first.fields['交易时间']).toBe('2026-03-02 12:31:05')
    expect(first.fields['金额(元)']).toBe('32.00')
    expect(first.fields['收/支']).toBe('支出')
    expect(first.fields['交易对方']).toBe('星巴克')
    expect(first.fields['交易号']).toBe('B001')

    expect(parsed.records[1]?.fields['收/支']).toBe('收入')
    expect(parsed.records[1]?.fields['金额(元)']).toBe('8000.00')

    // 摘要兜底成对方：账户管理费没有对方户名
    expect(parsed.records[2]?.fields['交易对方']).toBe('账户管理费')
  })

  it('不会把带「收/支」列的电商账单抢成银行流水', () => {
    const csv = [
      '交易时间,商户,金额(元),收/支',
      '2026-03-02 12:00:00,便利店,12.00,支出',
    ].join('\r\n')
    const parsers = createDefaultParsers()
    expect(new BankParser().sniff(inputOf('app.csv', csv))).toBe(0)
    expect(sniffSource(inputOf('app.csv', csv), parsers).parser?.id).toBe('generic')
  })

  it('sniff 高于通用解析器，排在它前面', () => {
    const parsers = createDefaultParsers()
    const result = sniffSource(inputOf('招商银行流水.csv', BANK_CSV), parsers)
    expect(result.parser?.id).toBe('bank')
    expect(new BankParser().sniff(inputOf('招商银行流水.csv', BANK_CSV))).toBeGreaterThanOrEqual(0.75)
  })

  it('整条走 importBytes 后能归一化成 Txn', async () => {
    const repo = new MemoryRepo()
    const result = await importBytes(inputOf('招商银行流水.csv', BANK_CSV), repo, {
      parsers: createDefaultParsers(),
      now: () => NOW,
    })

    expect(result.batch.source).toBe('bank')
    expect(result.txns).toHaveLength(3)
    expect(result.txns[0]?.flowType).toBe('expense')
    expect(result.txns[0]?.amountCents).toBe(3200)
    expect(result.txns[0]?.date).toBe('2026-03-02')
    expect(result.txns[1]?.flowType).toBe('income')
  })
})

// ============================================================
// importRecords：无文件字节入口
// ============================================================

function record(fields: Record<string, string>, rowNo: number): RawRecord {
  return { batchId: '', rowNo, fields, rawText: JSON.stringify(fields) }
}

describe('importRecords', () => {
  it('给定原始行就能走完整条管线', async () => {
    const repo = new MemoryRepo()
    const result = await importRecords(
      {
        source: 'manual',
        fileName: '手动记一笔',
        records: [
          record(
            {
              交易时间: '2026-03-02T12:31:05+08:00',
              交易对方: '瑞幸咖啡',
              '金额(元)': '18.00',
              '收/支': '支出',
            },
            1,
          ),
        ],
      },
      repo,
      { parsers: [], now: () => NOW },
    )

    expect(result.txns).toHaveLength(1)
    expect(result.txns[0]?.amountCents).toBe(1800)
    expect(result.txns[0]?.sourceRef.source).toBe('manual')
    expect(result.decisions).toHaveLength(1)
    expect(result.batch.source).toBe('manual')
  })

  it('按记录决定来源时，落盘的每笔交易带着自己的来源', async () => {
    const repo = new MemoryRepo()
    const bankRow = record(
      {
        交易时间: '2026-11-02T12:31:05+08:00',
        交易对方: '星巴克',
        '金额(元)': '32.00',
        '收/支': '支出',
      },
      1,
    )
    const mtRow = record(
      {
        交易时间: '2026-11-03T19:02:11+08:00',
        交易对方: '老乡鸡',
        '金额(元)': '28.50',
        '收/支': '支出',
      },
      10_001,
    )

    const result = await importRecords(
      {
        // 模拟多文件合并：同一个批次里两种来源
        source: (raw) => (raw.rowNo < 10_000 ? 'bank' : 'meituan'),
        fileName: '2 个文件',
        records: [bankRow, mtRow],
      },
      repo,
      { parsers: [], now: () => NOW },
    )

    // 盖戳会重建 RawRecord 对象，映射如果按对象查就会整体退化成 generic
    expect(result.txns.map((txn) => txn.sourceRef.source)).toEqual(['bank', 'meituan'])
    expect(result.batch.source).toBe('bank')
  })

  it('同一批数据重复导入，已入库的那笔判重复', async () => {
    const repo = new MemoryRepo()
    const make = () =>
      record(
        {
          交易时间: '2026-03-02T12:31:05+08:00',
          交易对方: '瑞幸咖啡',
          '金额(元)': '18.00',
          '收/支': '支出',
          交易号: 'manual-001',
        },
        1,
      )

    const first = await importRecords(
      { source: 'manual', fileName: '手动', records: [make()] },
      repo,
      { parsers: [], now: () => NOW },
    )
    const decisions = first.decisions.map((decision) => ({
      ...decision,
      action: 'accept' as const,
      state: 'confirmed' as const,
    }))
    await commitDecisions(first.txns, decisions, repo)

    const second = await importRecords(
      { source: 'manual', fileName: '手动', records: [make()] },
      repo,
      { parsers: [], now: () => NOW },
    )
    expect(second.decisions[0]?.action).toBe('drop')
    expect(second.decisions[0]?.dropReason).toBe('duplicate')
  })
})

/* 自审自修：坏行的空字段原始记录只用于回放，不能再被归一化一次，
   否则用户会同时看到解析器的具体提示和「第 N 行无法归一化」的笼统告警。 */
describe('坏行原始记录不重复告警', () => {
  it('解析器已记 failedRows 的行不再进 unnormalized', async () => {
    const csv = [
      '交易时间,交易对方,金额(元),收/支',
      '2026-03-02 10:00:00,便利店,12.50,支出',
      '合计,,12.50,支出',
    ].join('\n')
    const repo = new MemoryRepo()
    const result = await importBytes(inputOf('x.csv', csv), repo, {
      parsers: [new GenericParser()],
      now: () => NOW,
    })

    expect(result.failedRows).toEqual([3])
    expect(result.warnings.some((warning) => warning.includes('无法归一化'))).toBe(false)
    const raw = await repo.getRawRecords(result.batch.id)
    expect(raw.find((record) => record.rowNo === 3)?.rawText).toBe('合计,,12.50,支出')
  })
})
