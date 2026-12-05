import { describe, expect, it } from 'vitest'

import { canSubmit, groupOf, tierOf } from '../src/core/review'
import type {
  CanSubmitFn,
  Decision,
  ReviewAction,
  ReviewTier,
  ReviewState,
  SubmitItem,
} from '../src/core/model/types'

// ============================================================
// 测试数据工厂
// ============================================================

function decision(overrides: Partial<Decision> = {}): Decision {
  return {
    txnId: 'txn_1',
    action: 'accept',
    confidence: 0.95,
    origin: 'rule',
    locked: false,
    state: 'pending',
    ...overrides,
  }
}

function item(tier: ReviewTier, state: ReviewState = 'pending', skipped?: boolean): SubmitItem {
  return skipped === undefined ? { tier, state } : { tier, state, skipped }
}

// ============================================================
// tierOf
// ============================================================

describe('tierOf', () => {
  describe('red：冲突最高优先', () => {
    it.each(['accept', 'merge', 'drop', 'unknown'] as const)(
      'action=%s + conflict=true + confidence 0.99 → red',
      (action: ReviewAction) => {
        expect(tierOf(decision({ action, confidence: 0.99, conflict: true }))).toBe('red')
      },
    )

    it('低置信 + conflict → 仍是 red（conflict 先于低置信判定）', () => {
      expect(tierOf(decision({ action: 'accept', confidence: 0.2, conflict: true }))).toBe('red')
    })

    it('unknown + conflict → red（conflict 先于 unknown 判定）', () => {
      expect(tierOf(decision({ action: 'unknown', confidence: 0.99, conflict: true }))).toBe('red')
    })

    it('conflict=false 不触发 red', () => {
      expect(tierOf(decision({ action: 'accept', confidence: 0.95, conflict: false }))).toBe('green')
    })
  })

  describe('orange：merge / drop 无论置信多高都不是 green', () => {
    it('drop + confidence 0.99 → orange（绝不能是 green）', () => {
      const tier = tierOf(decision({ action: 'drop', confidence: 0.99, dropReason: 'refunded' }))
      expect(tier).toBe('orange')
      expect(tier).not.toBe('green')
    })

    it('merge + confidence 0.99 → orange', () => {
      const tier = tierOf(decision({ action: 'merge', confidence: 0.99, mergeGroupId: 'mg_1' }))
      expect(tier).toBe('orange')
      expect(tier).not.toBe('green')
    })

    it('drop + confidence 1 + 无 candidates → 仍是 orange', () => {
      expect(tierOf(decision({ action: 'drop', confidence: 1 }))).toBe('orange')
    })

    it('merge + confidence 1 + 无 candidates → 仍是 orange', () => {
      expect(tierOf(decision({ action: 'merge', confidence: 1 }))).toBe('orange')
    })

    it('merge + 低置信 0.2 → yellow（低置信先于 merge 判定）', () => {
      expect(tierOf(decision({ action: 'merge', confidence: 0.2 }))).toBe('yellow')
    })

    it('drop + 低置信 0.2 → yellow（低置信先于 drop 判定）', () => {
      expect(tierOf(decision({ action: 'drop', confidence: 0.2 }))).toBe('yellow')
    })
  })

  describe('green：仅 accept 高置信且无候选', () => {
    it('accept + 0.95 + 无 candidates（未定义）→ green', () => {
      expect(tierOf(decision({ action: 'accept', confidence: 0.95 }))).toBe('green')
    })

    it('accept + 0.95 + candidates 为空数组 → green', () => {
      expect(tierOf(decision({ action: 'accept', confidence: 0.95, candidates: [] }))).toBe('green')
    })

    it('accept + 恰好 0.9 + 无 candidates → green（>= 0.9 边界）', () => {
      expect(tierOf(decision({ action: 'accept', confidence: 0.9 }))).toBe('green')
    })

    it('accept + 0.95 + 有 candidates → yellow', () => {
      expect(tierOf(decision({ action: 'accept', confidence: 0.95, candidates: ['entry_1'] }))).toBe(
        'yellow',
      )
    })
  })

  describe('yellow：unknown / 低置信 / 其余情形', () => {
    it('unknown + 0.99 → yellow', () => {
      expect(tierOf(decision({ action: 'unknown', confidence: 0.99 }))).toBe('yellow')
    })

    it('accept + 0.6 → yellow', () => {
      expect(tierOf(decision({ action: 'accept', confidence: 0.6 }))).toBe('yellow')
    })

    it('accept + 恰好 0.75 → yellow（< 0.75 才算低置信，0.75 落到 else）', () => {
      expect(tierOf(decision({ action: 'accept', confidence: 0.75 }))).toBe('yellow')
    })

    it('accept + 0.89 + 无 candidates → yellow（不足 0.9 不能进 green）', () => {
      expect(tierOf(decision({ action: 'accept', confidence: 0.89 }))).toBe('yellow')
    })

    it('accept + 0.74 → yellow', () => {
      expect(tierOf(decision({ action: 'accept', confidence: 0.74 }))).toBe('yellow')
    })
  })
})

