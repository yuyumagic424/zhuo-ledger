/**
 * 视图共用的小零件。
 *
 * 存在的理由只有一条：**同一块界面只写一次**。按钮的图标尺寸、标签的
 * 大小写、页头的层级，散落在三个视图里迟早会分叉；这套原型里它们必须
 * 长得一模一样。
 *
 * 这里不碰业务：没有仓库、没有插件、没有请求。纯 DOM。
 */

import { getIconIds, setIcon } from 'obsidian'

import { t } from '../i18n/strings'
import { avatarColor, initialOf } from './avatar'
import { highlightRanges } from './highlight'
import { setSvg } from './dom'

const SVG_NS = 'http://www.w3.org/2000/svg'

export type IconName =
  | 'receipt'
  | 'wallet'
  | 'chart'
  | 'plus'
  | 'image'
  | 'search'
  | 'refresh'
  | 'download'
  | 'check'
  | 'alert'
  | 'close'
  | 'inbox'
  | 'folder'
  | 'arrow-right'
  | 'message'
  | 'trash'
  | 'stop'
  | 'copy'
  | 'send'
  | 'sparkles'
  | 'chevron-down'
  | 'clock'
  | 'more'
  | 'star'
  | 'heart'

const ICONS: Record<IconName, string> = {
  receipt: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
  wallet: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3 10h18M16 15h2"/>',
  chart: '<path d="M4 19V9M10 19V4M16 19v-6M2 19h20"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  image:
    '<rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="9" cy="11" r="1.6"/><path d="M4.5 17l4.5-4 3.5 3 3-2.5 4 3.5"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
  download: '<path d="M12 4v12M8 12l4 4 4-4"/><path d="M4 19h16"/>',
  check: '<path d="M4 12.5l5 5L20 6.5"/>',
  alert: '<path d="M12 8v5M12 16.5v.5"/><circle cx="12" cy="12" r="8.5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  folder: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2h7A1.5 1.5 0 0 1 19 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 3 17.5z"/>',
  inbox:
    '<path d="M3 13l2.4-7.2A2 2 0 0 1 7.3 4.5h9.4a2 2 0 0 1 1.9 1.3L21 13v5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z"/><path d="M3 13h5l1 2h6l1-2h5"/>',
  'arrow-right': '<path d="M5 12h13M13 6l6 6-6 6"/>',
  message: '<path d="M4 5h16v11H9l-5 4z"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5h10"/>',
  send: '<path d="M4 12l16-8-6 16-3-6z"/>',
  sparkles: '<path d="M12 4l1.6 4.4L18 10l-4.4 1.6L12 16l-1.6-4.4L6 10l4.4-1.6z"/>',
  'chevron-down': '<path d="M6 9l6 6 6-6"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  // 三个点用极短线段画：fill 是 none，实心圆点会看不见
  more: '<path d="M5.5 12h.01M12 12h.01M18.5 12h.01"/>',
  // 统计卡二次确认用（高级用户 / 赞助人），与 Reader 的两颗同形
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9L12 3Z"/>',
  heart:
    '<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z"/>',
}

/** 往宿主里塞一个 24 网格、1.7 描边的图标 */
export function icon(parent: HTMLElement, name: IconName): void {
  const svg = parent.ownerDocument.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  setSvg(svg, ICONS[name])
  parent.appendChild(svg)
}

/**
 * 塞一个 Obsidian 原生图标（lucide 集）。
 *
 * 图标名来自映射表，写错不会报错、只会画出一片空白。所以先跟 `getIconIds()`
 * 校验一次，认不出就退回圆点——宁可少一个图标，也不要留一个空方块。
 */
let knownIconIds: Set<string> | null = null

function iconExists(name: string): boolean {
  if (knownIconIds === null) {
    try {
      knownIconIds = new Set(getIconIds().map((id) => id.replace(/^lucide-/, '')))
    } catch {
      knownIconIds = new Set()
    }
  }
  return knownIconIds.has(name)
}

export function obsidianIcon(parent: HTMLElement, name: string): void {
  const box = parent.createSpan({ cls: 'bz-oi' })
  setIcon(box, iconExists(name) ? name : 'circle-dot')
}

export type ButtonVariant = 'default' | 'ink' | 'accent' | 'quiet' | 'danger'

export interface ButtonSpec {
  label: string
  icon?: IconName
  variant?: ButtonVariant
  size?: 'sm' | 'md'
  cls?: string
  disabled?: boolean
  onClick?: () => void
}

