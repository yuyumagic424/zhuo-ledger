/**
 * 单页外壳：整插件只有这一个视图。
 *
 * 布局照 bz Reader：左边品牌，中间一排页面切换，右边图标动作（导入 / 记一笔 / 设置），
 * 手机上切换收进右上角三个点。以前那种「一个功能一个标签页」的做法会把
 * Obsidian 的标签栏塞满，而且用户得自己记住哪个功能在哪个标签里。
 */

import { ItemView, type WorkspaceLeaf } from 'obsidian'

import { t, type MsgKey } from '../i18n/strings'
import type BzBillPlugin from '../main'
import { BillsPane } from './bills-view'
import { ChatPane } from './chat-view'
import { HomePane } from './home-view'
import { InsightPane } from './insight-view'
import { Pane, type PaneId, type ShellHost } from './pane'
import { ReviewPane } from './review-view'
import { SettingsPane } from './settings-tab'
import { setSvg } from './dom'

export const SHELL_VIEW_TYPE = 'bz-bill-shell'

interface PaneSpec {
  id: PaneId
  /** 顶栏与菜单的显示名；渲染时现取 t()，切语言后重绘即跟着变 */
  labelKey: MsgKey
}

/** 顶栏里的顺序，也是手机端「⋯」菜单里的顺序 */
const PANES: readonly PaneSpec[] = [
  { id: 'home', labelKey: 'nav.home' },
  { id: 'bills', labelKey: 'nav.bills' },
  { id: 'insight', labelKey: 'nav.insight' },
  { id: 'chat', labelKey: 'nav.chat' },
  { id: 'review', labelKey: 'nav.review' },
]

const SVG_NS = 'http://www.w3.org/2000/svg'

/** 原型的图标是一组手绘线条，和 lucide 不是同一套，改成 setIcon 反而会走形 */
function svg(parent: HTMLElement, markup: string): void {
  const element = parent.ownerDocument.createElementNS(SVG_NS, 'svg')
  element.setAttribute('viewBox', '0 0 24 24')
  setSvg(element, markup)
  parent.appendChild(element)
}

const ICON_IMPORT = '<path d="M12 4v11M8 11l4 4 4-4" /><path d="M4 19h16" />'
const ICON_PLUS = '<path d="M12 5v14M5 12h14" />'
const ICON_GEAR =
  '<circle cx="12" cy="12" r="3.2" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9v.1a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />'

export class ShellView extends ItemView implements ShellHost {
  private readonly plugin: BzBillPlugin

  private tabButtons = new Map<PaneId, HTMLButtonElement>()
  private paneEls = new Map<PaneId, HTMLElement>()
  private panes = new Map<PaneId, Pane>()
  private reviewBadge: HTMLSpanElement | null = null
  private reviewPill: HTMLButtonElement | null = null
  private pillLabel: HTMLSpanElement | null = null
  private moreMenu: HTMLElement | null = null
  /** document 的 click-away 监听只注册一次，切语言重建外壳不重复挂 */
  private clickAwayBound = false
  /** 数据自上次绘制后变过：切回来时补一次重绘 */
  private dirty = new Set<PaneId>()
  private current: PaneId = 'home'
  /** 切页序号：连点两个 tab 时只让最后那次落地 */
  private switchToken = 0

  constructor(leaf: WorkspaceLeaf, plugin: BzBillPlugin) {
    super(leaf)
    this.plugin = plugin
  }

  override getViewType(): string {
    return SHELL_VIEW_TYPE
  }

  override getDisplayText(): string {
    return t('app.title')
  }

  override getIcon(): string {
    return 'layout-dashboard'
  }

  override async onOpen(): Promise<void> {
    this.renderShell()
    this.go('home', { refresh: false })
  }

  /** 外部（命令 / 侧边栏 / 其它界面）请求换页 */
  go(pane: PaneId, opts: { refresh?: boolean } = {}): void {
    void this.goAsync(pane, opts)
  }

