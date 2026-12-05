import { describe, expect, it } from 'vitest'

import { applyColumnOverrides, findHeader } from '../src/core/ingest/columns'
import type { AliasMap } from '../src/core/ingest/columns'

const ALIASES: AliasMap = {
  交易时间: ['交易时间', '下单时间'],
  '金额(元)': ['金额', '金额(元)'],
  '收/支': ['收/支', '方向'],
  交易对方: ['交易对方', '商家'],
}

describe('applyColumnOverrides', () => {
  it('按列名覆盖目标字段，列名比较忽略全角空格与大小写以外的格式', () => {
    const columns = new Map<string, number>()
    applyColumnOverrides(['下单时间', '交易款', '方向', '商家'], columns, {
      '金额(元)': '交易款',
      交易对方: '商家',
    })
    expect(columns.get('金额(元)')).toBe(1)
    expect(columns.get('交易对方')).toBe(3)
  })

  it('空值表示取消该字段', () => {
    const columns = new Map([['收/支', 2]])
    applyColumnOverrides(['时间', '金额', '方向'], columns, { '收/支': '' })
    expect(columns.has('收/支')).toBe(false)
  })

  it('找不到列名时保持原映射', () => {
    const columns = new Map([['金额(元)', 1]])
    applyColumnOverrides(['时间', '金额'], columns, { '金额(元)': '不存在的列' })
    expect(columns.get('金额(元)')).toBe(1)
  })
})

describe('findHeader with overrides', () => {
  it('别名表认不出的列，靠用户覆盖后能过 required 检查', () => {
    const rows = [
      ['订单编号', '下单时间', '交易款', '方向', '商家'],
      ['1', '2026-11-01 12:00', '18.00', '支出', '瑞幸'],
    ]

    const without = findHeader(rows, ALIASES, ['交易时间', '金额(元)'])
    expect(without).toBeNull()

    const withOverride = findHeader(rows, ALIASES, ['交易时间', '金额(元)'], 40, {
      '金额(元)': '交易款',
    })
    expect(withOverride).not.toBeNull()
    expect(withOverride?.columns.get('金额(元)')).toBe(2)
  })
})
