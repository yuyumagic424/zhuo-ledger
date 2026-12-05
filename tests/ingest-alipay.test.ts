import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { zipSync, strToU8 } from 'fflate'
import { AlipayParser } from '../src/core/ingest/alipay'
import type { ParseInput } from '../src/core/model/types'

const BATCH_ID = 'batch-alipay-001'

const FIXTURE_PATH = fileURLToPath(new URL('./fixtures/alipay-sample.csv', import.meta.url))

/** GBK fixture 的原文（UTF-8 版本），用于构造 zip 场景，并与 fixture 交叉校验 */
const SAMPLE_CSV = [
  '支付宝交易记录明细查询',
  '账号:[test@example.com]',
  '',
  '交易号,商家订单号,交易创建时间,付款时间,交易来源地,类型,交易对方,商品名称,金额（元）,收/支,交易状态,服务费（元）,成功退款（元）,备注,资金状态',
  '2026030212310001,JD001,2026-03-02 12:31:05,2026-03-02 12:31:10,支付宝,即时到账交易,京东商城,鼠标,128.00,支出,交易成功,0.00,0.00,,已支出',
  '2026030312330002,MT002,2026-03-03 18:00:00,2026-03-03 18:00:05,支付宝,即时到账交易,美团外卖,午餐,35.50,支出,交易成功,0.00,0.00,,已支出',
  '2026030412350003,RF003,2026-03-04 09:10:00,2026-03-04 09:10:02,支付宝,即时到账交易,张三,退款收入,20.00,收入,交易成功,0.00,0.00,,已收入',
  '2026030512360004,JD004,2026-03-05 12:00:00,2026-03-05 12:00:03,支付宝,即时到账交易,淘宝,耳机',
].join('\r\n') + '\r\n'

function fixtureInput(): ParseInput {
  return {
    fileName: 'alipay_record_20260101_20260331.csv',
    bytes: new Uint8Array(readFileSync(FIXTURE_PATH)),
  }
}

function csvInput(csv: string, fileName = 'alipay_record.csv'): ParseInput {
  return { fileName, bytes: strToU8(csv) }
}

describe('fixture 自检', () => {
  it('GBK 编码的 fixture 与测试用原文一致', () => {
    const decoded = new TextDecoder('gbk').decode(fixtureInput().bytes)
    expect(decoded.replace(/\r\n/g, '\n')).toBe(SAMPLE_CSV.replace(/\r\n/g, '\n'))
    // 说明第一段中文确实是 GBK 而非 UTF-8
    expect(fixtureInput().bytes.slice(0, 2)).toEqual(new Uint8Array([0xd6, 0xa7]))
  })
})

describe('AlipayParser.sniff', () => {
  it('GBK csv 含完整支付宝表头 → 0.95', () => {
    expect(new AlipayParser().sniff(fixtureInput())).toBe(0.95)
  })

  it('zip 输入先解压再嗅探 → 0.95', () => {
    const bytes = zipSync({ 'alipay_record.csv': strToU8(SAMPLE_CSV) })
    expect(new AlipayParser().sniff({ fileName: 'alipay.zip', bytes })).toBe(0.95)
  })

  it('只含「交易号」+「金额」→ 0.8', () => {
    const input = csvInput('交易号,金额\n1,1.00\n')
    expect(new AlipayParser().sniff(input)).toBe(0.8)
  })

  it('无关内容 → 0', () => {
    expect(new AlipayParser().sniff(csvInput('hello,world\n1,2\n'))).toBe(0)
  })
})

describe('AlipayParser.parse - GBK csv', () => {
  it('解析出 3 条记录，source / batchId 正确', async () => {
    const res = await new AlipayParser().parse(fixtureInput(), BATCH_ID)
    expect(res.source).toBe('alipay')
    expect(res.records).toHaveLength(3)
    expect(res.records.every((r) => r.batchId === BATCH_ID)).toBe(true)
    expect(res.confidence).toBe(0.95)
  })

  it('GBK 中文正确解码', async () => {
    const res = await new AlipayParser().parse(fixtureInput(), BATCH_ID)
    const [first, second, third] = res.records
    expect(first!.fields['交易对方']).toBe('京东商城')
    expect(first!.fields['商品名称']).toBe('鼠标')
    expect(first!.fields['收/支']).toBe('支出')
    expect(second!.fields['交易对方']).toBe('美团外卖')
    expect(third!.fields['收/支']).toBe('收入')
  })

  it('跳过说明行，行号是文件物理行号（5/6/7）', async () => {
    const res = await new AlipayParser().parse(fixtureInput(), BATCH_ID)
    expect(res.records.map((r) => r.rowNo)).toEqual([5, 6, 7])
  })

  it('缺列的坏行进 failedRows，好行照常返回', async () => {
    const res = await new AlipayParser().parse(fixtureInput(), BATCH_ID)
    expect(res.failedRows).toEqual([8])
    expect(res.records.some((r) => r.fields['交易号'] === '2026030512360004')).toBe(false)
  })

  it('字段完整保留，金额拿到原值', async () => {
    const res = await new AlipayParser().parse(fixtureInput(), BATCH_ID)
    const fields = res.records[0]!.fields
    expect(Object.keys(fields)).toHaveLength(15)
    expect(fields['金额（元）']).toBe('128.00')
    expect(fields['成功退款（元）']).toBe('0.00')
    expect(fields['交易创建时间']).toBe('2026-03-02 12:31:05')
    expect(fields['交易号']).toBe('2026030212310001')
    expect(res.records[1]!.fields['金额（元）']).toBe('35.50')
  })

  it('rawText 是原始整行文本', async () => {
    const res = await new AlipayParser().parse(fixtureInput(), BATCH_ID)
    expect(res.records[0]!.rawText).toBe(
      '2026030212310001,JD001,2026-03-02 12:31:05,2026-03-02 12:31:10,支付宝,即时到账交易,京东商城,鼠标,128.00,支出,交易成功,0.00,0.00,,已支出',
    )
    expect(res.records[0]!.rawText).not.toMatch(/[\r\n]/)
  })
})

