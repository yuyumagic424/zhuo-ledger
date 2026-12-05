import Papa from 'papaparse'
import { describe, expect, it } from 'vitest'

import { fromJson, toCsv, toJson, toMarkdown } from '../src/core/export'
import type { JsonExportMeta } from '../src/core/export'
import type { Entry } from '../src/core/model/types'

// ============================================================
// 测试数据
// ============================================================

const categoryNameMap: Record<string, string> = {
  cat_food: '餐饮',
  cat_salary: '工资',
  cat_transfer: '转账',
}

const accountNameMap: Record<string, string> = {
  acc_alipay: '支付宝余额',
  acc_cmb: '招商银行',
}

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: 'entry_1',
    batchId: 'batch_1',
    occurredAt: '2026-03-01T12:30:00+08:00',
    date: '2026-03-01',
    amountCents: 12800,
    direction: 'out',
    flowType: 'expense',
    merchant: '麦当劳',
    merchantKey: '麦当劳',
    categoryId: 'cat_food',
    fromAccountId: 'acc_alipay',
    accountOrigin: 'rule',
    sourceRef: { source: 'alipay', batchId: 'batch_1', rowNo: 1 },
    externalId: 'ext_1',
    fingerprint: 'fp_1',
    dedupKey: 'alipay|ext_1',
    tags: [],
    note: '午餐',
    createdAt: '2026-03-01T12:30:00+08:00',
    updatedAt: '2026-03-01T12:30:00+08:00',
    ...overrides,
  }
}

const marchExpense = entry()

const marchIncome = entry({
  id: 'entry_2',
  occurredAt: '2026-03-05T09:00:00+08:00',
  date: '2026-03-05',
  amountCents: 10000,
  direction: 'in',
  flowType: 'income',
  merchant: '某公司',
  merchantKey: '某公司',
  categoryId: 'cat_salary',
  fromAccountId: 'acc_cmb',
  sourceRef: { source: 'wechat', batchId: 'batch_2', rowNo: 2 },
  externalId: 'ext_2',
  fingerprint: 'fp_2',
  dedupKey: 'wechat|ext_2',
  note: undefined,
})

const marchRefund = entry({
  id: 'entry_3',
  occurredAt: '2026-03-20T18:00:00+08:00',
  date: '2026-03-20',
  amountCents: 2000,
  direction: 'in',
  flowType: 'refund',
  merchant: '麦当劳',
  merchantKey: '麦当劳',
  categoryId: 'cat_food',
  sourceRef: { source: 'alipay', batchId: 'batch_3', rowNo: 3 },
  externalId: 'ext_3',
  fingerprint: 'fp_3',
  dedupKey: 'alipay|ext_3',
  note: '退款',
})

const aprilTransfer = entry({
  id: 'entry_4',
  occurredAt: '2026-04-02T08:00:00+08:00',
  date: '2026-04-02',
  amountCents: 5000,
  direction: 'out',
  flowType: 'transfer',
  merchant: '自我转账',
  merchantKey: '自我转账',
  categoryId: 'cat_transfer',
  toAccountId: 'acc_cmb',
  sourceRef: { source: 'alipay', batchId: 'batch_4', rowNo: 4 },
  externalId: 'ext_4',
  fingerprint: 'fp_4',
  dedupKey: 'alipay|ext_4',
  note: undefined,
})

const allEntries = [aprilTransfer, marchExpense, marchIncome, marchRefund]

const meta: JsonExportMeta = {
  schemaVersion: 1,
  exportedAt: '2026-11-13T02:00:00.000Z',
  appVersion: '0.0.1',
}

// ============================================================
// 工具
// ============================================================

/** Markdown 表格行 → 单元格数组（仅用于不含转义竖线的表格） */
function tableRows(content: string): string[][] {
  return content
    .split(/\r?\n/)
    .filter((line) => line.startsWith('|'))
    .map((line) => line.trim().slice(1, -1).split('|').map((cell) => cell.trim()))
}

function fileAt(files: Map<string, string>, path: string): string {
  const content = files.get(path)
  if (content === undefined) throw new Error(`缺少导出文件：${path}`)
  return content
}

function subtotalOf(content: string, label: string): string {
  const prefix = `- ${label}：`
  const line = content
    .split(/\r?\n/)
    .find((candidate) => candidate.trimStart().startsWith(prefix))
  if (line === undefined) throw new Error(`缺少小计项：${label}`)
  return line.trimStart().slice(prefix.length)
}

function rowsOf(markdown: string): string[][] {
  const rows = tableRows(markdown)
  return rows.slice(2)
}

// ============================================================
// Markdown：按月分文件
// ============================================================

