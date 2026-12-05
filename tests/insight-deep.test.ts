import { describe, expect, it } from 'vitest'

import { analyzeDeep } from '../src/core/insight/deep'

import type { Entry, FlowType } from '../src/core/model/types'

const NOW = '2026-03-10'

let seq = 0

function entry(
  date: string,
  amountCents: number,
  flowType: FlowType,
  merchant = '星巴克',
  categoryId = 'cat_food',
): Entry {
  seq += 1
  return {
    id: `e_${seq}`,
    batchId: 'b1',
    date,
    occurredAt: `${date}T12:00:00+08:00`,
    amountCents,
    direction: flowType === 'income' || flowType === 'refund' ? 'in' : 'out',
    flowType,
    merchant,
    merchantKey: merchant,
    categoryId,
    tags: [],
    fromAccountId: 'external',
    accountOrigin: 'fallback',
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: seq },
    externalId: null,
    fingerprint: `fp_${seq}`,
    dedupKey: '',
    createdAt: NOW,
    updatedAt: NOW,
  }
}

// ============================================================
// 本月预测
// ============================================================

describe('本月预测', () => {
  it('按已过天数外推到月底：10 天花了 1510 元，全月约 4681 元', () => {
    // 3 月 31 天。3-02 到 3-08 五笔 300 + 一笔 60 = 1560，退 50 → 净 1510
    const entries: Entry[] = [
      entry('2026-03-02', 30_000, 'expense'),
      entry('2026-03-03', 30_000, 'expense'),
      entry('2026-03-04', 30_000, 'expense'),
      entry('2026-03-05', 30_000, 'expense'),
      entry('2026-03-06', 30_000, 'expense'),
      entry('2026-03-07', 6_000, 'expense'),
      entry('2026-03-08', 5_000, 'refund'),
    ]

    const deep = analyzeDeep(entries, { now: NOW })
    const forecast = deep.forecast
    expect(forecast).not.toBeNull()
    expect(forecast?.month).toBe('2026-03')
    expect(forecast?.daysInMonth).toBe(31)
    expect(forecast?.daysElapsed).toBe(10)
    expect(forecast?.spentCents).toBe(151_000)
    // 151000 / 10 * 31
    expect(forecast?.projectedCents).toBe(468_100)
    expect(forecast?.remainingDays).toBe(21)
  })

  it('一号当天不把外推算成零：已过一天就按一天算', () => {
    const deep = analyzeDeep([entry('2026-04-01', 12_000, 'expense')], { now: '2026-04-01' })
    expect(deep.forecast?.daysElapsed).toBe(1)
    expect(deep.forecast?.projectedCents).toBe(360_000)
  })

  it('当月一笔没花时预测为零，不除零', () => {
    const deep = analyzeDeep([entry('2026-02-10', 9_900, 'expense')], { now: NOW })
    expect(deep.forecast?.spentCents).toBe(0)
    expect(deep.forecast?.projectedCents).toBe(0)
  })

  it('近三个月取完整月的净支出中位数，当月不掺进来', () => {
    const entries: Entry[] = [
      entry('2025-12-15', 5_000, 'expense'),
      entry('2026-01-15', 10_000, 'expense'),
      entry('2026-02-15', 30_000, 'expense'),
      entry('2026-03-05', 20_000, 'expense'),
    ]
    const deep = analyzeDeep(entries, { now: NOW })
    // 12 月 50、1 月 100、2 月 300，中位数 100；3 月的 200 不算
    expect(deep.forecast?.recentMedianCents).toBe(10_000)
  })

  it('一个月记录都没有时不编造中位数', () => {
    const deep = analyzeDeep([entry('2026-03-05', 20_000, 'expense')], { now: NOW })
    expect(deep.forecast?.recentMedianCents).toBeUndefined()
  })
})

// ============================================================
// 金额结构
// ============================================================

