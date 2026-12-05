import { describe, expect, it } from 'vitest'

import {
  allCollapsed,
  allExpanded,
  parseCollapsed,
  serializeCollapsed,
  setAllCollapsed,
  toggleMonth,
} from '../src/ui/fold'

const MONTHS = ['2026-11', '2026-10', '2026-09']

describe('toggleMonth', () => {
  it('收起的月份再点一次会展开', () => {
    expect(toggleMonth(['2026-09'], '2026-09')).toEqual([])
  })

  it('展开的月份点一次会收起，并排在已有项后面', () => {
    expect(toggleMonth(['2026-09'], '2026-11')).toEqual(['2026-09', '2026-11'])
  })

  it('不改入参：视图里的旧集合还要用来判断按钮置灰', () => {
    const before = ['2026-09']
    toggleMonth(before, '2026-11')
    expect(before).toEqual(['2026-09'])
  })

  it('重复收起同一个月份不会出现两条', () => {
    expect(toggleMonth(['2026-09', '2026-09'], '2026-09')).toEqual([])
  })
})

describe('setAllCollapsed', () => {
  it('全部收起：集合等于当前所有月份', () => {
    expect(setAllCollapsed(MONTHS, true)).toEqual(MONTHS)
  })

  it('全部展开：集合清空', () => {
    expect(setAllCollapsed(MONTHS, false)).toEqual([])
  })

  it('没有月份时两种操作都得到空集合', () => {
    expect(setAllCollapsed([], true)).toEqual([])
    expect(setAllCollapsed([], false)).toEqual([])
  })
})

describe('allExpanded / allCollapsed', () => {
  it('一个都没收起 → 全展开', () => {
    expect(allExpanded(MONTHS, [])).toBe(true)
    expect(allCollapsed(MONTHS, [])).toBe(false)
  })

  it('收起一个月 → 既不是全展开也不是全收起', () => {
    expect(allExpanded(MONTHS, ['2026-10'])).toBe(false)
    expect(allCollapsed(MONTHS, ['2026-10'])).toBe(false)
  })

  it('三个月全收起 → 全收起', () => {
    expect(allCollapsed(MONTHS, MONTHS)).toBe(true)
    expect(allExpanded(MONTHS, MONTHS)).toBe(false)
  })

  it('没有月份时不显示「全部收起」', () => {
    expect(allCollapsed([], [])).toBe(false)
    expect(allExpanded([], [])).toBe(true)
  })

  it('集合里混着已经不存在的月份，不影响判断', () => {
    expect(allExpanded(MONTHS, ['2025-01'])).toBe(true)
  })
})

describe('parseCollapsed', () => {
  it('正常读回当前账本里的月份', () => {
    expect(parseCollapsed('["2026-11","2026-09"]', MONTHS)).toEqual(['2026-11', '2026-09'])
  })

  it('没存过返回空', () => {
    expect(parseCollapsed(null, MONTHS)).toEqual([])
  })

  it('坏 JSON 不抛错，当作没存过', () => {
    expect(parseCollapsed('{oops', MONTHS)).toEqual([])
  })

  it('不是数组当作没存过', () => {
    expect(parseCollapsed('{"2026-11":true}', MONTHS)).toEqual([])
  })

  it('丢掉账本里已经没有的月份，并且去重', () => {
    expect(parseCollapsed('["2026-11","2024-01","2026-11"]', MONTHS)).toEqual(['2026-11'])
  })

  it('数组里混了非字符串也丢掉，不整份作废', () => {
    expect(parseCollapsed('["2026-10",3,null]', MONTHS)).toEqual(['2026-10'])
  })
})

describe('serializeCollapsed', () => {
  it('去重后写回', () => {
    expect(JSON.parse(serializeCollapsed(['2026-11', '2026-11', '2026-09']))).toEqual([
      '2026-11',
      '2026-09',
    ])
  })

  it('空集合写成空数组', () => {
    expect(serializeCollapsed([])).toBe('[]')
  })
})
