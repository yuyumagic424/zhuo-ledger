import { describe, expect, it } from 'vitest'

import { percentShares } from '../src/core/chart/percent'

describe('percentShares', () => {
  it('凑成整 100，不会出现 101%', () => {
    // 245.75 / 1.50 / 12.75：各自四舍五入是 95 + 1 + 5 = 101
    expect(percentShares([24575, 150, 1275])).toEqual([94, 1, 5])
  })

  it('三项平分时把余数给第一个', () => {
    expect(percentShares([1, 1, 1])).toEqual([34, 33, 33])
  })

  it('全是 0 时全给 0，不除零', () => {
    expect(percentShares([0, 0, 0])).toEqual([0, 0, 0])
  })

  it('忽略负数——图例只画正数那几段', () => {
    expect(percentShares([2, -1, 2])).toEqual([50, 0, 50])
  })
})
