/**
 * 弹层的「点外面关闭」监听生命周期。
 *
 * 抽成独立模块是为了能在 Node 下测监听器是否真的注销——这个项目没有 jsdom，
 * 把 DOM 依赖收窄成两个小接口后，测试用假 document / 假 timer 就能钉住泄漏。
 */

export interface ClickAwayHost {
  addEventListener(type: 'click', listener: (event: MouseEvent) => void): void
  removeEventListener(type: 'click', listener: (event: MouseEvent) => void): void
}

export interface ClickAwayTimer {
  setTimeout(fn: () => void, ms: number): number
  clearTimeout(id: number): void
}

export interface ClickAway {
  cancel(): void
}

/**
 * 延迟一帧挂监听，避免打开弹层那次点击立刻把它关掉。
 * 关闭后必须注销监听——否则每次点外面都留一个孤儿监听。
 */
export function bindClickAway(
  host: ClickAwayHost,
  timer: ClickAwayTimer,
  close: (event: MouseEvent) => void,
): ClickAway {
  let pendingId: number | null = timer.setTimeout(() => {
    pendingId = null
    host.addEventListener('click', wrapped)
  }, 0)
  let cancelled = false

  function wrapped(event: MouseEvent): void {
    if (cancelled) return
    // 先注销再回调：close 里可能马上打开另一个弹层并挂新监听，
    // 旧监听必须在调用前摘掉，否则每次点外面都留下一个孤儿。
    cancel()
    close(event)
  }

  function cancel(): void {
    cancelled = true
    if (pendingId !== null) {
      timer.clearTimeout(pendingId)
      pendingId = null
    }
    host.removeEventListener('click', wrapped)
  }

  return { cancel }
}
