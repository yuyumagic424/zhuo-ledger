import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'

import { WechatParser } from '../src/core/ingest/wechat'
import { readXlsxRows } from '../src/core/ingest/xlsx'
import type { ParseInput } from '../src/core/model/types'

// ============================================================
// 测试工具
// ============================================================

const HEADER =
  '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注'
const HEADER_CELLS = HEADER.split(',')

function input(bytes: Uint8Array, fileName: string): ParseInput {
  return { fileName, bytes }
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 0 基列号 → A、B … AA */
function columnName(index: number): string {
  let n = index + 1
  let name = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    name = String.fromCharCode(65 + rem) + name
    n = Math.floor((n - 1) / 26)
  }
  return name
}

function zipOf(files: Record<string, string>): Uint8Array {
  const entries: Record<string, Uint8Array> = {}
  for (const [name, text] of Object.entries(files)) entries[name] = strToU8(text)
  return zipSync(entries)
}

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="xml" ContentType="application/xml"/></Types>'

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>'

/**
 * 拼一个最小 xlsx：workbook.xml + rels + 一个 sheet，可选 sharedStrings。
 * 只用于测试，字段顺序、命名空间都按真实文件来。
 */
function xlsxFiles(
  sheetXml: string,
  options: {
    sharedStrings?: string
    relId?: string
    target?: string
    extraFiles?: Record<string, string>
  } = {},
): Record<string, string> {
  const relId = options.relId ?? 'rId1'
  const target = options.target ?? 'worksheets/sheet1.xml'
  const files: Record<string, string> = {
    '[Content_Types].xml': CONTENT_TYPES,
    'xl/workbook.xml':
      XML_HEAD +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets><sheet name="账单" sheetId="1" r:id="${relId}"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':
      XML_HEAD +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="${relId}" ` +
      'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" ' +
      `Target="${target}"/></Relationships>`,
    [`xl/${target}`]: sheetXml,
  }
  if (options.sharedStrings) files['xl/sharedStrings.xml'] = options.sharedStrings
  return { ...files, ...options.extraFiles }
}

function sheetXmlFromRows(rows: (string | number)[][]): string {
  const body = rows
    .map((row, rowIndex) => {
      const cells = row
        .map((value, colIndex) => {
          const ref = `${columnName(colIndex)}${rowIndex + 1}`
          if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`
          return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`
        })
        .join('')
      return `<row r="${rowIndex + 1}">${cells}</row>`
    })
    .join('')
  return (
    XML_HEAD +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${body}</sheetData></worksheet>`
  )
}

function xlsxFromRows(rows: (string | number)[][]): Uint8Array {
  return zipOf(xlsxFiles(sheetXmlFromRows(rows)))
}

// ============================================================
// 1. readXlsxRows：通用 xlsx 读取器
// ============================================================

describe('readXlsxRows：xlsx → 二维字符串矩阵', () => {
  const SHEET =
    XML_HEAD +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    // 共享字符串 + 内联字符串（带转义）+ 普通数字 + 空单元格
    '<row r="1"><c r="A1" t="s"><v>0</v></c>' +
    '<c r="B1" t="inlineStr"><is><t>内联 &lt;b&gt;</t></is></c>' +
    '<c r="D1"><v>12.5</v></c></row>' +
    // 跳列：只有 C、E
    '<row r="2"><c r="C2" t="s"><v>1</v></c><c r="E2"><v>7</v></c></row>' +
    // 第 3 行整行缺失
    // 空单元格（自闭合）+ 公式取缓存值 + 保留首尾空格
    '<row r="4"><c r="A4" t="inlineStr"><is><t xml:space="preserve"> 前后空格 </t></is></c>' +
    '<c r="B4"/><c r="C4"><f>A1&amp;B1</f><v>2</v></c></row>' +
    '</sheetData></worksheet>'

  const SHARED_STRINGS =
    XML_HEAD +
    '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">' +
    '<si><t>S&amp;A &lt;tag&gt; &quot;q&quot; &apos;p&apos;</t></si>' +
    '<si><r><t>富</t></r><r><t>文本</t></r></si>' +
    '</sst>'

  it('处理共享字符串、内联字符串、数字、跳列、空单元格与缺失行', () => {
    const bytes = zipOf(xlsxFiles(SHEET, { sharedStrings: SHARED_STRINGS }))

    expect(readXlsxRows(bytes)).toEqual([
      ['S&A <tag> "q" \'p\'', '内联 <b>', '', '12.5'],
      ['', '', '富文本', '', '7'],
      [],
      [' 前后空格 ', '', '2'],
    ])
  })

  it('按 workbook.xml 的 r:id 找 sheet 文件，而不是硬编码 sheet1.xml', () => {
    const bytes = zipOf(
      xlsxFiles(sheetXmlFromRows([['来自 sheet2']]), {
        relId: 'rId7',
        target: 'worksheets/sheet2.xml',
        extraFiles: {
          'xl/worksheets/sheet1.xml': sheetXmlFromRows([['错误的表']]),
        },
      }),
    )

    expect(readXlsxRows(bytes)).toEqual([['来自 sheet2']])
  })

  it('rels 缺失时兜底读 xl/worksheets/sheet1.xml', () => {
    const bytes = zipOf({
      'xl/workbook.xml':
        XML_HEAD +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/worksheets/sheet1.xml': sheetXmlFromRows([['兜底']]),
    })

    expect(readXlsxRows(bytes)).toEqual([['兜底']])
  })

  it('不是 zip、或缺 workbook.xml 时抛带信息的错误', () => {
    expect(() => readXlsxRows(strToU8('这不是一个 zip'))).toThrow(/xlsx/i)
    expect(() => readXlsxRows(zipOf({ 'xl/worksheets/sheet1.xml': '<worksheet/>' }))).toThrow(
      /workbook\.xml/,
    )
  })
})