// ============================================================
// groupOf
// ============================================================

describe('groupOf', () => {
  it('yellow + 有 issueGroup → 返回该分组', () => {
    expect(
      groupOf(decision({ action: 'unknown', confidence: 0.99, issueGroup: 'merchant_unknown' })),
    ).toBe('merchant_unknown')
  })

  it('yellow（低置信 accept）+ 有 issueGroup → 返回该分组', () => {
    expect(
      groupOf(decision({ action: 'accept', confidence: 0.4, issueGroup: 'category_conflict' })),
    ).toBe('category_conflict')
  })

  it('yellow + 无 issueGroup → null', () => {
    expect(groupOf(decision({ action: 'unknown', confidence: 0.99 }))).toBeNull()
  })

  it('red → null（即使带 issueGroup）', () => {
    expect(
      groupOf(
        decision({ action: 'accept', confidence: 0.99, conflict: true, issueGroup: 'amount_anomaly' }),
      ),
    ).toBeNull()
  })

  it('orange（drop）→ null（即使带 issueGroup）', () => {
    expect(
      groupOf(decision({ action: 'drop', confidence: 0.99, issueGroup: 'refund_unpaired' })),
    ).toBeNull()
  })

  it('orange（merge）→ null（即使带 issueGroup）', () => {
    expect(
      groupOf(decision({ action: 'merge', confidence: 0.99, issueGroup: 'dup_suspect' })),
    ).toBeNull()
  })

  it('green → null（即使带 issueGroup）', () => {
    expect(
      groupOf(decision({ action: 'accept', confidence: 0.95, issueGroup: 'cross_source' })),
    ).toBeNull()
  })

  it('red/orange/green 一律 null', () => {
    const cases: Decision[] = [
      decision({ action: 'accept', confidence: 0.99, conflict: true, issueGroup: 'amount_anomaly' }),
      decision({ action: 'merge', confidence: 0.99, issueGroup: 'dup_suspect' }),
      decision({ action: 'drop', confidence: 0.99, issueGroup: 'refund_unpaired' }),
      decision({ action: 'accept', confidence: 0.99, issueGroup: 'cross_source' }),
    ]
    for (const d of cases) {
      expect(groupOf(d)).toBeNull()
    }
  })
})

// ============================================================
// canSubmit
//
// 新契约：只看数据状态，不看 UI 状态。
//   red    → 必须 confirmed（skipped 无效）
//   yellow → confirmed 或 skipped
//   orange → 必须 confirmed
//   green  → 必须 confirmed
// ============================================================