export function button(parent: HTMLElement, spec: ButtonSpec): HTMLButtonElement {
  const classes = ['bz-btn']
  if (spec.variant === 'ink') classes.push('bz-btn-ink')
  if (spec.variant === 'accent') classes.push('bz-btn-accent')
  if (spec.variant === 'quiet') classes.push('bz-btn-quiet')
  if (spec.variant === 'danger') classes.push('bz-btn-danger')
  if (spec.size === 'sm') classes.push('bz-btn-sm')
  if (spec.cls !== undefined) classes.push(spec.cls)

  const element = parent.createEl('button', { cls: classes.join(' ') })
  element.type = 'button'
  if (spec.icon !== undefined) icon(element, spec.icon)
  if (spec.label !== '') element.createSpan({ text: spec.label })
  if (spec.disabled === true) element.disabled = true
  if (spec.onClick !== undefined) element.addEventListener('click', spec.onClick)
  return element
}

export interface ChipSpec {
  label: string
  tone?: 'default' | 'warn' | 'info'
  dot?: boolean
}

export function chip(parent: HTMLElement, spec: ChipSpec): HTMLElement {
  const classes = ['bz-chip']
  if (spec.tone === 'warn') classes.push('bz-chip-warn')
  if (spec.tone === 'info') classes.push('bz-chip-info')
  const element = parent.createSpan({ cls: classes.join(' ') })
  if (spec.dot === true) element.createSpan({ cls: 'bz-dot' })
  element.createSpan({ text: spec.label })
  return element
}

export function createPage(root: HTMLElement, cls = ''): HTMLElement {
  root.empty()
  const page = root.createDiv({ cls: `bz-page ${cls}`.trim() })
  return page
}

export interface PageHeadSpec {
  eyebrow?: string
  title: string
  /** 标题里用墨绿强调的后半句 */
  accent?: string
  lede?: string
  chips?: ChipSpec[]
  actions?: (host: HTMLElement) => void
}

export function pageHead(page: HTMLElement, spec: PageHeadSpec): HTMLElement {
  const head = page.createEl('header', { cls: 'bz-page-head' })
  const left = head.createDiv()

  if (spec.eyebrow !== undefined && spec.eyebrow !== '') {
    left.createDiv({ cls: 'bz-eyebrow', text: spec.eyebrow })
  }

  const title = left.createEl('h1', { cls: 'bz-h1' })
  title.appendText(spec.title)
  if (spec.accent !== undefined && spec.accent !== '') {
    title.createEl('em', { text: spec.accent })
  }

  if (spec.lede !== undefined && spec.lede !== '') {
    left.createEl('p', { cls: 'bz-lede', text: spec.lede })
  }

  if (spec.chips !== undefined && spec.chips.length > 0) {
    const strip = left.createDiv({ cls: 'bz-head-chips' })
    for (const item of spec.chips) chip(strip, item)
  }

  if (spec.actions !== undefined) {
    const host = head.createDiv({ cls: 'bz-head-actions' })
    spec.actions(host)
  }

  return head
}

export interface StatTone {
  tone: 'accept' | 'merge' | 'drop' | 'unknown'
}

export function stat(
  parent: HTMLElement,
  label: string,
  value: number,
  tone: StatTone['tone'],
): HTMLElement {
  const box = parent.createDiv({ cls: `bz-stat is-${tone}` })
  box.createSpan({ cls: 'bz-stat-value', text: String(value) })
  box.createSpan({ cls: 'bz-stat-label', text: label })
  return box
}

export interface SectionSpec {
  title: string
  hint?: string
  action?: (host: HTMLElement) => void
}

export function section(page: HTMLElement, spec: SectionSpec): HTMLElement {
  const wrap = page.createDiv({ cls: 'bz-sec' })
  const head = wrap.createDiv({ cls: 'bz-sec-head' })
  head.createDiv({ cls: 'bz-sec-title', text: spec.title })
  if (spec.hint !== undefined && spec.hint !== '') {
    head.createDiv({ cls: 'bz-sec-hint', text: spec.hint })
  }
  if (spec.action !== undefined) spec.action(head)
  return wrap
}

export interface EmptySpec {
  icon: IconName
  title: string
  desc?: string
  /** 描述下方、按钮上方的补充说明 */
  footnote?: string
  actions?: (host: HTMLElement) => void
}

export function emptyState(parent: HTMLElement, spec: EmptySpec): HTMLElement {
  const box = parent.createDiv({ cls: 'bz-empty' })
  const badge = box.createDiv({ cls: 'bz-empty-icon' })
  icon(badge, spec.icon)
  box.createDiv({ cls: 'bz-empty-title', text: spec.title })
  if (spec.desc !== undefined) box.createDiv({ cls: 'bz-empty-desc', text: spec.desc })
  if (spec.actions !== undefined) {
    const host = box.createDiv({ cls: 'bz-empty-actions' })
    spec.actions(host)
  }
  if (spec.footnote !== undefined) {
    box.createDiv({ cls: 'bz-empty-desc', text: spec.footnote })
  }
  return box
}