// ============================================================
// 2. WechatParser：xlsx 输入（不依赖 samples/）
// ============================================================

describe('WechatParser.parse：xlsx 输入', () => {
  /** 2026-01-02 08:15:00 的 Excel 序列号（Excel 把日期存成数字） */
  const DATE_SERIAL = 46024.34375

  const rows: (string | number)[][] = [
    ['微信支付账单明细'],
    ['微信昵称：[测试用户]'],
    ['起始时间：[2026-01-01 00:00:00] 终止时间：[2026-01-31 23:59:59]'],
    [''],
    ['----------------------微信支付账单明细列表--------------------'],
    HEADER_CELLS,
    [
      DATE_SERIAL,
      '商户消费',
      '早餐店',
      '豆浆油条',
      '支出',
      '8',
      '零钱',
      '支付成功',
      '4200000000000000001',
      '1000000001',
      '/',
    ],
    [
      '2026-01-02 12:30:00',
      '商户消费',
      '美团',
      '外卖订单',
      '支出',
      '32.00',
      '零钱',
      '支付成功',
      '4200000000000000002',
      '1000000002',
      '加班餐',
    ],
    [
      '2026-01-03 09:00:00',
      '转账',
      '张三',
      '转账',
      '/',
      '100.00',
      '零钱',
      '已转账',
      '4200000000000000003',
      '1000000003',
      '/',
    ],
    // 只有 4 列：金额列不存在（不是金额为空），按坏行处理
    ['2026-01-04 10:00:00', '商户消费', '缺列行', '¥12.00'],
  ]

  const bytes = xlsxFromRows(rows)

  it('跳过说明区与第 6 行表头，解析出 3 条记录', async () => {
    const result = await new WechatParser().parse(input(bytes, 'wechat-2026-01.xlsx'), 'batch-xlsx')

    expect(result.source).toBe('wechat')
    expect(result.records).toHaveLength(3)
    expect(result.records.map((record) => record.rowNo)).toEqual([7, 8, 9])
    expect(result.records.map((record) => record.fields['交易对方'])).toEqual([
      '早餐店',
      '美团',
      '张三',
    ])
  })

  it('把 xlsx 的日期序列号还原成 YYYY-MM-DD HH:mm:ss', async () => {
    const result = await new WechatParser().parse(input(bytes, 'wechat-2026-01.xlsx'), 'batch-xlsx')
    const first = result.records[0]!

    expect(first.fields['交易时间']).toBe('2026-01-02 08:15:00')
    expect(first.fields['金额(元)']).toBe('8')
  })

  it('保留原始字段名与 / 占位，rawText 用制表符拼接', async () => {
    const result = await new WechatParser().parse(input(bytes, 'wechat-2026-01.xlsx'), 'batch-xlsx')
    const first = result.records[0]!

    expect(Object.keys(first.fields)).toEqual(HEADER_CELLS)
    expect(first.fields['收/支']).toBe('支出')
    expect(first.fields['备注']).toBe('/')
    expect(result.records[2]!.fields['收/支']).toBe('/')
    expect(first.rawText).toBe(rows[6]!.join('\t'))
  })

  it('列数不足且缺金额列的行走 failedRows，不影响其余行', async () => {
    const result = await new WechatParser().parse(input(bytes, 'wechat-2026-01.xlsx'), 'batch-xlsx')

    expect(result.failedRows).toEqual([10])
    expect(result.records).toHaveLength(3)
  })

  it('warnings 记录说明区行数、表头行号与解析行数', async () => {
    const result = await new WechatParser().parse(input(bytes, 'wechat-2026-01.xlsx'), 'batch-xlsx')

    expect(result.warnings.some((warning) => warning.includes('第 6 行'))).toBe(true)
    expect(result.warnings.some((warning) => warning.includes('5 行说明文字'))).toBe(true)
    expect(result.warnings.some((warning) => warning.includes('共解析 3 行'))).toBe(true)
  })
})

