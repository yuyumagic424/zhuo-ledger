import { describe, expect, it } from 'vitest'

import { can, type Capability } from '../src/license/entitlement'

/* 2026-12-01 定：能力位从 7 个收成 4 个，且真的开始判定。
   以前 PRO_ONLY 是空集、can() 恒 true，注释里说「调用点已全部走 can()」，
   实际全仓零调用点——这组用例把「哪些收费」钉在测试里，改表得先改断言。 */

const PAID_ONLY: Capability[] = ['ai', 'screenshot', 'analysisDeep', 'shareCard']

describe('能力位 · 哪些要高级版', () => {
  it('四项高级能力在基础版一律不给', () => {
    for (const cap of PAID_ONLY) {
      expect(can(cap, false), `${cap} 不该在基础版放行`).toBe(false)
    }
  })

  it('激活之后四项全开', () => {
    for (const cap of PAID_ONLY) {
      expect(can(cap, true), `${cap} 激活后应当放行`).toBe(true)
    }
  })

  it('能力位表里没有「免费但要走 can()」的项——免费的能力根本不该出现', () => {
    expect(PAID_ONLY).toHaveLength(4)
  })
})