describe('金额结构', () => {
  it('按四档数笔数，并给出中位数、均值与最大一笔的占比', () => {
    // 5 元 / 30 元 / 70 元 / 150 元，正好一档一笔
    const entries: Entry[] = [
      entry('2026-03-02', 500, 'expense'),
      entry('2026-03-03', 3_000, 'expense'),
      entry('2026-03-04', 7_000, 'expense'),
      entry('2026-03-05', 15_000, 'expense'),
    ]
    const structure = analyzeDeep(entries, { now: NOW }).structure
    expect(structure.count).toBe(4)
    // 四档：<20、20-50、50-100、100+
    expect(structure.buckets).toEqual([1, 1, 1, 1])
    expect(structure.medianCents).toBe(5_000)
    expect(structure.meanCents).toBe(6_375)
    expect(structure.largestShare).toBeCloseTo(0.5882, 4)
  })

  it('中位数低于均值说明右偏：少数大额把均值拉起来了', () => {
    const entries: Entry[] = [
      entry('2026-03-02', 1_000, 'expense'),
      entry('2026-03-03', 1_000, 'expense'),
      entry('2026-03-04', 1_000, 'expense'),
      entry('2026-03-05', 50_000, 'expense'),
    ]
    const structure = analyzeDeep(entries, { now: NOW }).structure
    expect(structure.medianCents).toBe(1_000)
    expect(structure.medianCents).toBeLessThan(structure.meanCents)
  })

  it('退款不算一笔支出，不参与分档', () => {
    const entries: Entry[] = [
      entry('2026-03-02', 1_000, 'expense'),
      entry('2026-03-03', 800, 'refund'),
    ]
    const structure = analyzeDeep(entries, { now: NOW }).structure
    expect(structure.count).toBe(1)
    expect(structure.buckets).toEqual([1, 0, 0, 0])
  })

  it('一笔都没有时全为零，不除零', () => {
    const structure = analyzeDeep([], { now: NOW }).structure
    expect(structure.count).toBe(0)
    expect(structure.medianCents).toBe(0)
    expect(structure.meanCents).toBe(0)
    expect(structure.largestShare).toBe(0)
  })
})

// ============================================================
// 周内节律 / 发薪日前后
// ============================================================

describe('周内节律', () => {
  it('按周一到周日七格合计，高峰落在周六', () => {
    const entries: Entry[] = [
      entry('2026-03-02', 10_000, 'expense'), // 周一
      entry('2026-03-03', 20_000, 'expense'), // 周二
      entry('2026-03-07', 30_000, 'expense'), // 周六
    ]
    const rhythm = analyzeDeep(entries, { now: NOW }).rhythm
    expect(rhythm.byWeekday).toEqual([10_000, 20_000, 0, 0, 0, 30_000, 0])
    expect(rhythm.peakWeekday).toBe(5)
  })

  it('退款从当天的支出里冲掉', () => {
    const entries: Entry[] = [
      entry('2026-03-02', 10_000, 'expense'),
      entry('2026-03-02', 4_000, 'refund'),
    ]
    const rhythm = analyzeDeep(entries, { now: NOW }).rhythm
    expect(rhythm.byWeekday[0]).toBe(6_000)
  })

  it('某天退款比支出多时按 0 记，不出现负数', () => {
    const entries: Entry[] = [
      entry('2026-03-02', 4_000, 'expense'),
      entry('2026-03-02', 10_000, 'refund'),
    ]
    const rhythm = analyzeDeep(entries, { now: NOW }).rhythm
    expect(rhythm.byWeekday[0]).toBe(0)
  })
})

describe('发薪日前后', () => {
  it('给了发薪日就按它切成两段，日均只算到今天为止', () => {
    const entries: Entry[] = [
      entry('2026-03-05', 900, 'expense'), // 发薪前
      entry('2026-03-15', 3_200, 'expense'), // 发薪后
    ]
    // now = 03-25：发薪前 1..9 共 9 天，发薪后 10..25 共 16 天
    const rhythm = analyzeDeep(entries, { now: '2026-03-25', payday: 10 }).rhythm
    expect(rhythm.payday).toBe(10)
    expect(rhythm.before).toEqual({ days: 9, cents: 900, perDayCents: 100 })
    expect(rhythm.after).toEqual({ days: 16, cents: 3_200, perDayCents: 200 })
  })

  it('没给发薪日时从收入记录里推：连续三个月同一天有收入', () => {
    const entries: Entry[] = [
      entry('2026-01-10', 800_000, 'income', '公司', 'cat_income_salary'),
      entry('2026-02-10', 800_000, 'income', '公司', 'cat_income_salary'),
      entry('2026-03-10', 800_000, 'income', '公司', 'cat_income_salary'),
    ]
    const rhythm = analyzeDeep(entries, { now: '2026-03-25' }).rhythm
    expect(rhythm.payday).toBe(10)
  })

  it('收入只出现过一个月时不猜发薪日，整块留空', () => {
    const entries: Entry[] = [
      entry('2026-03-10', 800_000, 'income', '公司', 'cat_income_salary'),
    ]
    const rhythm = analyzeDeep(entries, { now: '2026-03-25' }).rhythm
    expect(rhythm.payday).toBeUndefined()
    expect(rhythm.before).toBeUndefined()
    expect(rhythm.after).toBeUndefined()
  })
})