// ============================================================
// 3. WechatParser：csv / zip 兼容（保留旧输入形态）
// ============================================================

/** 4 行说明（最后一行是空行），第 5 行是表头，第 6 行起是记录 */
const PREAMBLE = [
  '微信支付账单明细',
  '微信昵称：[测试用户]',
  '导出时间：[2026-02-01 10:00:00]',
  '',
]

const GOOD_ROWS = [
  '2026-01-02 08:15:00,商户消费,早餐店,豆浆油条,支出,¥8.00,零钱,支付成功,4200000000000000001,1000000001,/',
  '2026-01-02 12:30:00,商户消费,美团,外卖订单,支出,¥32.00,零钱,支付成功,4200000000000000002,1000000002,加班餐',
  '2026-01-03 09:00:00,转账,张三,转账,/,¥100.00,零钱,已转账,4200000000000000003,1000000003,/',
  '2026-01-03 18:00:00,商户消费,李四,退款,收入,¥5.00,零钱,已存入零钱,4200000000000000004,1000000004,/',
]

/** 坏行：只有 4 列，金额列不存在 */
const BAD_ROW = '2026-01-04 10:00:00,商户消费,缺列行,¥12.00'

const CSV_TEXT = [...PREAMBLE, HEADER, ...GOOD_ROWS, BAD_ROW].join('\n') + '\n'

const ZIP_NAME = '微信支付账单流水文件(20260101-20261231).csv'

const parser = new WechatParser()

describe('WechatParser.parse：zip 内 csv', () => {
  const zipBytes = zipSync({ [ZIP_NAME]: strToU8(CSV_TEXT) })

  it('解压 zip、跳过说明行、解析出 4 条记录', async () => {
    const result = await parser.parse(
      input(zipBytes, '微信支付账单流水文件(20260101-20261231).zip'),
      'batch-zip',
    )

    expect(result.source).toBe('wechat')
    expect(result.records).toHaveLength(4)
    expect(result.records.map((record) => record.rowNo)).toEqual([6, 7, 8, 9])
    expect(result.records.map((record) => record.fields['交易对方'])).toEqual([
      '早餐店',
      '美团',
      '张三',
      '李四',
    ])
  })

  it('坏行进 failedRows，不抛出', async () => {
    const result = await parser.parse(input(zipBytes, 'bill.zip'), 'batch-zip')

    expect(result.failedRows).toEqual([10])
    expect(result.records).toHaveLength(4)
  })

  it('金额保留原始 ¥ 文本，收/支 不做归一化', async () => {
    const result = await parser.parse(input(zipBytes, 'bill.zip'), 'batch-zip')
    const [first, , transfer] = result.records

    expect(first?.fields['金额(元)']).toBe('¥8.00')
    expect(first?.fields['收/支']).toBe('支出')
    expect(transfer?.fields['收/支']).toBe('/')
  })

  it('每行带 batchId、制表符拼接的原始行文本与全部表头字段', async () => {
    const result = await parser.parse(input(zipBytes, 'bill.zip'), 'batch-42')
    const first = result.records[0]!

    expect(first.batchId).toBe('batch-42')
    expect(first.rawText).toBe(GOOD_ROWS[0]!.split(',').join('\t'))
    expect(Object.keys(first.fields)).toEqual(HEADER_CELLS)
  })

  it('warnings 记录说明区行数与表头行号', async () => {
    const result = await parser.parse(input(zipBytes, 'bill.zip'), 'batch-42')

    expect(result.warnings.some((warning) => warning.includes('第 5 行'))).toBe(true)
    expect(result.warnings.some((warning) => warning.includes('4 行说明文字'))).toBe(true)
  })
})

