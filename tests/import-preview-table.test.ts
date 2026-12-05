/**
 * src/ui/import-preview-table.ts：预览表格只看五列。
 *
 * 期望值来自导出文件的真实语义：交易创建时间给时间，类型给分类，
 * 金额按收/支方向带上正负号。
 */

import { describe, expect, it } from 'vitest'

import { buildPreviewTable } from '../src/ui/import-preview-table'

describe('buildPreviewTable', () => {
  it('支付宝一行收成时间/分类/交易对方/说明/金额五列', () => {
    const table = buildPreviewTable(
      [
        {
          fields: {
            交易创建时间: '2026-11-27 17:54:25',
            类型: '餐饮美食',
            交易对方: '神屋砂锅居总店',
            商品名称: '扫码支付 · 晚餐',
            '金额（元）': '68.00',
            '收/支': '支出',
          },
        },
      ],
      'alipay',
    )

    expect(table.columns.map((column) => column.label)).toEqual([
      '时间',
      '分类',
      '交易对方',
      '说明',
      '金额',
    ])

    const row = table.rows[0] ?? []
    expect(row[0]).toMatchObject({ text: '17:54:25', title: '2026-11-27 17:54:25' })
    expect(row[1]).toMatchObject({ text: '餐饮美食', tag: true, tone: 'out' })
    expect(row[2]).toMatchObject({ text: '神屋砂锅居总店' })
    expect(row[3]).toMatchObject({ text: '扫码支付 · 晚餐' })
    expect(row[4]).toMatchObject({ text: '−68.00', tone: 'out' })
  })

  it('通用账单的日期带月日，商户列叫商户', () => {
    const table = buildPreviewTable(
      [
        {
          fields: {
            交易时间: '2026-11-29 20:41:00',
            交易类型: '外卖',
            交易对方: '美团外卖·肯德基',
            商品说明: '周末疯狂星期四套餐',
            '金额(元)': '49.90',
            '收/支': '支出',
          },
        },
      ],
      'generic',
    )

    expect(table.columns.map((column) => column.label)).toEqual([
      '时间',
      '类型',
      '商户',
      '说明',
      '金额',
    ])
    expect(table.rows[0]?.[0]?.text).toBe('11-29 20:41')
    expect(table.rows[0]?.[4]?.text).toBe('−49.90')
  })

  it('收入带加号，不计收支不硬猜方向', () => {
    const table = buildPreviewTable(
      [
        {
          fields: {
            交易创建时间: '2026-11-27 11:24:41',
            类型: '收入',
            交易对方: '四川链动万商科技有限公司',
            商品名称: '提现',
            '金额（元）': '1280.00',
            '收/支': '收入',
          },
        },
        {
          fields: {
            交易创建时间: '2026-11-27 13:45:00',
            类型: '投资理财',
            交易对方: '网商银行',
            商品名称: '转入余利宝',
            '金额（元）': '500.00',
            '收/支': '不计收支',
          },
        },
      ],
      'alipay',
    )

    expect(table.rows[0]?.[4]).toMatchObject({ text: '+1,280.00', tone: 'in' })
    expect(table.rows[1]?.[4]).toMatchObject({ text: '—', tone: 'even', sub: '不计收支' })
  })

  it('认不出表头时退回前五列原文', () => {
    const table = buildPreviewTable(
      [{ fields: { A: '1', B: '2', C: '3', D: '4', E: '5', F: '6' } }],
      null,
    )

    expect(table.columns.map((column) => column.label)).toEqual(['A', 'B', 'C', 'D', 'E'])
    expect(table.rows[0]?.map((cell) => cell.text)).toEqual(['1', '2', '3', '4', '5'])
  })
})