  private async goAsync(pane: PaneId, opts: { refresh?: boolean } = {}): Promise<void> {
    const token = ++this.switchToken
    this.current = pane
    for (const [id, element] of this.paneEls) {
      element.toggleClass('is-active', id === pane)
    }
    for (const [id, buttonElement] of this.tabButtons) {
      buttonElement.toggleClass('is-active', id === pane)
    }
    this.moreMenu?.hide()

    let instance = this.panes.get(pane)
    if (!instance) {
      const element = this.paneEls.get(pane)
      if (!element) return
      const created = this.createPane(pane, element)
      if (!created) return
      instance = created
      this.panes.set(pane, instance)
      this.dirty.delete(pane)
      await instance.onOpen()
      this.updateBadge()
      return
    }

    // 顶栏点一下就重绘会把用户刚打的字、刚滚到的位置全丢掉；
    // 只有数据真变了（dirty）或者调用方明确要求刷新时才重绘。
    if (opts.refresh !== false || this.dirty.has(pane)) {
      await instance.refresh()
      this.dirty.delete(pane)
      if (token !== this.switchToken) return
    }
    this.updateBadge()
  }

  /** 数据变了（导入、入库、清空）：标记所有开着的页面为脏，当前页立刻重绘 */
  async refreshAll(): Promise<void> {
    for (const id of this.panes.keys()) this.dirty.add(id)
    const current = this.panes.get(this.current)
    if (current !== undefined) {
      await current.refresh()
      this.dirty.delete(this.current)
    }
    this.updateBadge()
  }

  /**
   * 切语言后重建整副外壳：顶栏 tab、手机菜单、各页文案都现取 t()，
   * 只重绘当前 pane 会留下一半旧语言的按钮。
   */
  async rebuildForLocale(): Promise<void> {
    for (const instance of this.panes.values()) instance.unload()
    this.panes.clear()
    this.paneEls.clear()
    this.tabButtons.clear()
    this.reviewBadge = null
    this.reviewPill = null
    this.pillLabel = null
    this.moreMenu = null
    const current = this.current
    this.renderShell()
    this.go(current, { refresh: false })
  }

  private createPane(id: PaneId, element: HTMLElement): Pane | null {
    switch (id) {
      case 'home':
        return new HomePane(this.plugin, this, element)
      case 'bills':
        return new BillsPane(this.plugin, this, element)
      case 'insight':
        return new InsightPane(this.plugin, this, element)
      case 'chat':
        return new ChatPane(this.plugin, this, element)
      case 'review':
        return new ReviewPane(this.plugin, this, element)
      case 'settings':
        return new SettingsPane(this.plugin, this, element)
      default:
        return null
    }
  }

  // ============================================================
  // 骨架
  // ============================================================