describe('WechatParser.parse：裸 csv', () => {
  it('不带 zip 也能解析，并容忍 BOM', async () => {
    const result = await parser.parse(input(strToU8('\uFEFF' + CSV_TEXT), 'wechat.csv'), 'batch-csv')

    expect(result.records).toHaveLength(4)
    expect(result.failedRows).toEqual([10])
    expect(result.records[0]?.fields['金额(元)']).toBe('¥8.00')
    expect(result.records[0]?.fields['交易单号']).toBe('4200000000000000001')
  })

  it('找不到表头时返回空结果而不是抛错', async () => {
    const result = await parser.parse(
      input(strToU8('日期,金额\n2026-01-01,10\n'), 'other.csv'),
      'batch-other',
    )

    expect(result.records).toEqual([])
    expect(result.failedRows).toEqual([])
    expect(result.confidence).toBe(0)
    expect(result.warnings.length).toBeGreaterThan(0)
  })
})

// ============================================================
// 4. WechatParser.sniff
// ============================================================

describe('WechatParser.sniff', () => {
  it('xlsx 里含「微信支付账单」时 ≥ 0.9', () => {
    const bytes = xlsxFromRows([
      ['微信支付账单明细'],
      ['微信昵称：[测试用户]'],
      [''],
      HEADER_CELLS,
      ['2026-01-02 08:15:00', '商户消费', '早餐店', '豆浆油条', '支出', '8', '零钱', '支付成功', '1', '2', '/'],
    ])

    expect(parser.sniff(input(bytes, 'wechat.xlsx'))).toBeGreaterThanOrEqual(0.9)
  })

  it('含「微信支付账单」的 zip 返回 0.95', () => {
    const zipBytes = zipSync({ [ZIP_NAME]: strToU8(CSV_TEXT) })

    expect(parser.sniff(input(zipBytes, 'whatever.zip'))).toBe(0.95)
  })

  it('含「微信支付账单」的裸 csv 返回 0.95', () => {
    expect(parser.sniff(input(strToU8(CSV_TEXT), 'wechat.csv'))).toBe(0.95)
  })

  it('只有微信表头特征时返回 0.9', () => {
    const csv = ['交易时间,交易对方,当前状态,交易单号,商户单号', '2026-01-01,店,支付成功,1,2'].join(
      '\n',
    )

    expect(parser.sniff(input(strToU8(csv), 'header-only.csv'))).toBe(0.9)
  })

  it('无关文件返回 0', () => {
    expect(parser.sniff(input(strToU8('日期,金额,备注\n2026-01-01,10,午饭\n'), 'plain.csv'))).toBe(0)
    expect(parser.sniff(input(strToU8(''), 'empty.csv'))).toBe(0)
    expect(parser.sniff(input(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), 'broken.zip'))).toBe(0)
    expect(
      parser.sniff(
        input(xlsxFromRows([['日期', '金额'], ['2026-01-01', '10']]), '其它账单.xlsx'),
      ),
    ).toBe(0)
  })
})

// ============================================================
// 5. 真实样本（samples/ 不入 git，CI 上没有）
// ============================================================

const SAMPLE_PATH = fileURLToPath(new URL('../samples/wechat-2026-11.xlsx', import.meta.url))
const HAS_SAMPLE = existsSync(SAMPLE_PATH)

