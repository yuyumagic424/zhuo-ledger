/**
 * 打开插件市场并搜好名字（对齐 bz-reader 的 core/plugin-market.ts）。
 *
 * 宿主没有「打开市场并搜索」的 API，只能按界面走三步：
 *   1. 打开设置并切到「第三方插件」；
 *   2. 点那颗「浏览」——靠 mod-cta class 认，不认多语言文案；
 *   3. 在市场搜索框里填好名字并派发 input。
 *
 * 任一步落空都只是停在第三方插件页，用户自己点一下即可，所以静默退出、
 * 不报错不弹窗。
 */

import type { App } from 'obsidian'

/** 宿主设置页「第三方插件」tab 的 id */
export const MARKET_TAB_ID = 'community-plugins'

interface HostSetting {
  open?: () => void
  openTabById?: (id: string) => void
}

const TAB_DELAY_MS = 160
const MODAL_DELAY_MS = 220
const SEARCH_SETTLE_MS = 420
const RETRY_DELAY_MS = 180
const RETRY_TIMES = 3

/** 「浏览」按钮：靠 mod-cta class 认，宿主换语言不换 */
function browseButton(): HTMLElement | null {
  const tab = document.querySelector<HTMLElement>('.vertical-tab-content')
  return tab?.querySelector<HTMLElement>('button.mod-cta') ?? null
}

/** 市场搜索框：从后往前找第一个没有左侧导航的 modal（设置层有导航） */
function marketSearchInput(): HTMLInputElement | null {
  const modals = document.body.findAll('.modal-container')
  for (const modal of modals.reverse()) {
    if (modal.querySelector('.vertical-tab-content')) continue
    const input = modal.querySelector<HTMLInputElement>('input[type="search"]')
    if (input) return input
  }
  return null
}

/** 把结果列表滚到名字对得上的第一张卡片 */
function scrollToHit(scope: HTMLElement, query: string): void {
  const norm = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase()
  const want = norm(query)
  if (!want) return
  const cards = Array.from(scope.querySelectorAll<HTMLElement>('.community-item'))
  const hit = cards.find((el) => norm(el.textContent ?? '').startsWith(want))
  hit?.scrollIntoView({ block: 'center' })
}

/** 填搜索框：只改 value 不派发事件，列表不会重筛 */
function fillSearch(box: HTMLInputElement, query: string): void {
  box.value = query
  box.dispatchEvent(new Event('input', { bubbles: true }))
  const scope = box.closest<HTMLElement>('.modal-container') ?? document.body
  window.setTimeout(() => scrollToHit(scope, query), SEARCH_SETTLE_MS)
}

/** 一边等渲染一边做，最多试 RETRY_TIMES 次 */
function whenReady<T extends HTMLElement>(find: () => T | null, run: (el: T) => void, tries = 0): void {
  const hit = find()
  if (hit) {
    run(hit)
    return
  }
  if (tries + 1 >= RETRY_TIMES) return
  window.setTimeout(() => whenReady(find, run, tries + 1), RETRY_DELAY_MS)
}

/** 打开插件市场并把 query 填进搜索框；app.setting 不是公开 API，拿不到就退出 */
export function openPluginMarket(app: App | undefined, query: string): void {
  const setting = (app as unknown as { setting?: HostSetting } | undefined)?.setting
  if (!setting?.open) return
  setting.open()
  setting.openTabById?.(MARKET_TAB_ID)

  const q = String(query ?? '').trim()
  window.setTimeout(() => {
    whenReady(browseButton, (btn) => {
      btn.click()
      if (!q) return
      window.setTimeout(() => {
        whenReady(marketSearchInput, (input) => fillSearch(input, q))
      }, MODAL_DELAY_MS)
    })
  }, TAB_DELAY_MS)
}
