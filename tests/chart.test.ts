/**
 * 图表：模型只「点」图，数据由本地摘要填。
 *
 * 这两条是铁律，测试锁死它们：
 * 1. `parseChartSpec` 永不抛错——模型吐什么脏东西都不能让对话崩
 * 2. `buildChartPayload` 的数字只能来自 `InsightSummary`，不接受模型给的数值
 */

import { describe, expect, it } from 'vitest'

import { buildChartPayload, CHART_KINDS, guessChartKind, parseChartSpec } from '../src/core/chart'

import type { InsightSummary } from '../src/core/insight'

const CATEGORY_NAMES: Record<string, string> = {
  cat_food: '餐饮',
  cat_transport: '交通',
  cat_shopping: '购物',
  cat_income_salary: '工资',
}

function summary(overrides: Partial<InsightSummary> = {}): InsightSummary {
  return {
    range: { from: '2026-01-01', to: '2026-03-31' },
    entryCount: 100,
    activeDays: 30,
    expenseCents: 500_000,
    refundCents: 10_000,
    incomeCents: 900_000,
    netExpenseCents: 490_000,
    avgDailyCents: 16_333,
    months: [],
    categories: [],
    merchants: [],
    largest: [],
    anomalies: [],
    ...overrides,
  }
}

function month(monthKey: string, netCents: number, count = 10) {
  return {
    month: monthKey,
    expenseCents: netCents,
    refundCents: 0,
    incomeCents: 0,
    netCents,
    count,
  }
}

describe('parseChartSpec', () => {
  it('接受合法 spec', () => {
    const spec = parseChartSpec('{"kind":"months","limit":6,"title":"近半年"}')
    expect(spec).toEqual({ kind: 'months', limit: 6, title: '近半年' })
  })

  it('缺 limit 和 title 也能用', () => {
    expect(parseChartSpec('{"kind":"categories"}')).toEqual({ kind: 'categories' })
  })

  it('剥掉模型误带的 markdown 围栏', () => {
    const raw = '```json\n{"kind":"flow"}\n```'
    expect(parseChartSpec(raw)).toEqual({ kind: 'flow' })
  })

  it('未知 kind 返回 null', () => {
    expect(parseChartSpec('{"kind":"pie3d"}')).toBeNull()
  })

  it('缺 kind 返回 null', () => {
    expect(parseChartSpec('{"limit":6}')).toBeNull()
  })

  it('非法 JSON 返回 null，不抛错', () => {
    expect(parseChartSpec('{kind: months')).toBeNull()
    expect(parseChartSpec('')).toBeNull()
  })

  it('非对象返回 null', () => {
    expect(parseChartSpec('[]')).toBeNull()
    expect(parseChartSpec('null')).toBeNull()
    expect(parseChartSpec('"months"')).toBeNull()
  })

  it('limit 非数字时忽略，不返回 null', () => {
    expect(parseChartSpec('{"kind":"months","limit":"6"}')).toEqual({ kind: 'months' })
  })

  it('limit 越界时夹到合法区间', () => {
    expect(parseChartSpec('{"kind":"months","limit":0}')).toEqual({ kind: 'months', limit: 1 })
    expect(parseChartSpec('{"kind":"months","limit":-5}')).toEqual({ kind: 'months', limit: 1 })
    expect(parseChartSpec('{"kind":"months","limit":999}')).toEqual({ kind: 'months', limit: 12 })
  })

  it('title 不是字符串时丢弃', () => {
    expect(parseChartSpec('{"kind":"flow","title":123}')).toEqual({ kind: 'flow' })
  })

  it('白名单是封闭集合', () => {
    expect([...CHART_KINDS].sort()).toEqual(['categories', 'flow', 'merchants', 'months'])
  })
})

describe('guessChartKind', () => {
  it('问「钱花哪了」配分类图', () => {
    expect(guessChartKind('这个月钱主要花在哪了？')).toBe('categories')
  })

  it('问「哪一类涨得最多」配趋势图，不是分类图', () => {
    expect(guessChartKind('和上个月比，哪一类涨得最多？')).toBe('months')
  })

  it('问商户配商户图', () => {
    expect(guessChartKind('我经常在哪家消费？')).toBe('merchants')
  })

  it('问存钱配收支图', () => {
    expect(guessChartKind('这个月能存下多少钱？')).toBe('flow')
  })

  it('猜不准就返回 null，不乱配图', () => {
    expect(guessChartKind('有哪些固定支出或订阅可以砍掉？')).toBeNull()
    expect(guessChartKind('')).toBeNull()
  })

  it('命中优先级：趋势词先于分类词', () => {
    expect(guessChartKind('每月的分类走势')).toBe('months')
  })
})

