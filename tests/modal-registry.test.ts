import { describe, expect, it } from 'vitest'

import { closeTrackedModals, trackModal } from '../src/ui/modal-registry'

/* ============================================================
 * 弹窗登记表（tests/modal-registry.test.ts）
 *
 * 宿主不会替插件关掉还开着的 Modal：禁用 / 重载插件后旧窗留在页面上，
 * 里面还是旧代码渲染的内容（2026-11-30 真机撞到）。这里钉住卸载时
 * 「登记过的都关掉、关过的从表里摘掉」。
 * ============================================================ */

function fakeModal(): { close: () => void; closed: number } {
  const state = { closed: 0 }
  return {
    close: () => {
      state.closed += 1
    },
    get closed() {
      return state.closed
    },
  }
}

describe('弹窗登记表', () => {
  it('卸载时关掉所有还开着的窗', () => {
    const a = fakeModal()
    const b = fakeModal()
    trackModal(a as never)
    trackModal(b as never)
    closeTrackedModals()
    expect(a.closed).toBe(1)
    expect(b.closed).toBe(1)
  })

  it('关掉过的窗会从表里摘掉，卸载时不再碰它', () => {
    const a = fakeModal()
    const off = trackModal(a as never)
    off()
    closeTrackedModals()
    expect(a.closed).toBe(0)
  })

  it('某个窗 close 抛错不影响其它的', () => {
    const bad = { close: () => { throw new Error('boom') } }
    const good = fakeModal()
    trackModal(bad as never)
    trackModal(good as never)
    expect(() => closeTrackedModals()).not.toThrow()
    expect(good.closed).toBe(1)
  })

  it('重复卸载不重复关（第二次表已空）', () => {
    const a = fakeModal()
    trackModal(a as never)
    closeTrackedModals()
    closeTrackedModals()
    expect(a.closed).toBe(1)
  })
})
