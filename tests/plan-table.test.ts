import { describe, expect, it } from 'vitest'

import { PLAN_GROUPS, PLAN_TABLE, planTotals } from '../src/license/plan'

/* 对照表是用户唯一能看全「基础版给了什么、高级版多什么」的地方，
   所以这里钉的是结构不变量，不是某一行文案。 */

describe('功能对照表', () => {
  it('每个 key 只出现一次', () => {
    const keys = PLAN_TABLE.map((row) => row.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('每一行都归到了某个分组里，没有漏网的', () => {
    const grouped = PLAN_GROUPS.flatMap((group) => group.rows)
    for (const row of PLAN_TABLE) {
      expect(grouped, `「${row.key}」不在任何分组里`).toContain(row.key)
    }
  })

  it('分组不重复收录同一行', () => {
    const grouped = PLAN_GROUPS.flatMap((group) => group.rows)
    expect(new Set(grouped).size).toBe(grouped.length)
  })

  it('高级版必须包含基础版的每一样——不能比基础版少', () => {
    for (const row of PLAN_TABLE) {
      if (row.free === 'yes') {
        expect(row.pro, `「${row.key}」基础版有、高级版没有`).toBe('yes')
      }
    }
  })

  it('合计按列数，且「部分」两边都不算', () => {
    const totals = planTotals()
    const free = PLAN_TABLE.filter((row) => row.free === 'yes').length
    const pro = PLAN_TABLE.filter((row) => row.pro === 'yes').length
    expect(totals).toEqual({ free, pro })
    expect(totals.pro).toBeGreaterThanOrEqual(totals.free)
  })

  it('表格要够全：少于 30 行就是漏了功能，不是删繁就简', () => {
    expect(PLAN_TABLE.length).toBeGreaterThanOrEqual(30)
    expect(PLAN_GROUPS.length).toBeGreaterThanOrEqual(6)
  })

  it('「部分」的项目两边都不计入——它们是「有但有边」，不是白给也不是全锁', () => {
    const partial = PLAN_TABLE.filter((row) => row.free === 'part')
    expect(partial.length).toBeGreaterThan(0)
    for (const row of partial) {
      expect(row.pro).toBe('yes')
    }
  })
})