describe('toMarkdown：按月分文件', () => {
  const files = toMarkdown(allEntries, {
    monthFiles: true,
    categoryNameMap,
    accountNameMap,
  })

  it('每个自然月一个文件，路径为 账单/YYYY-MM.md', () => {
    expect([...files.keys()]).toEqual(['账单/2026-03.md', '账单/2026-04.md'])
  })

  it('每行一列数据，列顺序固定：日期 | 金额 | 分类 | 商户 | 账户 | 来源 | 备注', () => {
    const rows = tableRows(fileAt(files, '账单/2026-03.md'))
    expect(rows[0]).toEqual(['日期', '金额', '分类', '商户', '账户', '来源', '备注'])
    expect(rows[1]).toEqual(['---', '---', '---', '---', '---', '---', '---'])
  })

  it('金额带符号，refund 后加（退款），transfer 后加（转账）', () => {
    expect(rowsOf(fileAt(files, '账单/2026-03.md'))).toEqual([
      ['2026-03-01', '-128.00', '餐饮', '麦当劳', '支付宝余额', '支付宝', '午餐'],
      ['2026-03-05', '+100.00', '工资', '某公司', '招商银行', '微信', ''],
      ['2026-03-20', '+20.00', '餐饮（退款）', '麦当劳', '支付宝余额', '支付宝', '退款'],
    ])

    expect(rowsOf(fileAt(files, '账单/2026-04.md'))).toEqual([
      ['2026-04-02', '50.00', '转账', '自我转账', '支付宝余额', '支付宝（转账）', ''],
    ])
  })

  it('每月末尾小计：退款从支出中扣除，得到的净支出正确', () => {
    const march = fileAt(files, '账单/2026-03.md')
    expect(subtotalOf(march, '支出合计')).toBe('128.00')
    expect(subtotalOf(march, '收入合计')).toBe('100.00')
    expect(subtotalOf(march, '退款合计')).toBe('20.00')
    expect(subtotalOf(march, '净支出')).toBe('108.00')

    const april = fileAt(files, '账单/2026-04.md')
    expect(subtotalOf(april, '支出合计')).toBe('0.00')
    expect(subtotalOf(april, '收入合计')).toBe('0.00')
    expect(subtotalOf(april, '退款合计')).toBe('0.00')
    expect(subtotalOf(april, '净支出')).toBe('0.00')
  })
})

// ============================================================
// Markdown：单文件
// ============================================================

describe('toMarkdown：单文件', () => {
  const files = toMarkdown(allEntries, {
    monthFiles: false,
    categoryNameMap,
    accountNameMap,
  })

  it('只生成一个 账单.md', () => {
    expect([...files.keys()]).toEqual(['账单.md'])
  })

  it('所有月份的行都在这一个文件里', () => {
    const rows = rowsOf(fileAt(files, '账单.md'))
    expect(rows.map((row) => row[0])).toEqual([
      '2026-03-01',
      '2026-03-05',
      '2026-03-20',
      '2026-04-02',
    ])
  })

  it('文件末尾小计覆盖全部条目，transfer 不参与收支统计', () => {
    const content = fileAt(files, '账单.md')
    expect(subtotalOf(content, '支出合计')).toBe('128.00')
    expect(subtotalOf(content, '收入合计')).toBe('100.00')
    expect(subtotalOf(content, '退款合计')).toBe('20.00')
    expect(subtotalOf(content, '净支出')).toBe('108.00')
  })
})

// ============================================================
// Markdown：可被简单解析 + 转义 + 总览
// ============================================================

describe('toMarkdown：Dataview 可识别', () => {
  it('每行都能解析回固定 7 列，表头固定', () => {
    const content = fileAt(
      toMarkdown(allEntries, { monthFiles: true, categoryNameMap, accountNameMap }),
      '账单/2026-03.md',
    )
    const rows = tableRows(content)

    expect(rows.length).toBe(5)
    for (const row of rows) {
      expect(row).toHaveLength(7)
    }
    expect(rows[0]).toEqual(['日期', '金额', '分类', '商户', '账户', '来源', '备注'])
  })

  it('单元格里的竖线和换行会转义，不会把表格拆坏', () => {
    const tricky = entry({
      id: 'entry_tricky',
      merchant: '星巴克|咖啡',
      note: '第一行\n第二行',
    })
    const content = fileAt(
      toMarkdown([tricky], { monthFiles: false, categoryNameMap, accountNameMap }),
      '账单.md',
    )

    expect(content).toContain('星巴克\\|咖啡')
    expect(content).toContain('第一行<br>第二行')
  })

  it('includeSummary 额外生成 账单/总览.md，含全部月份统计', () => {
    const files = toMarkdown(allEntries, {
      monthFiles: true,
      includeSummary: true,
      categoryNameMap,
      accountNameMap,
    })

    expect([...files.keys()]).toEqual([
      '账单/2026-03.md',
      '账单/2026-04.md',
      '账单/总览.md',
    ])

    const summary = tableRows(fileAt(files, '账单/总览.md'))
    expect(summary[0]).toEqual(['月份', '笔数', '支出合计', '收入合计', '退款合计', '净支出'])
    expect(summary[2]).toEqual(['2026-03', '3', '128.00', '100.00', '20.00', '108.00'])
    expect(summary[3]).toEqual(['2026-04', '1', '0.00', '0.00', '0.00', '0.00'])
    expect(summary[4]).toEqual(['合计', '4', '128.00', '100.00', '20.00', '108.00'])
  })
})

