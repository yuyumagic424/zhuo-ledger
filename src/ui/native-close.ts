/**
 * 隐藏 Obsidian Modal 自带的关闭按钮，只留插件自绘的那一颗。
 *
 * 为什么不能只在 onOpen 里 remove 一次：不同 Obsidian 版本插入原生按钮的
 * 时机和位置都不一样——
 *   - 有的在 .modal 内部（.modal-close-button），onOpen 前就存在；
 *   - 有的在 .modal 外层的 .modal-container 上（用户截图：自绘细线 × 在白卡
 *     内部、原生圆角方框 × 在卡片外的遮罩上，两颗上下并排）；
 *   - 有的在 onOpen 之后异步插入。
 * 只摘一次、只扫 modal 内部，会漏掉外面那颗。这里同时扫 modal 和它的父容器，
 * 并用 MutationObserver 持续盯住，任何后续插入都立刻清掉。
 */

const CLOSE_SELECTORS = [
  '.modal-close-button',
  /* 新版 Obsidian 的原生关闭钮 class 是 modal-header-button，不是
     modal-close-button（用户实测：隐藏它就消失）。 */
  '.modal-header-button',
  '.modal-header button',
  '[aria-label="Close"]',
  '[aria-label="关闭"]',
]

function strip(host: HTMLElement): void {
  const container = host.parentElement
  for (const sel of CLOSE_SELECTORS) {
    for (const scope of [host, container, document.body]) {
      if (!scope) continue
      scope.querySelectorAll(sel).forEach((el) => {
        /* 自绘按钮带插件自己的 class，不能误删 */
        if (el.classList.contains('bz-rw-close') || el.classList.contains('bz-chgn-close')) return
        /* 只清 bill 弹窗所在容器里的，不动别的插件弹窗 */
        const inOurModal = host.contains(el) || container?.contains(el)
        if (!inOurModal && el.closest('.modal-container') !== container) return
        el.remove()
      })
    }
  }
  /* 容器层：.modal 之外的直接子 button 一律是原生的（bill 不往容器上挂按钮） */
  if (container?.classList.contains('modal-container')) {
    for (const child of Array.from(container.children)) {
      if (child === host) continue
      if (child.tagName === 'BUTTON') child.remove()
    }
  }
}

/**
 * 在 modal 上装一个持续清理器，返回卸载函数（onClose 里调用）。
 */
export function hideNativeClose(modalEl: HTMLElement): () => void {
  strip(modalEl)
  const observer = new MutationObserver(() => strip(modalEl))
  observer.observe(modalEl, { childList: true, subtree: true })
  const container = modalEl.parentElement
  if (container) observer.observe(container, { childList: true })
  window.setTimeout(() => strip(modalEl), 0)
  return () => observer.disconnect()
}
