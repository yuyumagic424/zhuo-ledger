import { describe, expect, it } from 'vitest'

import { GenericParser } from '../src/core/ingest/generic'

const CSV = [
  '订单编号,发生时刻,交易款,收付标志,收款单位',
  'A001,2026-11-01 12:00,18.00,支出,瑞幸咖啡',
  'A002,2026-11-02 09:30,5.00,支出,上海地铁',
].join('\n')

function input(overrides?: Record<string, string>) {
  return {
    fileName: 'odd-columns.csv',
    bytes: new TextEncoder().encode(CSV),
    ...(overrides === undefined ? {} : { columnOverrides: overrides }),
  }
}

describe('GenericParser 列覆盖', () => {
  it('别名表认不出金额列时，默认解析不出记录', async () => {
    const result = await new GenericParser().parse(input(), 'b1')
    // 「实付金额」不在别名表里，金额列缺失 → 0 条有效记录
    expect(result.records).toHaveLength(0)
  })

  it('用户指定金额列后能正常解析', async () => {
    const result = await new GenericParser().parse(
      input({
        '交易时间': '发生时刻',
        '金额(元)': '交易款',
        '收/支': '收付标志',
        '交易对方': '收款单位',
      }),
      'b1',
    )
    expect(result.records).toHaveLength(2)
    expect(result.records[0]?.fields['交易时间']).toBe('2026-11-01 12:00')
    expect(result.records[0]?.fields['金额(元)']).toBe('18.00')
    expect(result.records[0]?.fields['交易对方']).toBe('瑞幸咖啡')
  })

  it('覆盖不存在的列名不会让解析器崩', async () => {
    const result = await new GenericParser().parse(
      input({ '金额(元)': '根本没有这一列' }),
      'b1',
    )
    expect(result.records).toHaveLength(0)
  })
})