describe('buildChartPayload', () => {
  it('categories：过滤 0、按金额降序、取前 N、映射分类名、换算成元', () => {
    const payload = buildChartPayload(
      { kind: 'categories', limit: 2 },
      summary({
        categories: [
          { categoryId: 'cat_food', amountCents: 123_456, count: 9, share: 0.5 },
          { categoryId: 'cat_transport', amountCents: 50_000, count: 4, share: 0.2 },
          { categoryId: 'cat_shopping', amountCents: 0, count: 1, share: 0 },
        ],
      }),
      { categoryNames: CATEGORY_NAMES },
    )

    expect(payload).not.toBeNull()
    expect(payload?.form).toBe('bar-horizontal')
    expect(payload?.labels).toEqual(['餐饮', '交通'])
    expect(payload?.series).toEqual([[1234.56, 500]])
    expect(payload?.unit).toBe('元')
  })

  it('categories 没有正数时返回 null（不画空图）', () => {
    const payload = buildChartPayload(
      { kind: 'categories' },
      summary({
        categories: [{ categoryId: 'cat_food', amountCents: 0, count: 1, share: 0 }],
      }),
      { categoryNames: CATEGORY_NAMES },
    )
    expect(payload).toBeNull()
  })

  it('categories 认不出的分类 id 原样显示，不吞掉数据', () => {
    const payload = buildChartPayload(
      { kind: 'categories' },
      summary({
        categories: [{ categoryId: 'cat_unknown_x', amountCents: 100, count: 1, share: 1 }],
      }),
    )
    expect(payload?.labels).toEqual(['cat_unknown_x'])
  })

  it('months：取最近 N 个月，同年只用「M月」', () => {
    const payload = buildChartPayload(
      { kind: 'months', limit: 3 },
      summary({
        months: [
          month('2026-01', 100_000),
          month('2026-02', 200_000),
          month('2026-03', 300_000),
          month('2026-04', 400_000),
        ],
      }),
    )

    expect(payload?.form).toBe('line')
    expect(payload?.labels).toEqual(['2月', '3月', '4月'])
    expect(payload?.series).toEqual([[2000, 3000, 4000]])
  })

  it('months 跨年时标签带年份，避免两个「3月」', () => {
    const payload = buildChartPayload(
      { kind: 'months' },
      summary({ months: [month('2025-12', 100), month('2026-01', 200)] }),
    )
    expect(payload?.labels).toEqual(['25-12', '26-01'])
  })

  it('months 为空返回 null', () => {
    expect(buildChartPayload({ kind: 'months' }, summary())).toBeNull()
  })

  it('merchants：取前 N，空商户名兜底', () => {
    const payload = buildChartPayload(
      { kind: 'merchants', limit: 2 },
      summary({
        merchants: [
          { merchant: '天豪', merchantKey: '天豪', netCents: 118_000, count: 11 },
          { merchant: '', merchantKey: '', netCents: 50_000, count: 3 },
          { merchant: '杂货铺', merchantKey: '杂货铺', netCents: 10_000, count: 2 },
        ],
      }),
    )

    expect(payload?.form).toBe('bar-horizontal')
    expect(payload?.labels).toEqual(['天豪', '（无对方）'])
    expect(payload?.series).toEqual([[1180, 500]])
  })

  it('merchants 全为非正数时返回 null', () => {
    const payload = buildChartPayload(
      { kind: 'merchants' },
      summary({
        merchants: [{ merchant: '退款店', merchantKey: '退款店', netCents: -100, count: 1 }],
      }),
    )
    expect(payload).toBeNull()
  })

  it('flow：支出/收入/退款三项，退款单列', () => {
    const payload = buildChartPayload(
      { kind: 'flow' },
      summary({ expenseCents: 500_000, refundCents: 10_000, incomeCents: 900_000 }),
    )

    expect(payload?.form).toBe('donut')
    expect(payload?.labels).toEqual(['支出', '收入', '退款'])
    expect(payload?.series).toEqual([[5000, 9000, 100]])
  })

  it('flow 全为 0 时返回 null', () => {
    const payload = buildChartPayload(
      { kind: 'flow' },
      summary({ expenseCents: 0, refundCents: 0, incomeCents: 0 }),
    )
    expect(payload).toBeNull()
  })

  it('spec 里的多余字段不会泄漏进 payload（模型改不了数字）', () => {
    const spec = parseChartSpec('{"kind":"categories","data":[{"label":"餐饮","value":99999}]}')
    const payload = buildChartPayload(
      spec!,
      summary({
        categories: [{ categoryId: 'cat_food', amountCents: 100, count: 1, share: 1 }],
      }),
      { categoryNames: CATEGORY_NAMES },
    )
    expect(payload?.series).toEqual([[1]])
  })

  it('默认 limit：看前 5 条', () => {
    const categories = Array.from({ length: 8 }, (_, index) => ({
      categoryId: `cat_${index}`,
      amountCents: (8 - index) * 100,
      count: 1,
      share: 0.1,
    }))
    const payload = buildChartPayload({ kind: 'categories' }, summary({ categories }))
    expect(payload?.labels).toHaveLength(5)
  })

  it('title 用 spec 给的，没给就用默认标题', () => {
    const withTitle = buildChartPayload(
      { kind: 'flow', title: '钱的流向' },
      summary({ expenseCents: 100 }),
    )
    expect(withTitle?.title).toBe('钱的流向')

    const without = buildChartPayload({ kind: 'flow' }, summary({ expenseCents: 100 }))
    expect(without?.title).toBe('收支构成')
  })
})