// ============================================================
// 商户深度
// ============================================================

describe('商户深度', () => {
  it('给出笔数、均价、复购间隔，并与上月比笔数', () => {
    const entries: Entry[] = [
      // 2 月：星巴克 2 笔
      entry('2026-02-10', 10_000, 'expense', '星巴克'),
      entry('2026-02-20', 10_000, 'expense', '星巴克'),
      // 3 月：星巴克 3 笔，间隔 4 天与 4 天
      entry('2026-03-02', 10_000, 'expense', '星巴克'),
      entry('2026-03-06', 20_000, 'expense', '星巴克'),
      entry('2026-03-10', 30_000, 'expense', '星巴克'),
      // 3 月：盒马 1 笔，上月没有
      entry('2026-03-04', 50_000, 'expense', '盒马鲜生', 'cat_daily'),
    ]
    const list = analyzeDeep(entries, { now: NOW }).merchantDepth
    expect(list).toHaveLength(2)

    const starbucks = list.find((item) => item.merchantKey === '星巴克')
    expect(starbucks?.count).toBe(3)
    expect(starbucks?.totalCents).toBe(60_000)
    expect(starbucks?.avgCents).toBe(20_000)
    expect(starbucks?.medianGapDays).toBe(4)
    expect(starbucks?.previousCount).toBe(2)
    expect(starbucks?.trend).toBe('up')
  })

  it('上月没出现过记为新增，只有一笔时没有复购间隔', () => {
    const entries: Entry[] = [entry('2026-03-04', 50_000, 'expense', '盒马鲜生', 'cat_daily')]
    const item = analyzeDeep(entries, { now: NOW }).merchantDepth[0]
    expect(item?.trend).toBe('new')
    expect(item?.medianGapDays).toBeNull()
  })

  it('按净额从高到低排，退款不会让某家消失', () => {
    const entries: Entry[] = [
      entry('2026-03-02', 10_000, 'expense', '甲'),
      entry('2026-03-03', 30_000, 'expense', '乙'),
      entry('2026-03-04', 1_000, 'refund', '乙'),
    ]
    const list = analyzeDeep(entries, { now: NOW }).merchantDepth
    expect(list.map((item) => item.merchantKey)).toEqual(['乙', '甲'])
    expect(list[0]?.totalCents).toBe(29_000)
  })
})

// ============================================================
// 消费集中度
// ============================================================

describe('消费集中度', () => {
  it('前 10% 商户吃掉六成支出，最大一家也是六成', () => {
    // 5 家：甲 6000，其余四家各 1000
    const entries: Entry[] = [
      entry('2026-03-02', 60_000, 'expense', '甲'),
      entry('2026-03-03', 10_000, 'expense', '乙'),
      entry('2026-03-04', 10_000, 'expense', '丙'),
      entry('2026-03-05', 10_000, 'expense', '丁'),
      entry('2026-03-06', 10_000, 'expense', '戊'),
    ]
    const conc = analyzeDeep(entries, { now: NOW }).concentration
    expect(conc.merchantCount).toBe(5)
    expect(conc.topCount).toBe(1)
    expect(conc.topShare).toBeCloseTo(0.6, 4)
    expect(conc.largestShare).toBeCloseTo(0.6, 4)
    // 0.6² + 4 × 0.1² = 0.40
    expect(conc.hhi).toBeCloseTo(0.4, 4)
  })

  it('平均分散时前 10% 的占比也接近平均值', () => {
    const entries: Entry[] = Array.from({ length: 10 }, (_, index) =>
      entry(`2026-03-${String(index + 2).padStart(2, '0')}`, 10_000, 'expense', `店${index}`),
    )
    const conc = analyzeDeep(entries, { now: NOW }).concentration
    expect(conc.merchantCount).toBe(10)
    expect(conc.topCount).toBe(1)
    expect(conc.topShare).toBeCloseTo(0.1, 4)
  })

  it('一笔都没有时全为零', () => {
    const conc = analyzeDeep([], { now: NOW }).concentration
    expect(conc.merchantCount).toBe(0)
    expect(conc.topShare).toBe(0)
    expect(conc.hhi).toBe(0)
  })
})

