/**
 * 支付宝 2026 版导出格式。
 *
 * 真实样本（`支付宝交易明细(20260827-20261127).csv`）暴露了两个问题：
 *
 * 1. **混合换行**：前 23 行说明文字是 CRLF，表头和数据段是单独 LF。
 *    papaparse 只按前 1024 字节猜一次行尾，猜成 CRLF 后，后面所有 LF 都被
 *    当成字段内换行，整份账单被吞成「一行」，解析出 0 笔。
 * 2. **表头改名**：交易号 → 交易订单号、商品名称 → 商品说明，并新增
 *    交易分类 / 对方账号。老解析器要求表头同时含「交易号」「金额」，
 *    新版一条都不满足，sniff 直接 0 分，导入报「认不出来源」。
 */

import { describe, expect, it } from 'vitest'

import { AlipayParser } from '../src/core/ingest/alipay'
import { BankParser } from '../src/core/ingest/bank'
import { GenericParser } from '../src/core/ingest/generic'
import { readRowSet } from '../src/core/ingest/rows'
import { rawToTxn } from '../src/core/pipeline/to-txn'

const HEADER =
  '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注,'

const ROWS = [
  '2026-11-27 13:45:00,投资理财,网商银行,/,支付宝转入到余利宝,不计收支,315.42,账户余额,交易成功,20261127102553010588640017824295\t,20261127750198241588\t,,',
  '2026-11-26 17:54:25,餐饮美食,神垕砂锅居总店,/,13015581888012611261749324848-总部,支出,50.99,花呗&红包,交易成功,2026112622001488641413559371\t,93126600004836000083620261126672759585\t,,',
  '2026-11-27 11:24:41,收入,四川链动万商科技有限公司,/,【链动小铺】提现单号:C261127P3DHV8,收入,307.30,账户余额,收款成功,20261127102553010421420080129108\t,20261127680123006800\t,,',
]

const PREAMBLE = [
  '------------------------------------------------------------------------------------',
  '导出信息：',
  '姓名：测试',
  '支付宝账户：152****6575',
  '导出时间：[2026-11-27 15:22:10]',
  '共3笔记录',
  '',
  '特别提示：',
  '1.本回单内容可表明支付宝受理了相应支付交易申请，以实际交易情况为准；',
  '',
]

/** 前 10 行 CRLF、表头与数据行 LF —— 和真实导出一致 */
function mixedNewlineFile(): Uint8Array {
  const head = PREAMBLE.map((line) => `${line}\r\n`).join('')
  const body = [HEADER, ...ROWS].map((line) => `${line}\n`).join('')
  return new TextEncoder().encode(head + body)
}

function plainFile(): Uint8Array {
  return new TextEncoder().encode([...PREAMBLE, HEADER, ...ROWS].join('\n'))
}

describe('readRowSet 混合换行', () => {
  it('前段 CRLF、后段 LF 的文件按真实行数切开', () => {
    const { rows } = readRowSet({ fileName: '支付宝交易明细.csv', bytes: mixedNewlineFile() })
    // 10 行说明 + 1 行表头 + 3 行数据
    expect(rows).toHaveLength(PREAMBLE.length + 1 + ROWS.length)
    expect(rows[PREAMBLE.length]).toEqual(HEADER.split(','))
  })

  it('纯 LF 文件的切行结果不受影响', () => {
    const { rows } = readRowSet({ fileName: '支付宝交易明细.csv', bytes: plainFile() })
    expect(rows).toHaveLength(PREAMBLE.length + 1 + ROWS.length)
  })
})