// ============================================================
// 可搜索下拉
// ============================================================

export interface ComboOption {
  value: string
  label: string
  /** 右侧灰色补充，如「12 笔」 */
  hint?: string
  /** Obsidian 图标名（lucide），分类下拉用 */
  icon?: string
  /** 传商户名就会画首字色块（颜色由名字算出来），分类下拉不传 */
  avatar?: string
  /** 分组小标题；相邻同组只画一条 */
  group?: string
  /** 二级选项：缩进一级，不再画分组标题 */
  depth?: number
}

export interface ComboSpec {
  options: ComboOption[]
  /** 初始值，匹配 option.value 而不是 label */
  value?: string
  placeholder?: string
  /** 允许输入列表里没有的值——商户名是自由文本，分类则不行 */
  allowCustom?: boolean
  emptyText?: string
  /** 输入框左侧图标 */
  icon?: string
  onChange?: (value: string) => void
}

export interface ComboHandle {
  el: HTMLElement
  input: HTMLInputElement
  /** 换一批选项但保留当前值：商户列表是异步读出来的 */
  setOptions(options: ComboOption[]): void
  getValue(): string
  setValue(value: string): void
  focus(): void
  close(): void
}

/**
 * 同一时刻只允许一个下拉展开。
 *
 * blur 后延迟 120ms 关闭是为了让「点选项」先跑完，但点另一个下拉时
 * 旧的那个还没关，两张菜单会叠在一起（商户下拉盖住分类下拉）。
 * 所以新的展开前先关掉旧的。
 */
let closeOpenCombo: (() => void) | null = null

/**
 * 把命中的字包成 `<mark>`。
 *
 * 直接写 innerHTML 会把「<」「&」当标签，商户名里真出现过这俩字符；
 * 所以按区间切段，命中段用 mark、其余段 appendText，转义交给 DOM。
 */
function appendHighlighted(parent: HTMLElement, text: string, needle: string): void {
  const ranges = highlightRanges(text, needle)
  if (ranges.length === 0) {
    parent.appendText(text)
    return
  }

  let cursor = 0
  for (const range of ranges) {
    if (range.start > cursor) parent.appendText(text.slice(cursor, range.start))
    parent.createEl('mark', { text: text.slice(range.start, range.end) })
    cursor = range.end
  }
  if (cursor < text.length) parent.appendText(text.slice(cursor))
}

/**
 * 输入框 + 浮层列表。
 *
 * 用自建下拉而不是 `<datalist>`：原生 datalist 在 Obsidian 里样式完全不可控，
 * 也放不进分类图标；而分类需要的正是「图标 + 层级 + 搜索」三件事。
 *
 * 空字符串是一等公民：分类的「自动判断」就是 value='' 的选项。
 */
