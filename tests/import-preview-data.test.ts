/**
 * src/ui/import-preview-data.ts：预览前的数据准备。
 *
 * 用户在确认导入前要能翻完整份账单；只留前五行会让后面几百行变成盲区。
 */

import { describe, expect, it } from 'vitest'

import { previewOf, formatBytes } from '../src/ui/import-preview-data'

const CSV = [
  '支付宝交易记录明细查询',
  '账号:[test@example.com]',
  '交易号,交易创建时间,交易对方,商品名称,金额（元）,收/支,交易状态',
  ...Array.from({ length: 8 }, (_, index) => {
    const n = index + 1
    const day = String(20 + n).padStart(2, '0')
    return `T${n},2026-11-${day} 10:0${index}:00,商户${n},商品${n},${n * 10}.00,支出,交易成功`
  }),
].join('\n')

describe('previewOf', () => {
  it('保留整份账单的行，不只前五行', async () => {
    const info = await previewOf({
      name: '支付宝账单.csv',
      bytes: new TextEncoder().encode(CSV),
    })

    expect(info.guessed).toBe('alipay')
    expect(info.rows).toHaveLength(8)
    expect(info.rows[7]?.fields['交易对方']).toBe('商户8')
    expect(info.rows[7]?.fields['金额（元）']).toBe('80.00')
  })

  it('表头在第 21 行的通用账单，列映射拿到真正的表头', async () => {
    const generic = [
      ...Array.from({ length: 20 }, (_, index) => `说明行 ${index + 1}`),
      '交易时间,交易类型,商户名称,说明,实付金额,收/支',
      '2026-11-29 20:41,外卖,美团外卖,套餐,49.90,支出',
    ].join('\n')

    const info = await previewOf({
      name: '小店账单.csv',
      bytes: new TextEncoder().encode(generic),
    })

    expect(info.guessed).toBe('generic')
    expect(info.headers).toEqual(['交易时间', '交易类型', '商户名称', '说明', '实付金额', '收/支'])
    expect(info.rows).toHaveLength(1)
  })
})

describe('formatBytes', () => {
  it('按 B / KB / MB 取短格式', () => {
    expect(formatBytes(900)).toBe('900 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(1_500_000)).toBe('1.43 MB')
  })
})