describe('AlipayParser 识别 2026 版表头', () => {
  const parser = new AlipayParser()

  it('新版表头的嗅探分数不低于 0.9', () => {
    expect(
      parser.sniff({ fileName: '支付宝交易明细.csv', bytes: plainFile() }),
    ).toBeGreaterThanOrEqual(0.9)
  })

  it('混合换行文件同样能嗅探出来', () => {
    expect(
      parser.sniff({ fileName: '支付宝交易明细.csv', bytes: mixedNewlineFile() }),
    ).toBeGreaterThanOrEqual(0.9)
  })

  it('解析出全部数据行，且不被「不计收支」这类值挡住', async () => {
    const result = await parser.parse(
      { fileName: '支付宝交易明细.csv', bytes: mixedNewlineFile() },
      'batch-1',
    )
    expect(result.records).toHaveLength(ROWS.length)
    expect(result.failedRows).toEqual([])
    expect(result.records.map((record) => record.rowNo)).toEqual([12, 13, 14])
  })

  it('交易订单号落成 externalId 候选字段', async () => {
    const result = await parser.parse(
      { fileName: '支付宝交易明细.csv', bytes: plainFile() },
      'batch-1',
    )
    expect(result.records[0]?.fields['交易订单号']).toBe(
      '20261127102553010588640017824295\t',
    )
  })

  it('仍然认旧版表头（交易号 / 商品名称）', async () => {
    const legacy = [
      '交易号,商家订单号,交易创建时间,付款时间,最近修改时间,交易来源地,类型,交易对方,商品名称,金额（元）,收/支,交易状态,服务费（元）,成功退款（元）,备注,资金状态',
      '2026112622001488641413559371,93126600004836000083620261126672759585,2026-11-26 17:54:25,2026-11-26 17:54:25,2026-11-26 17:54:25,其他（包括阿里巴巴和外部商家）,即时到账交易,神垕砂锅居总店,砂锅,50.99,支出,交易成功,0.00,0.00,,已支出',
    ].join('\n')
    const bytes = new TextEncoder().encode(legacy)
    expect(parser.sniff({ fileName: 'alipay_record.csv', bytes })).toBeGreaterThanOrEqual(0.9)
    const result = await parser.parse({ fileName: 'alipay_record.csv', bytes }, 'batch-2')
    expect(result.records).toHaveLength(1)
  })
})

describe('新版支付宝账单不会被别的解析器抢单', () => {
  const input = { fileName: '支付宝交易明细.csv', bytes: mixedNewlineFile() }

  it('银行流水解析器给 0 分', () => {
    expect(new BankParser().sniff(input)).toBe(0)
  })

  it('通用 App 解析器给 0 分', () => {
    expect(new GenericParser().sniff(input)).toBe(0)
  })
})

describe('新版支付宝账单归一化', () => {
  it('时间、金额、流向、商品说明都能对上', async () => {
    const result = await new AlipayParser().parse(
      { fileName: '支付宝交易明细.csv', bytes: plainFile() },
      'batch-1',
    )
    const records = result.records

    const transfer = rawToTxn(records[0]!, 'alipay', { batchId: 'batch-1' })
    expect(transfer?.occurredAt).toBe('2026-11-27T13:45:00+08:00')
    expect(transfer?.date).toBe('2026-11-27')
    expect(transfer?.amountCents).toBe(31_542)
    expect(transfer?.flowType).toBe('transfer')
    expect(transfer?.description).toBe('支付宝转入到余利宝')
    expect(transfer?.externalId).toBe('20261127102553010588640017824295')
    expect(transfer?.payMethod).toBe('账户余额')
    // 「交易分类」借 tradeType 通道带下去，给分类器兜底用
    expect(transfer?.tradeType).toBe('投资理财')

    const expense = rawToTxn(records[1]!, 'alipay', { batchId: 'batch-1' })
    expect(expense?.amountCents).toBe(5_099)
    expect(expense?.flowType).toBe('expense')
    expect(expense?.direction).toBe('out')
    expect(expense?.merchant).toBe('神垕砂锅居总店')

    const income = rawToTxn(records[2]!, 'alipay', { batchId: 'batch-1' })
    expect(income?.amountCents).toBe(30_730)
    expect(income?.flowType).toBe('income')
    expect(income?.direction).toBe('in')
  })

  it('新版表头的「交易关闭」「还款失败」状态原样带进 sourceStatus', async () => {
    const csv = [
      HEADER,
      '2026-11-10 14:17:51,日用百货,百亿**选,/,姨妈巾,支出,31.19,花呗,交易关闭,2026111023001488641433600559\t,,,',
      '2026-10-25 08:36:40,信用借还,花呗,/,花呗自动还款,不计收支,523.00,,还款失败,2026102529020999640110717474\t,,,',
    ].join('\n')
    const parsed = await new AlipayParser().parse(
      { fileName: '支付宝交易明细.csv', bytes: new TextEncoder().encode(csv) },
      'batch-3',
    )
    expect(parsed.records).toHaveLength(2)
    const closed = rawToTxn(parsed.records[0]!, 'alipay', { batchId: 'batch-3' })
    const failed = rawToTxn(parsed.records[1]!, 'alipay', { batchId: 'batch-3' })
    expect(closed?.sourceStatus).toBe('交易关闭')
    expect(closed?.flowType).toBe('expense')
    expect(failed?.sourceStatus).toBe('还款失败')
    expect(failed?.flowType).toBe('transfer')
  })
})