describe('AlipayParser.parse - zip', () => {
  it('zip 内 UTF-8 csv 解析结果与 GBK csv 等价', async () => {
    const bytes = zipSync({
      'readme.txt': strToU8('导出说明'),
      'alipay_record_20260101_20260331.csv': strToU8(SAMPLE_CSV),
    })
    const res = await new AlipayParser().parse({ fileName: 'alipay.zip', bytes }, BATCH_ID)

    expect(res.source).toBe('alipay')
    expect(res.records).toHaveLength(3)
    expect(res.failedRows).toEqual([8])
    expect(res.records[0]!.fields['交易对方']).toBe('京东商城')
    expect(res.records[0]!.rowNo).toBe(5)
    expect(res.records[0]!.rawText).toContain('2026030212310001')
  })

  it('zip 里只有非 csv 文件时返回空结果并给出 warning', async () => {
    const bytes = zipSync({ 'readme.txt': strToU8('导出说明') })
    const res = await new AlipayParser().parse({ fileName: 'alipay.zip', bytes }, BATCH_ID)
    expect(res.records).toEqual([])
    expect(res.failedRows).toEqual([])
    expect(res.warnings.join('\n')).toContain('csv')
  })
})

describe('AlipayParser.parse - 表头与容错', () => {
  it('金额列名半角括号「金额(元)」可用', async () => {
    const csv = '交易号,商家订单号,商品名称,金额(元),收/支\nA1,X1,东西,12.30,支出\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toHaveLength(1)
    expect(res.records[0]!.fields['金额(元)']).toBe('12.30')
  })

  it('金额列名无括号「金额」可用', async () => {
    const csv = '交易号,商家订单号,金额,收/支\nA1,X1,,支出\nA2,X2,5.00,支出\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toHaveLength(1)
    expect(res.records[0]!.fields['金额']).toBe('5.00')
    expect(res.failedRows).toEqual([2])
  })

  it('交易号为空但金额有效 → 正常输出，不进 failedRows', async () => {
    const csv =
      '交易号,商家订单号,金额（元）,收/支\n' +
      ',X1,10.00,支出\n' +
      'A2,X2,20.00,支出\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toHaveLength(2)
    expect(res.failedRows).toEqual([])
    expect(res.records[0]!.rowNo).toBe(2)
    expect(res.records[0]!.fields['交易号']).toBe('')
    expect(res.records[0]!.fields['金额（元）']).toBe('10.00')
    expect(res.records[0]!.rawText).toBe(',X1,10.00,支出')
  })

  it('金额为空的行进 failedRows，交易号为空不影响', async () => {
    const csv =
      '交易号,商家订单号,金额（元）,收/支\n' +
      ',X1,,支出\n' +
      'A2,X2,20.00,支出\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toHaveLength(1)
    expect(res.records[0]!.fields['交易号']).toBe('A2')
    expect(res.failedRows).toEqual([2])
  })

  it('列数多于表头 → 保留该行并给 warning', async () => {
    const csv = '交易号,商家订单号,金额（元）,收/支\nA1,X1,1.00,支出,尾部空列\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toHaveLength(1)
    expect(res.failedRows).toEqual([])
    expect(res.records[0]!.fields['金额（元）']).toBe('1.00')
    expect(res.records[0]!.rawText).toContain('尾部空列')
    expect(res.warnings.join('\n')).toContain('多出')
  })

  it('列数少于表头 → failedRows', async () => {
    const csv = '交易号,商家订单号,金额（元）,收/支\nA1,X1,1.00\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toEqual([])
    expect(res.failedRows).toEqual([2])
    expect(res.warnings.join('\n')).toContain('列数不足')
  })

  it('表头在第一行（无说明行）也能解析', async () => {
    const csv = '交易号,商家订单号,商品名称,金额（元）,收/支\nA1,X1,东西,1.00,支出\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toHaveLength(1)
    expect(res.records[0]!.rowNo).toBe(2)
  })

  it('跳过空行且空行计入物理行号', async () => {
    const csv = '交易号,商家订单号,金额（元）,收/支\n\nA1,X1,1.00,支出\n\n\nA2,X2,2.00,支出\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records.map((r) => r.rowNo)).toEqual([3, 6])
  })

  it('找不到表头时返回空结果 + warning，不抛错', async () => {
    const res = await new AlipayParser().parse(csvInput('a,b,c\n1,2,3\n'), BATCH_ID)
    expect(res.records).toEqual([])
    expect(res.failedRows).toEqual([])
    expect(res.warnings.join('\n')).toContain('表头')
  })

  it('文件末尾没有换行也能解析到最后一行', async () => {
    const csv = '交易号,商家订单号,金额（元）,收/支\nA1,X1,1.00,支出'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toHaveLength(1)
    expect(res.records[0]!.rowNo).toBe(2)
    expect(res.records[0]!.rawText).toBe('A1,X1,1.00,支出')
  })

  it('引号内的逗号与换行不破坏解析，行号指向记录起始行', async () => {
    const csv =
      '交易号,商家订单号,商品名称,金额（元）,收/支\n' +
      'A1,X1,"带,逗号的商品",1.00,支出\n' +
      'A2,X2,"多行\n商品",2.00,支出\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toHaveLength(2)
    expect(res.records[0]!.fields['商品名称']).toBe('带,逗号的商品')
    expect(res.records[1]!.fields['商品名称']).toBe('多行\n商品')
    expect(res.records[1]!.rowNo).toBe(3)
  })

  it('金额原值不做归一化（¥ 与空格原样保留）', async () => {
    const csv = '交易号,商家订单号,金额（元）,收/支\nA1,X1,"¥ 12.00",支出\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records[0]!.fields['金额（元）']).toBe('¥ 12.00')
  })
})