export function combobox(parent: HTMLElement, spec: ComboSpec): ComboHandle {
  let options = [...spec.options]
  let chosen = spec.value ?? ''
  let active = -1
  let visible: ComboOption[] = []

  const wrap = parent.createDiv({ cls: 'bz-combo' })
  if (spec.icon !== undefined) obsidianIcon(wrap, spec.icon)

  const input = wrap.createEl('input', { cls: 'bz-combo-input', type: 'text' })
  input.placeholder = spec.placeholder ?? ''
  input.autocomplete = 'off'
  input.spellcheck = false

  const caret = wrap.createDiv({ cls: 'bz-combo-caret' })
  setIcon(caret, 'chevron-down')

  const menu = wrap.createDiv({ cls: 'bz-combo-menu bz-hidden' })

  const labelOf = (value: string): string =>
    options.find((option) => option.value === value)?.label ?? (spec.allowCustom === true ? value : '')

  const currentText = (): string =>
    spec.allowCustom === true ? input.value.trim() : labelOf(chosen)

  if (spec.value !== undefined) input.value = labelOf(spec.value)

  const close = (): void => {
    menu.addClass('bz-hidden')
    wrap.removeClass('is-open')
    active = -1
    if (closeOpenCombo === close) closeOpenCombo = null
  }

  const open = (): void => {
    if (closeOpenCombo !== null && closeOpenCombo !== close) closeOpenCombo()
    closeOpenCombo = close
    // 输入框里正好是当前选中项的名字时，点开应该看全部选项。
    // 否则已有值的分类下拉点开只剩自己那一项，等于没法换。
    const filter =
      spec.allowCustom === true
        ? input.value
        : input.value === labelOf(chosen)
          ? ''
          : input.value
    render(filter)
    wrap.dataset.comboFilter = filter === '' ? 'all' : filter
    wrap.dataset.comboChosen = chosen
    wrap.dataset.comboLabel = labelOf(chosen)
    menu.removeClass('bz-hidden')
    wrap.addClass('is-open')
  }

  const render = (filter: string): void => {
    menu.empty()
    const needle = filter.trim().toLowerCase()
    visible =
      needle === ''
        ? options
        : options.filter(
            (option) =>
              option.label.toLowerCase().includes(needle) ||
              option.value.toLowerCase().includes(needle),
          )

    if (visible.length === 0) {
      menu.createDiv({ cls: 'bz-combo-empty', text: spec.emptyText ?? t('kit.combo.empty') })
      if (spec.allowCustom === true && needle !== '') {
        // 空结果时把「新建」做成能点的按钮：只给一句提示，用户还得再回输入框按回车
        const custom = menu.createEl('button', { cls: 'bz-combo-custom' })
        custom.type = 'button'
        const raw = input.value.trim()
        custom.setText(t('kit.combo.custom', { text: raw }))
        // mousedown 而不是 click：click 之前 input 已经 blur，菜单会被先关掉
        custom.addEventListener('mousedown', (event) => {
          event.preventDefault()
          input.value = raw
          close()
          spec.onChange?.(raw)
        })
      }
      active = -1
      return
    }

    let lastGroup = ''
    visible.forEach((option, index) => {
      if (option.group !== undefined && option.group !== lastGroup) {
        menu.createDiv({ cls: 'bz-combo-group', text: option.group })
        lastGroup = option.group
      }
      const item = menu.createEl('button', { cls: 'bz-combo-item' })
      item.type = 'button'
      if (index === active) item.addClass('is-active')
      if (option.depth !== undefined && option.depth > 0) item.addClass('is-sub')

      // 商户用首字色块认人，分类保留图标：两套标识不能混着用
      if (option.avatar !== undefined) {
        const badge = item.createSpan({ cls: 'bz-combo-av', text: initialOf(option.avatar) })
        badge.style.backgroundColor = avatarColor(option.avatar)
      } else if (option.icon !== undefined) {
        obsidianIcon(item, option.icon)
      }

      const label = item.createSpan({ cls: 'bz-combo-label' })
      appendHighlighted(label, option.label, filter)
      if (option.hint !== undefined) item.createSpan({ cls: 'bz-combo-hint', text: option.hint })
      // mousedown 而不是 click：click 之前 input 已经 blur，菜单会被先关掉
      item.addEventListener('mousedown', (event) => {
        event.preventDefault()
        pick(option)
      })
    })
  }

  const pick = (option: ComboOption): void => {
    chosen = option.value
    input.value = option.label
    close()
    spec.onChange?.(option.value)
  }

  // 只点击才展开：打开弹窗时输入框会自动聚焦，focus 就弹列表会把
  // 下面的金额、分类、备注全遮住，用户第一眼看到的是「表单被挡住了」
  input.addEventListener('click', () => {
    if (menu.hasClass('bz-hidden')) open()
  })
  input.addEventListener('input', () => {
    if (spec.allowCustom !== true) chosen = ''
    active = -1
    open()
    render(input.value)
  })

  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (menu.hasClass('bz-hidden')) {
        open()
        return
      }
      active = Math.min(visible.length - 1, active + 1)
      render(input.value)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      active = Math.max(0, active - 1)
      render(input.value)
      return
    }
    if (event.key === 'Enter') {
      if (active >= 0 && visible[active] !== undefined) {
        event.preventDefault()
        pick(visible[active]!)
        return
      }
      if (spec.allowCustom === true) {
        close()
        spec.onChange?.(input.value.trim())
      }
      return
    }
    if (event.key === 'Escape') {
      // 下拉开着时只收下拉；没开就别拦，让 ESC 继续冒泡去关弹窗
      if (!menu.hasClass('bz-hidden')) {
        event.stopPropagation()
        close()
      }
    }
  })

  // blur 晚一点关：等 mousedown 选中的分支先跑完
  input.addEventListener('blur', () => {
    window.setTimeout(() => {
      if (!wrap.contains(document.activeElement)) close()
    }, 120)
  })

  return {
    el: wrap,
    input,
    setOptions(next: ComboOption[]): void {
      options = [...next]
      if (spec.value !== undefined) input.value = labelOf(spec.value)
      if (menu.hasClass('bz-hidden')) return
      render(input.value)
    },
    getValue: currentText,
    setValue(value: string): void {
      chosen = value
      input.value = labelOf(value)
    },
    focus(): void {
      input.focus()
    },
    close,
  }
}