describe('canSubmit', () => {
  describe('契约：只接受 items，不再有 gates', () => {
    it('签名符合 CanSubmitFn（单参数）', () => {
      const fn: CanSubmitFn = canSubmit
      expect(fn([])).toBe(true)
    })

    it('形参只有一个（UI gate 状态已移出核心判定）', () => {
      expect(canSubmit.length).toBe(1)
    })

    it('空 items → true', () => {
      expect(canSubmit([])).toBe(true)
    })
  })

  describe('yellow：confirmed 或 skipped', () => {
    it('yellow pending 且未 skipped → false', () => {
      expect(canSubmit([item('yellow', 'pending')])).toBe(false)
    })

    it('yellow confirmed → true', () => {
      expect(canSubmit([item('yellow', 'confirmed')])).toBe(true)
    })

    it('yellow pending 但 skipped=true → true', () => {
      expect(canSubmit([item('yellow', 'pending', true)])).toBe(true)
    })

    it('yellow pending 且 skipped=false → false', () => {
      expect(canSubmit([item('yellow', 'pending', false)])).toBe(false)
    })

    it('yellow reviewing 且未 skipped → false', () => {
      expect(canSubmit([item('yellow', 'reviewing')])).toBe(false)
    })

    it('yellow 多个项中只要有一个 pending 未跳过 → false', () => {
      expect(canSubmit([item('yellow', 'confirmed'), item('yellow', 'pending')])).toBe(false)
    })
  })

  describe('red：必须 confirmed，skipped 无效', () => {
    it('red pending → false', () => {
      expect(canSubmit([item('red', 'pending')])).toBe(false)
    })

    it('red pending 即使 skipped=true → false（红色永不可跳）', () => {
      expect(canSubmit([item('red', 'pending', true)])).toBe(false)
    })

    it('red reviewing 即使 skipped=true → false', () => {
      expect(canSubmit([item('red', 'reviewing', true)])).toBe(false)
    })

    it('red confirmed → true', () => {
      expect(canSubmit([item('red', 'confirmed')])).toBe(true)
    })
  })

  describe('orange：必须 confirmed', () => {
    it('orange pending → false', () => {
      expect(canSubmit([item('orange', 'pending')])).toBe(false)
    })

    it('orange reviewing → false', () => {
      expect(canSubmit([item('orange', 'reviewing')])).toBe(false)
    })

    it('orange pending 即使 skipped=true → false（skipped 只对 yellow 有效）', () => {
      expect(canSubmit([item('orange', 'pending', true)])).toBe(false)
    })

    it('orange confirmed → true', () => {
      expect(canSubmit([item('orange', 'confirmed')])).toBe(true)
    })
  })

  describe('green：不需要确认（撤销除外）', () => {
    it('green pending → true', () => {
      expect(canSubmit([item('green', 'pending')])).toBe(true)
    })

    it('green reviewing → true', () => {
      expect(canSubmit([item('green', 'reviewing')])).toBe(true)
    })

    it('green pending 即使 skipped=true → true（skipped 对它没有意义）', () => {
      expect(canSubmit([item('green', 'pending', true)])).toBe(true)
    })

    it('green confirmed → true', () => {
      expect(canSubmit([item('green', 'confirmed')])).toBe(true)
    })

    it('green reverted → false（撤销过的必须重新确认）', () => {
      expect(canSubmit([item('green', 'reverted')])).toBe(false)
    })
  })

  describe('reverted 必须阻塞（刷新/回滚不能放行）', () => {
    it.each(['red', 'yellow', 'orange', 'green'] as const)(
      'tier=%s 的 reverted → false',
      (tier: ReviewTier) => {
        expect(canSubmit([item(tier, 'reverted')])).toBe(false)
      },
    )

    it('yellow reverted 若显式 skipped=true → true（yellow 的 skipped 仍有效）', () => {
      expect(canSubmit([item('yellow', 'reverted', true)])).toBe(true)
    })

    it('混合数据里只要有一个 reverted（非 skipped yellow）→ false', () => {
      expect(
        canSubmit([
          item('red', 'confirmed'),
          item('orange', 'confirmed'),
          item('green', 'confirmed'),
          item('yellow', 'reverted'),
        ]),
      ).toBe(false)
    })
  })

  describe('组合场景：全部 confirmed 才放行', () => {
    it('red/orange/green/yellow 全部 confirmed → true', () => {
      expect(
        canSubmit([
          item('red', 'confirmed'),
          item('orange', 'confirmed'),
          item('green', 'confirmed'),
          item('yellow', 'confirmed'),
        ]),
      ).toBe(true)
    })

    it('混合中一个 orange pending → false', () => {
      expect(
        canSubmit([
          item('red', 'confirmed'),
          item('orange', 'pending'),
          item('green', 'confirmed'),
          item('yellow', 'confirmed'),
        ]),
      ).toBe(false)
    })

    it('混合中一个 green pending → true（绿区不用确认）', () => {
      expect(
        canSubmit([
          item('red', 'confirmed'),
          item('orange', 'confirmed'),
          item('green', 'pending'),
          item('yellow', 'confirmed'),
        ]),
      ).toBe(true)
    })

    it('yellow 显式 skipped 时不阻塞提交', () => {
      expect(
        canSubmit([
          item('red', 'confirmed'),
          item('orange', 'confirmed'),
          item('green', 'confirmed'),
          item('yellow', 'pending', true),
        ]),
      ).toBe(true)
    })

    it('yellow 已跳过也不能掩盖 red 未确认 → false', () => {
      expect(canSubmit([item('yellow', 'pending', true), item('red', 'pending')])).toBe(false)
    })
  })
})