// ============================================================
// 红队回归：表头容错、负金额、退款列、解码启发式
// ============================================================

describe('AlipayParser.parse - 红队回归', () => {
  it('TSV（制表符分隔）也能找到表头并解析', async () => {
    const tsv = [
      '支付宝交易记录明细查询',
      '账号:[test@example.com]',
      '交易号\t商家订单号\t商品名称\t金额（元）\t收/支\t交易状态\t成功退款（元）',
      'A1\tX1\t鼠标\t128.00\t支出\t交易成功\t0.00',
    ].join('\n')
    const res = await new AlipayParser().parse(csvInput(tsv), BATCH_ID)
    expect(res.records).toHaveLength(1)
    expect(res.records[0]!.rowNo).toBe(4)
    expect(res.records[0]!.fields['金额（元）']).toBe('128.00')
    expect(res.records[0]!.fields['收/支']).toBe('支出')
  })

  it('金额列改名「交易金额（元）」仍能解析', async () => {
    const csv = '交易号,商家订单号,交易金额（元）,收/支\nA1,X1,12.30,支出\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toHaveLength(1)
    expect(res.records[0]!.fields['交易金额（元）']).toBe('12.30')
  })

  it('说明行含「交易号,金额」但没有真实表头 → 空结果 + warning，不抛', async () => {
    const csv = ['支付宝交易记录明细查询', '说明：请勿修改「交易号,金额」两列'].join('\n')
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toEqual([])
    expect(res.failedRows).toEqual([])
    expect(res.warnings.join('\n')).toContain('金额')
  })

  it('表头没有金额列 → 空结果 + warning，不抛', async () => {
    // 仍含「金额」字样（所以能被认成候选表头），但列名不是金额列
    const csv = '交易号,商家订单号,金额备注,收/支\nA1,X1,备注,支出\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toEqual([])
    expect(res.warnings.join('\n')).toContain('没有「金额」列')
  })

  it('负数金额（-100.00）不进 records，进 failedRows 并写明「金额为负」', async () => {
    const csv =
      '交易号,商家订单号,金额（元）,收/支\n' + 'A1,X1,-100.00,支出\n' + 'A2,X2,20.00,支出\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toHaveLength(1)
    expect(res.records[0]!.fields['交易号']).toBe('A2')
    expect(res.failedRows).toEqual([2])
    expect(res.warnings.join('\n')).toContain('金额为负')
  })

  it('会计式负数「(100.00)」同样进 failedRows，不猜方向', async () => {
    const csv = '交易号,商家订单号,金额（元）,收/支\nA1,X1,"(100.00)",支出\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toEqual([])
    expect(res.failedRows).toEqual([2])
  })

  it('部分退款行给出 warning，但不丢该行', async () => {
    const csv =
      '交易号,商家订单号,金额（元）,收/支,交易状态,成功退款（元）\n' +
      'A1,X1,128.00,支出,交易成功,20.00\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toHaveLength(1)
    expect(res.warnings.join('\n')).toContain('部分退款')
  })

  it('合法 UTF-8 文本里自带的 U+FFFD 不会被误判成 GBK', async () => {
    const csv =
      '交易号,商家订单号,商品名称,金额（元）,收/支\n' + 'A1,X1,带\uFFFD号商品,1.00,支出\n'
    const res = await new AlipayParser().parse(csvInput(csv), BATCH_ID)
    expect(res.records).toHaveLength(1)
    expect(res.records[0]!.fields['商品名称']).toBe('带\uFFFD号商品')
  })
})
