import { describe, expect, it } from 'vitest'

import { bindClickAway, type ClickAwayHost, type ClickAwayTimer } from '../src/ui/click-away'

/** 假 document + 假 timer：只关心监听器的增删，不碰真实 DOM */
function harness() {
  const listeners = new Set<(event: MouseEvent) => void>()
  let nextId = 1
  const timers = new Map<number, () => void>()
  const host: ClickAwayHost = {
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
  }
  const timer: ClickAwayTimer = {
    setTimeout: (fn) => {
      const id = nextId++
      timers.set(id, fn)
      return id
    },
    clearTimeout: (id) => timers.delete(id),
  }
  const flush = (): void => {
    const pending = [...timers.values()]
    timers.clear()
    for (const fn of pending) fn()
  }
  return { host, timer, listeners, flush }
}

describe('弹层 click-away 监听', () => {
  it('点外面关闭后监听必须注销，否则每开一次泄漏一个', () => {
    const h = harness()
    let closed = 0
    bindClickAway(h.host, h.timer, () => { closed += 1 })
    h.flush()
    expect(h.listeners.size).toBe(1)

    const [listener] = [...h.listeners]
    listener?.({} as MouseEvent)

    expect(closed).toBe(1)
    expect(h.listeners.size).toBe(0)
  })

  it('重复开合不会累积监听', () => {
    const h = harness()
    for (let i = 0; i < 5; i += 1) {
      const handle = bindClickAway(h.host, h.timer, () => {})
      h.flush()
      const [listener] = [...h.listeners]
      listener?.({} as MouseEvent)
      handle.cancel()
      expect(h.listeners.size).toBe(0)
    }
  })

  it('还没到一帧就重绘时，挂监听的定时任务要取消', () => {
    const h = harness()
    const handle = bindClickAway(h.host, h.timer, () => {})
    handle.cancel()
    h.flush()
    expect(h.listeners.size).toBe(0)
  })
})