// ============================================================
// 报销账龄
// ============================================================

describe('报销账龄', () => {
  it('只数待报销的，按七天 / 三十天 / 更久分三桶', () => {
    const pending: Entry[] = [
      { ...entry('2026-03-09', 10_000, 'expense'), reimbursement: 'pending' },
      { ...entry('2026-02-20', 20_000, 'expense'), reimbursement: 'pending' },
      { ...entry('2026-01-15', 30_000, 'expense'), reimbursement: 'pending' },
    ]
    const done: Entry = { ...entry('2026-03-01', 99_000, 'expense'), reimbursement: 'done' }
    const aging = analyzeDeep([...pending, done], { now: NOW }).aging

    expect(aging.count).toBe(3)
    expect(aging.totalCents).toBe(60_000)
    expect(aging.oldestDays).toBe(54)
    expect(aging.buckets.map((bucket) => bucket.cents)).toEqual([10_000, 20_000, 30_000])
  })

  it('没有待报销时整块是空的，不显示 0 天', () => {
    const aging = analyzeDeep([entry('2026-03-01', 10_000, 'expense')], { now: NOW }).aging
    expect(aging.count).toBe(0)
    expect(aging.totalCents).toBe(0)
    expect(aging.oldestDays).toBe(0)
  })
})

// ============================================================
// 日历热力图
// ============================================================

describe('日历热力图', () => {
  it('固定给最近 371 天，没花钱的日子也在里面记 0', () => {
    const entries: Entry[] = [entry('2026-03-02', 10_000, 'expense')]
    const heat = analyzeDeep(entries, { now: NOW }).heatmap
    expect(heat.cells).toHaveLength(371)
    expect(heat.to).toBe('2026-03-10')
    expect(heat.from).toBe('2025-03-05')

    const target = heat.cells.find((cell) => cell.date === '2026-03-02')
    expect(target?.cents).toBe(10_000)
    expect(heat.cells.find((cell) => cell.date === '2026-03-03')?.cents).toBe(0)
  })

  it('退款比支出多的一天记 0，不出现负色块', () => {
    const entries: Entry[] = [
      entry('2026-03-02', 1_000, 'expense'),
      entry('2026-03-02', 3_000, 'refund'),
    ]
    const heat = analyzeDeep(entries, { now: NOW }).heatmap
    expect(heat.cells.find((cell) => cell.date === '2026-03-02')?.cents).toBe(0)
  })
})

// ============================================================
// 分类漂移（同比）
// ============================================================

describe('分类漂移', () => {
  const RANGE = { from: '2026-03-01', to: '2026-03-31' }

  it('同一区间与去年同期比，给出涨跌比例', () => {
    const entries: Entry[] = [
      // 今年 3 月：餐饮 600，交通 100
      entry('2026-03-02', 60_000, 'expense', '星巴克', 'cat_food'),
      entry('2026-03-03', 10_000, 'expense', '地铁', 'cat_transport'),
      // 去年 3 月：餐饮 400，交通 200
      entry('2025-03-02', 40_000, 'expense', '星巴克', 'cat_food'),
      entry('2025-03-03', 20_000, 'expense', '地铁', 'cat_transport'),
    ]
    const drift = analyzeDeep(entries, { now: NOW, ...RANGE }).drift
    const food = drift.find((item) => item.categoryId === 'cat_food')
    const transport = drift.find((item) => item.categoryId === 'cat_transport')

    expect(food?.nowCents).toBe(60_000)
    expect(food?.beforeCents).toBe(40_000)
    expect(food?.ratio).toBeCloseTo(0.5, 4)

    expect(transport?.nowCents).toBe(10_000)
    expect(transport?.beforeCents).toBe(20_000)
    expect(transport?.ratio).toBeCloseTo(-0.5, 4)
  })

  it('去年没有的分类记为新增，不给百分比', () => {
    const entries: Entry[] = [
      entry('2026-03-02', 60_000, 'expense', '星巴克', 'cat_food'),
      entry('2025-03-02', 40_000, 'expense', '星巴克', 'cat_food'),
      entry('2026-03-05', 5_000, 'expense', '药店', 'cat_medical'),
    ]
    const drift = analyzeDeep(entries, { now: NOW, ...RANGE }).drift
    const medical = drift.find((item) => item.categoryId === 'cat_medical')
    expect(medical?.nowCents).toBe(5_000)
    expect(medical?.beforeCents).toBe(0)
    expect(medical?.ratio).toBeNull()
  })

  it('去年同期一条记录都没有时整块不给，不拿零去比', () => {
    const entries: Entry[] = [entry('2026-03-02', 60_000, 'expense', '星巴克', 'cat_food')]
    expect(analyzeDeep(entries, { now: NOW, ...RANGE }).drift).toEqual([])
  })

  it('没给区间就不做同比——没有区间就没有「同期」这回事', () => {
    const entries: Entry[] = [
      entry('2026-03-02', 60_000, 'expense', '星巴克', 'cat_food'),
      entry('2025-03-02', 40_000, 'expense', '星巴克', 'cat_food'),
    ]
    expect(analyzeDeep(entries, { now: NOW }).drift).toEqual([])
  })
})