// ============================================================
// JSON
// ============================================================

describe('JSON 导出 / 导入', () => {
  it('toJson 输出 2 空格缩进的 { meta, entries }', () => {
    const text = toJson(allEntries, meta)
    expect(text).toContain('\n  "meta": {')
    expect(text).toContain('\n  "entries": [')
    expect(JSON.parse(text)).toEqual({ meta, entries: allEntries })
  })

  it('toJson → fromJson 往返后数据深比较一致', () => {
    const roundTrip = fromJson(toJson(allEntries, meta))
    expect(roundTrip.meta).toEqual(meta)
    expect(roundTrip.entries).toEqual(allEntries)
  })

  it('schemaVersion 不认识时抛错', () => {
    const text = toJson([], { ...meta, schemaVersion: 99 })
    expect(() => fromJson(text)).toThrow(/schemaVersion/)
  })

  it('缺少 meta 时抛错', () => {
    expect(() => fromJson(JSON.stringify({ entries: [] }))).toThrow(/meta/)
  })

  it('不是合法 JSON 时抛出带明确信息的 Error', () => {
    expect(() => fromJson('{ 坏掉的 json')).toThrow(/JSON 解析失败/)
  })

  it('金额不是整数分时抛错', () => {
    const text = JSON.stringify({
      meta,
      entries: [{ ...marchExpense, amountCents: 12.5 }],
    })
    expect(() => fromJson(text)).toThrow(/amountCents/)
  })
})

// ============================================================
// CSV
// ============================================================

describe('toCsv', () => {
  it('以 UTF-8 BOM 开头，表头列顺序固定', () => {
    const csv = toCsv(allEntries, { categoryNameMap, accountNameMap })
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv.slice(1).split('\n')[0]).toBe('日期,金额,收支,分类,商户,账户,来源,备注')
  })

  it('金额与收支列正确（支出为负、收入/退款为正、转账不带符号）', () => {
    const csv = toCsv(
      [marchExpense, marchIncome, marchRefund, aprilTransfer],
      { categoryNameMap, accountNameMap },
    )
    const lines = csv.slice(1).split('\n').filter((line) => line !== '')
    expect(lines[1]).toBe('2026-03-01,-128.00,支出,餐饮,麦当劳,支付宝余额,支付宝,午餐')
    expect(lines[2]).toBe('2026-03-05,+100.00,收入,工资,某公司,招商银行,微信,')
    expect(lines[3]).toBe('2026-03-20,+20.00,退款,餐饮,麦当劳,支付宝余额,支付宝,退款')
    expect(lines[4]).toBe('2026-04-02,50.00,转账,转账,自我转账,支付宝余额,支付宝,')
  })

  it('含逗号/引号/换行的字段用双引号包裹，内部引号翻倍', () => {
    const tricky = entry({
      id: 'entry_tricky',
      merchant: 'A,B',
      note: '他说,"好"\n第二行',
    })
    const csv = toCsv([tricky], { categoryNameMap, accountNameMap })

    expect(csv).toContain('"A,B"')
    expect(csv).toContain('"他说,""好""\n第二行"')

    const parsed = Papa.parse<Record<string, string>>(csv.slice(1), {
      header: true,
      skipEmptyLines: true,
    })
    expect(parsed.errors).toEqual([])
    expect(parsed.data).toHaveLength(1)
    expect(parsed.data[0]?.['商户']).toBe('A,B')
    expect(parsed.data[0]?.['备注']).toBe('他说,"好"\n第二行')
  })

  it('accountNameMap 把 external 映射成「未识别」后，CSV 不再暴露内部 ID', () => {
    const externalEntry = entry({ id: 'entry_external', fromAccountId: 'external' })

    const csv = toCsv([externalEntry], {
      categoryNameMap,
      accountNameMap: { ...accountNameMap, external: '未识别' },
    })

    const lines = csv.slice(1).split('\n').filter((line) => line !== '')
    expect(lines[1]).toBe('2026-03-01,-128.00,支出,餐饮,麦当劳,未识别,支付宝,午餐')
    expect(csv).not.toContain('external')
  })
})

// ============================================================
// 空输入
// ============================================================

describe('空数组输入', () => {
  it('Markdown 单文件仍产出表头与小计零值', () => {
    const files = toMarkdown([], { monthFiles: false })
    expect([...files.keys()]).toEqual(['账单.md'])

    const content = fileAt(files, '账单.md')
    expect(tableRows(content)[0]).toEqual(['日期', '金额', '分类', '商户', '账户', '来源', '备注'])
    expect(subtotalOf(content, '净支出')).toBe('0.00')
  })

  it('Markdown 按月模式不产出月份文件', () => {
    expect(toMarkdown([], { monthFiles: true }).size).toBe(0)
  })

  it('JSON 往返为空数组', () => {
    expect(fromJson(toJson([], meta))).toEqual({ meta, entries: [] })
  })

  it('CSV 只有 BOM 和表头', () => {
    expect(toCsv([])).toBe('\uFEFF日期,金额,收支,分类,商户,账户,来源,备注\n')
  })
})