  private renderShell(): void {
    const root = this.contentEl
    root.empty()
    root.addClass('bz-shell')

    const topbar = root.createEl('header', { cls: 'bz-topbar' })

    const tabs = topbar.createEl('nav', { cls: 'bz-nav-tabs' })
    for (const spec of PANES) {
      const buttonElement = tabs.createEl('button', { cls: 'bz-nav-tab', text: t(spec.labelKey) })
      buttonElement.type = 'button'
      if (spec.id === 'review') {
        const badge = buttonElement.createSpan({ cls: 'bz-badge' })
        badge.hide()
        this.reviewBadge = badge
      }
      buttonElement.addEventListener('click', () => void this.go(spec.id, { refresh: false }))
      this.tabButtons.set(spec.id, buttonElement)
    }

    const actions = topbar.createDiv({ cls: 'bz-top-actions' })

    const pill = actions.createEl('button', { cls: 'bz-review-pill' })
    pill.type = 'button'
    pill.createSpan({ cls: 'bz-dot' })
    const pillLabel = pill.createSpan({ cls: 'bz-label' })
    pill.setAttribute('title', t('nav.pendingTip'))
    pill.addEventListener('click', () => void this.go('review'))
    pill.hide()
    this.reviewPill = pill
    this.pillLabel = pillLabel

    const importButton = actions.createEl('button', { cls: 'bz-icon-btn' })
    importButton.type = 'button'
    importButton.setAttribute('title', t('nav.import'))
    svg(importButton, ICON_IMPORT)
    importButton.addEventListener('click', () => this.plugin.pickFile())

    const entryButton = actions.createEl('button', { cls: 'bz-icon-btn' })
    entryButton.type = 'button'
    entryButton.setAttribute('title', t('nav.entry'))
    svg(entryButton, ICON_PLUS)
    entryButton.addEventListener('click', () => this.plugin.openEntryModal('screenshot'))

    const gearButton = actions.createEl('button', { cls: 'bz-icon-btn' })
    gearButton.type = 'button'
    gearButton.setAttribute('title', t('nav.settings'))
    svg(gearButton, ICON_GEAR)
    gearButton.addEventListener('click', () => void this.go('settings'))

    // 手机端入口挂在顶栏外面：顶栏是 sticky，fixed 定位的子元素会被它的包含块拽走
    const moreButton = root.createEl('button', { cls: 'bz-icon-btn bz-more-btn' })
    moreButton.type = 'button'
    moreButton.setAttribute('title', t('nav.more'))
    moreButton.setAttribute('aria-label', t('nav.more'))
    const dots = moreButton.createSpan({ cls: 'bz-more-dots' })
    dots.createEl('i')
    dots.createEl('i')
    dots.createEl('i')
    moreButton.addEventListener('click', (event) => {
      event.stopPropagation()
      this.toggleMoreMenu()
    })

    const moreMenu = root.createDiv({ cls: 'bz-more-menu' })
    moreMenu.hide()
    this.moreMenu = moreMenu
    for (const spec of PANES) {
      const item = moreMenu.createEl('button', { text: t(spec.labelKey) })
      item.type = 'button'
      item.addEventListener('click', () => void this.go(spec.id, { refresh: false }))
    }
    moreMenu.createDiv({ cls: 'bz-sep' })
    const menuImport = moreMenu.createEl('button', { text: t('nav.import') })
    menuImport.type = 'button'
    menuImport.addEventListener('click', () => {
      moreMenu.hide()
      this.plugin.pickFile()
    })
    const menuEntry = moreMenu.createEl('button', { text: t('nav.entry') })
    menuEntry.type = 'button'
    menuEntry.addEventListener('click', () => {
      moreMenu.hide()
      this.plugin.openEntryModal('screenshot')
    })
    const menuSettings = moreMenu.createEl('button', { text: t('nav.settings') })
    menuSettings.type = 'button'
    menuSettings.addEventListener('click', () => void this.go('settings'))

    const panesHost = root.createDiv({ cls: 'bz-panes' })
    for (const spec of PANES) {
      const element = panesHost.createEl('section', { cls: 'bz-pane' })
      element.dataset.pane = spec.id
      this.paneEls.set(spec.id, element)
    }
    const settingsElement = panesHost.createEl('section', { cls: 'bz-pane' })
    settingsElement.dataset.pane = 'settings'
    this.paneEls.set('settings', settingsElement)

    // 切语言会重建外壳，但 registerDomEvent 挂在视图上、不会随 renderShell
    // 自动注销。只注册一次，闭包读 this.moreMenu 的最新值即可。
    if (!this.clickAwayBound) {
      this.clickAwayBound = true
      this.registerDomEvent(document, 'click', (event) => {
        if (this.moreMenu === null || this.moreMenu.isShown() === false) return
        const target = event.target as Node | null
        if (target !== null && this.moreMenu.contains(target)) return
        this.moreMenu.hide()
      })
    }

    this.updateBadge()
  }

  private toggleMoreMenu(): void {
    if (this.moreMenu === null) return
    if (this.moreMenu.isShown()) this.moreMenu.hide()
    else this.moreMenu.show()
  }

  /** 顶栏「待审核 N」跟着账本状态走，别写死一个数字骗人 */
  private updateBadge(): void {
    const pending =
      this.plugin.lastImport?.decisions.filter((decision) => decision.action !== 'drop').length ??
      0

    if (this.reviewBadge !== null) {
      if (pending > 0) {
        this.reviewBadge.setText(String(pending))
        this.reviewBadge.show()
      } else {
        this.reviewBadge.hide()
      }
    }

    if (this.reviewPill !== null && this.pillLabel !== null) {
      if (pending > 0) {
        this.pillLabel.setText(t('nav.pending', { n: pending }))
        this.reviewPill.show()
      } else {
        this.reviewPill.hide()
      }
    }
  }

  override async onClose(): Promise<void> {
    for (const instance of this.panes.values()) instance.unload()
    this.panes.clear()
    this.paneEls.clear()
    this.tabButtons.clear()
  }
}