// ============================================================
// 高级版的额外异常：基础版 4 类，这里再加 6 类
// ============================================================

function kinds(entries: Entry[], opts: Parameters<typeof analyzeDeep>[1] = {}): string[] {
  return analyzeDeep(entries, { now: NOW, ...opts }).extraAnomalies.map((item) => item.kind)
}

describe('额外异常', () => {
  it('商户均价较上月大涨，且本月花得够多才提示', () => {
    const entries: Entry[] = [
      // 上月 2 笔，均价 20
      entry('2026-02-05', 2_000, 'expense', '星巴克'),
      entry('2026-02-15', 2_000, 'expense', '星巴克'),
      // 本月 4 笔，均价 50，合计 200
      entry('2026-03-02', 5_000, 'expense', '星巴克'),
      entry('2026-03-05', 5_000, 'expense', '星巴克'),
      entry('2026-03-08', 5_000, 'expense', '星巴克'),
      entry('2026-03-09', 5_000, 'expense', '星巴克'),
    ]
    expect(kinds(entries)).toContain('merchant_spike')
  })

  it('周末占掉大半支出时提示', () => {
    const entries: Entry[] = [
      entry('2026-03-07', 70_000, 'expense', '商场'), // 周六
      entry('2026-03-03', 30_000, 'expense', '超市'), // 周二
    ]
    expect(kinds(entries)).toContain('weekend_heavy')
  })

  it('报销垫了超过三十天时提示', () => {
    const entries: Entry[] = [
      { ...entry('2026-02-01', 50_000, 'expense', '酒店'), reimbursement: 'pending' },
      entry('2026-03-02', 10_000, 'expense', '超市'),
    ]
    expect(kinds(entries)).toContain('reimbursement_overdue')
  })

  it('同一天记了八笔以上时提示', () => {
    const entries: Entry[] = Array.from({ length: 8 }, (_, index) =>
      entry('2026-03-02', 1_000 + index, 'expense', `店${index}`),
    )
    expect(kinds(entries)).toContain('same_day_burst')
  })

  it('小额高频占了多数笔数、且总额过三百时提示', () => {
    const entries: Entry[] = Array.from({ length: 20 }, (_, index) =>
      entry(`2026-03-${String(index + 1).padStart(2, '0')}`, 1_500, 'expense', `档口${index}`),
    )
    expect(kinds(entries)).toContain('small_frequent')
  })

  it('发薪日当天花掉月日均三倍时提示', () => {
    const entries: Entry[] = [
      entry('2026-03-10', 50_000, 'expense', '商场'),
      entry('2026-03-12', 10_000, 'expense', '超市'),
    ]
    // now = 03-20，本月 600 元 / 20 天 = 日均 30 元；发薪日当天 500 元
    expect(kinds(entries, { now: '2026-03-20', payday: 10 })).toContain('payday_splurge')
  })

  it('什么都不突出时一条都不给，不硬凑', () => {
    const entries: Entry[] = [
      entry('2026-03-03', 3_000, 'expense', '早餐'),
      entry('2026-03-04', 4_000, 'expense', '午餐'),
    ]
    expect(kinds(entries)).toEqual([])
  })
})