describe.skipIf(!HAS_SAMPLE)('WechatParser.parse：真实 xlsx 样本 wechat-2026-11.xlsx', () => {
  function parseSample() {
    const bytes = readFileSync(SAMPLE_PATH)
    return new WechatParser().parse(input(bytes, 'wechat-2026-11.xlsx'), 'batch-wechat-sample')
  }

  it('解析出 62 条记录，failedRows 为空', async () => {
    const result = await parseSample()

    expect(result.source).toBe('wechat')
    expect(result.confidence).toBeGreaterThanOrEqual(0.9)
    expect(result.records).toHaveLength(62)
    expect(result.failedRows).toEqual([])
  })

  it('跳过第 18 行表头，rowNo 是物理行号', async () => {
    const result = await parseSample()

    expect(result.warnings.some((warning) => warning.includes('第 18 行'))).toBe(true)
    expect(result.records[0]?.rowNo).toBe(19)
    expect(result.records.at(-1)?.rowNo).toBe(80)
  })

  it('第一条字段是账单原值（金额无 ¥ 前缀、日期已还原）', async () => {
    const result = await parseSample()
    const first = result.records[0]!

    expect(first.fields['交易时间']).toBe('2026-11-12 23:38:21')
    expect(first.fields['交易类型']).toBe('赞赏码')
    expect(first.fields['收/支']).toBe('收入')
    expect(first.fields['金额(元)']).toBe('8')
    expect(first.fields['当前状态']).toBe('已存入零钱')
    expect(Object.keys(first.fields)).toEqual(HEADER_CELLS)
    expect(first.rawText).toContain('\t')
  })

  it('存在收/支为 / 的中性交易记录（与说明区「中性交易：10笔」一致）', async () => {
    const result = await parseSample()
    const neutral = result.records.filter((record) => record.fields['收/支'] === '/')

    expect(neutral).toHaveLength(10)
  })

  it('warnings 记录共解析 62 行', async () => {
    const result = await parseSample()

    expect(result.warnings.some((warning) => warning.includes('共解析 62 行'))).toBe(true)
  })
})

// ============================================================
// 6. 红队回归：xlsx 序列号边界、共享字符串越界、行列上限、表头容错
// ============================================================

/** 直接拼 sheetData，用于构造 readXlsxRows 无法用 xlsxFromRows 表达的畸形表 */
function rawSheet(body: string): string {
  return (
    XML_HEAD +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${body}</sheetData></worksheet>`
  )
}

/** 一行内联字符串单元格，startColumn 用于跳列 */
function inlineCells(values: string[], rowNo: number, startColumn = 0): string {
  return values
    .map((value, index) => {
      const ref = `${columnName(startColumn + index)}${rowNo}`
      return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`
    })
    .join('')
}

describe('readXlsxRows：越界降级与行列上限（红队回归）', () => {
  it('共享字符串索引越界 → 该单元格降级为空串，其余单元格与行照常解析', () => {
    const sheet = rawSheet(
      '<row r="1"><c r="A1" t="s"><v>99</v></c>' +
        '<c r="B1" t="inlineStr"><is><t>正常</t></is></c></row>' +
        '<row r="2"><c r="A2" t="inlineStr"><is><t>第二行</t></is></c></row>',
    )
    const warnings: string[] = []

    const rows = readXlsxRows(zipOf(xlsxFiles(sheet)), warnings)

    expect(rows).toEqual([['', '正常'], ['第二行']])
    expect(warnings.join('\n')).toContain('共享字符串')
  })

  it('row r="50000000" → 忽略该行，不 OOM、不抛，其余行照常（带超时断言）', () => {
    const sheet = rawSheet(
      '<row r="1"><c r="A1" t="inlineStr"><is><t>表头</t></is></c></row>' +
        '<row r="50000000"><c r="A50000000" t="inlineStr"><is><t>超大行</t></is></c></row>' +
        '<row r="2"><c r="A2" t="inlineStr"><is><t>第二行</t></is></c></row>',
    )
    const warnings: string[] = []

    const started = Date.now()
    const rows = readXlsxRows(zipOf(xlsxFiles(sheet)), warnings)
    const elapsed = Date.now() - started

    expect(elapsed).toBeLessThan(1000)
    expect(rows.length).toBeLessThanOrEqual(2)
    expect(rows).toEqual([['表头'], ['第二行']])
    expect(warnings.join('\n')).toContain('行上限')
  }, 2000)

  it('列号超过 XFD（第 16384 列）→ 忽略该单元格，不撑爆行数组', () => {
    const sheet = rawSheet('<row r="1"><c r="XFE1"><v>1</v></c><c r="B1"><v>2</v></c></row>')
    const warnings: string[] = []

    const rows = readXlsxRows(zipOf(xlsxFiles(sheet)), warnings)

    expect(rows).toEqual([['', '2']])
    expect(warnings.join('\n')).toContain('16384')
  })
})

