import { describe, expect, it } from 'vitest'

import { highlightRanges } from '../src/ui/highlight'

describe('highlightRanges', () => {
  it('中文按字命中', () => {
    expect(highlightRanges('拼多多', '拼')).toEqual([{ start: 0, end: 1 }])
  })

  it('多字关键词整体标亮', () => {
    expect(highlightRanges('拼多多平台商户', '平台')).toEqual([{ start: 3, end: 5 }])
  })

  it('不区分大小写，位置按原文算', () => {
    expect(highlightRanges('PDD拼多多', 'pdd')).toEqual([{ start: 0, end: 3 }])
  })

  it('同一段文字里出现多次时每处都亮', () => {
    expect(highlightRanges('咖啡咖啡', '咖啡')).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ])
  })

  it('空关键词什么都不亮', () => {
    expect(highlightRanges('拼多多', '')).toEqual([])
    expect(highlightRanges('拼多多', '   ')).toEqual([])
  })

  it('没命中返回空', () => {
    expect(highlightRanges('拼多多', '瑞幸')).toEqual([])
  })

  it('关键词比原文长时返回空', () => {
    expect(highlightRanges('拼', '拼多多')).toEqual([])
  })

  it('前后有空白的关键词先裁掉再找', () => {
    expect(highlightRanges('清岗涧卫生室', ' 卫生 ')).toEqual([{ start: 3, end: 5 }])
  })
})