describe('WechatParser.parse：xlsx 日期序列号与表头容错（红队回归）', () => {
  it('交易时间为 8 / 19999（超出 20000–80000）→ 该行进 failedRows，其余行照常', async () => {
    const bytes = xlsxFromRows([
      ['微信支付账单明细'],
      HEADER_CELLS,
      [8, '商户消费', '早餐店', '豆浆油条', '支出', '8', '零钱', '支付成功', '1', '1000000001', '/'],
      [19999, '商户消费', '面包店', '吐司', '支出', '9', '零钱', '支付成功', '2', '1000000002', '/'],
      [
        '2026-01-02 12:30:00',
        '商户消费',
        '美团',
        '外卖订单',
        '支出',
        '32.00',
        '零钱',
        '支付成功',
        '3',
        '1000000003',
        '/',
      ],
    ])

    const result = await parser.parse(input(bytes, 'wechat.xlsx'), 'batch-serial')

    expect(result.records).toHaveLength(1)
    expect(result.records[0]!.fields['交易对方']).toBe('美团')
    expect(result.failedRows).toEqual([3, 4])
    expect(result.warnings.join('\n')).toContain('合理范围')
  })

  it('xlsx 单个越界共享字符串 → 其余行照常解析，不整份 0 条', async () => {
    const dataRow = [
      '2026-01-02 08:15:00',
      '商户消费',
      '早餐店',
      '豆浆油条',
      '支出',
      '8.00',
      '零钱',
      '支付成功',
      '4200000000000000001',
      '1000000001',
      '/',
    ]
    const sheet = rawSheet(
      '<row r="1"><c r="A1" t="inlineStr"><is><t>微信支付账单明细</t></is></c></row>' +
        `<row r="2">${inlineCells(HEADER_CELLS, 2)}</row>` +
        `<row r="3"><c r="A3" t="s"><v>99</v></c>${inlineCells(
          dataRow.slice(1),
          3,
          1,
        )}</row>` +
        `<row r="4">${inlineCells(dataRow, 4)}</row>`,
    )

    const result = await parser.parse(input(zipOf(xlsxFiles(sheet)), 'wechat.xlsx'), 'batch-ss')

    expect(result.records.length).toBe(2)
    expect(result.records[0]!.fields['交易时间']).toBe('')
    expect(result.records[1]!.fields['交易时间']).toBe('2026-01-02 08:15:00')
    expect(result.records[1]!.fields['交易对方']).toBe('早餐店')
    expect(result.warnings.join('\n')).toContain('共享字符串')
  })

  it('表头用「交易日期」代替「交易时间」→ 正常解析', async () => {
    const header =
      '交易日期,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注'
    const csv = [
      '微信支付账单明细',
      header,
      '2026-01-02 08:15:00,商户消费,早餐店,豆浆油条,支出,8.00,零钱,支付成功,1,2,/',
    ].join('\n')

    const result = await parser.parse(input(strToU8(csv), 'wechat.csv'), 'batch-date')

    expect(result.records).toHaveLength(1)
    expect(result.records[0]!.fields['交易日期']).toBe('2026-01-02 08:15:00')
    expect(result.failedRows).toEqual([])
    expect(result.confidence).toBe(0.95)
  })

  it('只有表头没有数据行 → warning 明确写「未识别到任何数据行」', async () => {
    const csv = ['微信支付账单明细', HEADER].join('\n')

    const result = await parser.parse(input(strToU8(csv), 'wechat.csv'), 'batch-empty')

    expect(result.records).toEqual([])
    expect(result.warnings.join('\n')).toContain('未识别到任何数据行')
  })

  it('表头重复「交易时间」→ fields 保留第一列的值，并给 warning', async () => {
    const csv = [
      '微信支付账单明细',
      '交易时间,交易对方,交易时间,收/支,金额(元)',
      '2026-01-02 08:15:00,早餐店,1900-01-01 00:00:00,支出,8.00',
    ].join('\n')

    const result = await parser.parse(input(strToU8(csv), 'wechat.csv'), 'batch-dup')

    expect(result.records).toHaveLength(1)
    expect(result.records[0]!.fields['交易时间']).toBe('2026-01-02 08:15:00')
    expect(Object.keys(result.records[0]!.fields)).toEqual([
      '交易时间',
      '交易对方',
      '收/支',
      '金额(元)',
    ])
    expect(result.warnings.join('\n')).toContain('重复列名')
  })

  it('负数金额 → 该行进 failedRows 并提示「金额为负」', async () => {
    const csv = [
      '微信支付账单明细',
      HEADER,
      '2026-01-02 08:15:00,商户消费,早餐店,豆浆油条,支出,-8.00,零钱,支付成功,1,2,/',
    ].join('\n')

    const result = await parser.parse(input(strToU8(csv), 'wechat.csv'), 'batch-neg')

    expect(result.records).toEqual([])
    expect(result.failedRows).toEqual([3])
    expect(result.warnings.join('\n')).toContain('金额为负')
  })
})
