import { Notice } from 'obsidian'

import { toCsv, toJson, toMarkdown } from '../core/export/index'
import { monthlyReportSelection, toMonthlyReport } from '../core/export/report'
import {
  anchorOf,
  clampAnchor,
  daysInMonth,
  periodLabel,
  rangeOf,
  stepAnchor,
} from '../core/ledger/period'
import type { PeriodAnchor, PeriodDim } from '../core/ledger/period'
import {
  categoryBuckets,
  filterByCategory,
  monthBuckets,
  totalsOf,
  yearsOf,
} from '../core/ledger/stats'
import type { MonthBucket } from '../core/ledger/stats'
import type { Entry, FlowType } from '../core/model/types'
import type BzBillPlugin from '../main'
import { BillDetailModal, fillCategoryOptions } from './bill-detail-modal'
import { bindClickAway, type ClickAway } from './click-away'
import {
  allCollapsed,
  allExpanded,
  parseCollapsed,
  serializeCollapsed,
  setAllCollapsed,
  toggleMonth,
} from './fold'
import { locale, t, type MsgKey } from '../i18n/strings'
import { accountDisplayName } from '../i18n/labels'
import { formatCents, formatShortTime, formatSigned, sourceName } from './format'
import { button, createPage, emptyState, icon, pageHead } from './kit'
import type { IconName } from './kit'
import { Pane, type ShellHost } from './pane'

type FlowFilter = 'all' | 'expense' | 'income' | 'other' | 'reimburse'

const FILTERS: readonly { value: FlowFilter; labelKey: MsgKey }[] = [
  { value: 'all', labelKey: 'bills.filter.all' },
  { value: 'expense', labelKey: 'settings.categories.kind.expense' },
  { value: 'income', labelKey: 'settings.categories.kind.income' },
  { value: 'other', labelKey: 'bills.filter.other' },
  { value: 'reimburse', labelKey: 'detail.reimb.pending' },
]

const DIMS: readonly { value: PeriodDim; labelKey: MsgKey }[] = [
  { value: 'day', labelKey: 'bills.dim.day' },
  { value: 'month', labelKey: 'bills.dim.month' },
  { value: 'year', labelKey: 'bills.dim.year' },
]

const FLOW_KEYS: Record<FlowType, MsgKey> = {
  expense: 'settings.categories.kind.expense',
  income: 'settings.categories.kind.income',
  refund: 'flow.refund',
  transfer: 'settings.categories.kind.transfer',
}

/** 模块级不能调 t()：加载时的语言会被固化，切到英文仍是中文 */
function flowLabelOf(flow: FlowType): string {
  return t(FLOW_KEYS[flow])
}

function weekNames(): string[] {
  return [
    t('bills.weekday.sun'),
    t('bills.weekday.mon'),
    t('bills.weekday.tue'),
    t('bills.weekday.wed'),
    t('bills.weekday.thu'),
    t('bills.weekday.fri'),
    t('bills.weekday.sat'),
  ]
}

/** 折叠是界面状态，不进账本、不跟仓库同步 */
const FOLD_STORAGE_KEY = 'bz-bill:year-fold'

/** 结余可以为负：只导了支出没导收入的月份，硬显示 0.00 会骗人 */
function signedCents(cents: number): string {
  return cents < 0 ? `-${formatCents(cents)}` : formatCents(cents)
}

function dayNameOf(date: string): string {
  const [, month, day] = date.split('-')
  return t('bills.dateLabel', { month: Number(month), day: Number(day) })
}

function weekNameOf(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  return weekNames()[new Date(year ?? 2000, (month ?? 1) - 1, day ?? 1).getDay()] ?? ''
}

export class BillsPane extends Pane {
  /** 重绘/卸载前要注销的 document click 监听（弹层关闭器） */
  private clickAway: ClickAway | null = null
  /** 当前页容器与期间数据：搜索/筛选变化时只重绘列表部分，保住输入框焦点 */
  private page: HTMLElement | null = null
  private periodEntries: Entry[] = []
  private keyword = ''
  private filter: FlowFilter = 'all'
  /** 当前时间维度：日 / 月 / 年 */
  private dim: PeriodDim = 'month'
  private anchor: PeriodAnchor = anchorOf(new Date())
  /**
   * 分类筛选。只对当前这一段生效：切维度、切期间时清空，
   * 否则用户会以为自己筛的是「全部账本」，其实只剩某个月。
   */
  private categoryFilter: string | null = null
  /** 分类条默认只露前四个，剩下的折叠 */
  private chipsExpanded = false
  /** 月份选择器正在翻的年份：点箭头只改候选年，不改当前期间 */
  private pickerYear = this.anchor.year
  /** 批量改分类：先勾几笔，再一次性挪过去 */
  private selectMode = false
  private selected = new Set<string>()
  /** 渲染序号，挡住 refresh() 与 onOpen() 的并发重绘 */
  private renderToken = 0

  /** 年视图里收起了哪些月，key 形如 `2026-11` */
  private foldedMonths = new Set<string>()
  /** 本地存储只读一次：之后以用户当前操作为准 */
  private foldLoaded = false
  /** 当前年视图里有账目的月份，倒序；「全部展开 / 收起」按它算 */
  private yearMonthKeys: string[] = []
  private foldButtons: { expand: HTMLButtonElement; collapse: HTMLButtonElement } | null = null

  constructor(plugin: BzBillPlugin, host: ShellHost, contentEl: HTMLElement) {
    super(plugin, host, contentEl)
  }

  override async onOpen(): Promise<void> {
    await this.render()
  }

  /** 提交入库或清空之后，已有的账单视图需要重新拉一遍数据 */
  override async refresh(): Promise<void> {
    await this.render()
  }

  private async render(): Promise<void> {
    // 渲染令牌：refresh() 与 onOpen() 会并发进来，两边都先 empty 再 await 取数，
    // 后回来的会把先回来的那份重画一遍——页面上就出现两套账单。只让最后发起的那个落地。
    const token = ++this.renderToken

    const entries = await this.plugin.repo.listEntries()
    if (token !== this.renderToken) return

    this.contentEl.addClass('bz-bills')
    const page = createPage(this.contentEl, 'bz-bills-page')

    if (entries.length === 0) {
      this.renderHead(page, null)
      emptyState(page, {
        icon: 'wallet',
        title: t('bills.empty.title'),
        desc: t('bills.head.emptyDesc2'),
        actions: (host) => {
          button(host, {
            label: t('bills.empty.action'),
            variant: 'ink',
            onClick: () => void this.host.go('review'),
          })
        },
      })
      return
    }

    const range = rangeOf(this.dim, this.anchor)
    const periodEntries = entries.filter(
      (entry) => entry.date >= range.from && entry.date <= range.to,
    )
    this.page = page
    this.periodEntries = periodEntries

    this.renderHead(page, periodEntries, entries.length)
    // 期间行和右侧的导出/月报/分析挤一行；分类筛选条挂在搜索栏下面，
    // 先把期间和搜索定下来，再看要从哪一类切进去
    this.renderPeriodBar(page, entries)
    this.renderToolbar(page)
    this.renderChips(page, periodEntries)
    this.renderFilterBar(page, periodEntries)

    const list = page.createDiv({ cls: 'bz-bills-body' })
    this.renderList(list, periodEntries)

    this.renderBatchOps(page, periodEntries)
  }

  /**
   * 搜索/筛选变化后的局部重绘：保留工具栏（含输入框与其焦点），
   * 只重建依赖关键词的分类条、筛选条和账单列表。
   */
  /** 挂弹层的 click-away 监听；重绘前先注销上一个，避免孤儿监听累积 */
  private bindClickAway(close: (event: MouseEvent) => void): void {
    this.cancelClickAway()
    this.clickAway = bindClickAway(document, window, close)
  }

  private cancelClickAway(): void {
    this.clickAway?.cancel()
    this.clickAway = null
  }

  override onunload(): void {
    this.cancelClickAway()
    super.onunload()
  }

  private refreshFiltered(): void {
    const page = this.page
    if (page === null) return
    this.cancelClickAway()
    // 批量操作栏必须留在最后：新建节点默认追加到末尾会把它顶到列表上面。
    const batchOps = page.querySelector('.bz-batch-ops')
    for (const cls of ['bz-cat-strip', 'bz-filter-bar', 'bz-bills-body']) {
      page.querySelector(`.${cls}`)?.remove()
    }
    // 顺序必须与 render() 一致，列表要在筛选条之后
    this.renderChips(page, this.periodEntries)
    if (batchOps !== null) page.insertBefore(page.lastElementChild ?? page, batchOps)
    this.renderFilterBar(page, this.periodEntries)
    if (batchOps !== null) page.insertBefore(page.lastElementChild ?? page, batchOps)
    const list = page.createDiv({ cls: 'bz-bills-body' })
    this.renderList(list, this.periodEntries)
    if (batchOps !== null) page.insertBefore(list, batchOps)
  }

  private renderHead(page: HTMLElement, periodEntries: Entry[] | null, total = 0): void {
    if (periodEntries === null) {
      pageHead(page, {
        eyebrow: t('nav.bills'),
        title: t('bills.head.emptyTitle'),
        accent: '',
        lede: t('bills.head.emptyLede2'),
      })
      return
    }

    const totals = totalsOf(periodEntries)
    const activeDays = Math.max(1, totals.activeDays)
    const avg = Math.round(totals.netExpenseCents / activeDays)
    const titleBase =
      this.dim === 'day'
        ? t('bills.head.titleDay')
        : this.dim === 'year'
          ? t('bills.head.titleYear')
          : t('bills.head.titleMonth')
    // 中文的「，」后面不需要空格，英文没有空格会粘在一起
    const title = locale() === 'zh' ? titleBase : `${titleBase} `

    pageHead(page, {
      eyebrow: t('bills.dim.allLabel', { n: total, period: periodLabel(this.dim, this.anchor) }),
      title,
      accent: t('bills.head.spentAccent', { amount: signedCents(totals.netExpenseCents) }),
      lede:
        t('bills.head.ledeDaily', {
          avg: signedCents(avg),
          income: formatCents(totals.incomeCents),
          balance: signedCents(totals.balanceCents),
        }) +
        (locale() === 'zh' ? '' : ' ') +
        (this.dim === 'year' ? t('bills.head.ledeMonth') : t('bills.head.ledeDay')),
    })
  }

  // ============================================================
  // 期间：日 / 月 / 年 + 跳转
  // ============================================================

  private renderPeriodBar(page: HTMLElement, entries: Entry[]): void {
    const bar = page.createDiv({ cls: 'bz-period' })
    // 左：日/月/年 + 这一段是哪一段；右：导出/月报/分析，一行摆平
    const side = bar.createDiv({ cls: 'bz-period-side' })

    const seg = side.createDiv({ cls: 'bz-seg' })
    for (const item of DIMS) {
      const tab = seg.createEl('button', {
        cls: item.value === this.dim ? 'is-active' : '',
        text: t(item.labelKey),
      })
      tab.type = 'button'
      tab.addEventListener('click', () => {
        if (this.dim === item.value) return
        this.dim = item.value
        // 换粒度等于换了「当前这一段」，筛选和勾选都不该跟过去
        this.categoryFilter = null
        this.chipsExpanded = false
        this.selected.clear()
        void this.render()
      })
    }

    const nav = side.createDiv({ cls: 'bz-period-nav' })

    const prev = nav.createEl('button', { cls: 'bz-period-arrow', text: '‹' })
    prev.type = 'button'
    prev.setAttribute('aria-label', t('bills.dim.prev'))
    prev.addEventListener('click', () => this.step(-1))

    const label = nav.createEl('button', {
      cls: 'bz-period-label',
      text: periodLabel(this.dim, this.anchor),
    })
    label.type = 'button'
    label.addEventListener('click', () => this.openPeriodPop(nav, entries))

    const next = nav.createEl('button', { cls: 'bz-period-arrow', text: '›' })
    next.type = 'button'
    next.setAttribute('aria-label', t('bills.dim.next'))
    next.addEventListener('click', () => this.step(1))

    this.renderPeriodActions(bar)
  }

  /**
   * 导出 / 月报 / 分析。宽的时候三个并排，窄了只剩图标，
   * 手机宽度收进「⋯」——不然三个按钮会被挤到第二行，孤零零吊在右边。
   */
  private renderPeriodActions(bar: HTMLElement): void {
    const actions = bar.createDiv({ cls: 'bz-period-actions' })
    // 窄下去只留图标，文字 span 会被藏起来，所以补 aria-label / title，
    // 不然三个图标谁也认不出是谁
    const action = (
      text: string,
      iconName: IconName,
      run: () => void,
      ink = false,
    ): void => {
      const element = button(actions, {
        label: text,
        icon: iconName,
        variant: ink ? 'ink' : undefined,
        onClick: run,
      })
      element.setAttribute('aria-label', text)
      element.setAttribute('title', text)
    }
    action(t('bills.btn.export'), 'download', () => void this.exportAll())
    action(t('bills.btn.report'), 'receipt', () => void this.exportReport())
    action(t('nav.insight'), 'chart', () => void this.host.go('insight'), true)

    const more = bar.createDiv({ cls: 'bz-period-more' })
    const toggle = more.createEl('button', { cls: 'bz-period-more-btn', text: '⋯' })
    toggle.type = 'button'
    toggle.setAttribute('aria-label', t('detail.moreActions'))

    const menu = more.createDiv({ cls: 'bz-period-more-menu' })
    const close = (event: MouseEvent): void => {
      if (more.contains(event.target as Node)) return
      menu.removeClass('is-open')
    }
    const item = (text: string, iconName: IconName, run: () => void): void => {
      const entry = menu.createEl('button', { cls: 'bz-period-more-item' })
      entry.type = 'button'
      icon(entry, iconName)
      entry.createSpan({ text })
      entry.addEventListener('click', () => {
        menu.removeClass('is-open')
        run()
      })
    }
    item(t('bills.btn.export'), 'download', () => void this.exportAll())
    item(t('bills.btn.report'), 'receipt', () => void this.exportReport())
    item(t('nav.insight'), 'chart', () => void this.host.go('insight'))

    toggle.addEventListener('click', (event) => {
      event.stopPropagation()
      if (menu.hasClass('is-open')) {
        menu.removeClass('is-open')
        this.cancelClickAway()
        return
      }
      menu.addClass('is-open')
      this.bindClickAway(close)
    })
  }

  private step(delta: number): void {
    this.anchor = stepAnchor(this.dim, this.anchor, delta)
    // 跨段之后旧筛选不再成立，直接清掉
    this.categoryFilter = null
    this.selected.clear()
    void this.render()
  }

  private yearBounds(entries: Entry[]): { min: number; max: number } {
    const years = yearsOf(entries)
    const current = new Date().getFullYear()
    return {
      min: years[0] ?? current,
      max: Math.max(years[years.length - 1] ?? current, current),
    }
  }

  private openPeriodPop(host: HTMLElement, entries: Entry[]): void {
    const existing = host.querySelector('.bz-period-pop')
    if (existing !== null) {
      existing.remove()
      return
    }

    const pop = host.createDiv({ cls: 'bz-period-pop' })

    if (this.dim === 'month') {
      this.pickerYear = this.anchor.year
      this.renderMonthPicker(pop, entries)
    } else if (this.dim === 'year') {
      this.renderYearPicker(pop, entries)
    } else {
      this.renderDayPicker(pop)
    }

    // 点外面关掉；延迟一帧绑定，避免这次点击立刻把它关掉
    const close = (event: MouseEvent): void => {
      if (pop.contains(event.target as Node)) return
      pop.remove()
    }
    this.bindClickAway(close)
  }

  private renderMonthPicker(pop: HTMLElement, entries: Entry[]): void {
    const { min, max } = this.yearBounds(entries)
    const yearRow = pop.createDiv({ cls: 'bz-period-year' })

    const prev = yearRow.createEl('button', { cls: 'bz-period-year-arrow', text: '‹' })
    prev.type = 'button'
    prev.addEventListener('click', () => {
      if (this.pickerYear <= min) return
      this.pickerYear -= 1
      pop.empty()
      this.renderMonthPicker(pop, entries)
    })

    yearRow.createSpan({ cls: 'bz-period-year-label', text: t('bills.yearLabel', { year: this.pickerYear }) })

    const next = yearRow.createEl('button', { cls: 'bz-period-year-arrow', text: '›' })
    next.type = 'button'
    next.addEventListener('click', () => {
      if (this.pickerYear >= max) return
      this.pickerYear += 1
      pop.empty()
      this.renderMonthPicker(pop, entries)
    })

    const grid = pop.createDiv({ cls: 'bz-period-months' })
    for (let month = 1; month <= 12; month += 1) {
      const active = month === this.anchor.month && this.pickerYear === this.anchor.year
      const button = grid.createEl('button', {
        cls: active ? 'is-active' : '',
        text: t('bills.monthLabel', { month }),
      })
      button.type = 'button'
      button.addEventListener('click', () => {
        this.anchor = clampAnchor({ year: this.pickerYear, month, day: this.anchor.day })
        this.categoryFilter = null
        void this.render()
      })
    }
  }

  private renderYearPicker(pop: HTMLElement, entries: Entry[]): void {
    const { min, max } = this.yearBounds(entries)
    const list = pop.createDiv({ cls: 'bz-period-years' })

    for (let year = max; year >= min; year -= 1) {
      const count = monthBuckets(entries, year).reduce((sum, item) => sum + item.count, 0)
      const button = list.createEl('button', {
        cls: year === this.anchor.year ? 'is-active' : '',
      })
      button.type = 'button'
      button.createSpan({ text: t('bills.yearLabel', { year }) })
      button.createSpan({ cls: 'bz-period-year-hint', text: t('bills.countLabel', { n: count }) })
      button.addEventListener('click', () => {
        this.anchor = { year, month: this.anchor.month, day: 1 }
        this.categoryFilter = null
        void this.render()
      })
    }
  }

  private renderDayPicker(pop: HTMLElement): void {
    const head = pop.createDiv({ cls: 'bz-period-year' })

    const shiftMonth = (delta: number): void => {
      const next = stepAnchor('month', this.anchor, delta)
      this.anchor = clampAnchor({
        year: next.year,
        month: next.month,
        day: Math.min(this.anchor.day, daysInMonth(next.year, next.month)),
      })
      pop.empty()
      this.renderDayPicker(pop)
    }

    const prev = head.createEl('button', { cls: 'bz-period-year-arrow', text: '‹' })
    prev.type = 'button'
    prev.addEventListener('click', () => shiftMonth(-1))

    head.createSpan({
      cls: 'bz-period-year-label',
      text: t('bills.anchorLabel', { year: this.anchor.year, month: this.anchor.month }),
    })

    const nextButton = head.createEl('button', { cls: 'bz-period-year-arrow', text: '›' })
    nextButton.type = 'button'
    nextButton.addEventListener('click', () => shiftMonth(1))

    const weekHead = pop.createDiv({ cls: 'bz-period-week' })
    for (const name of [
    t('bills.axis.mon'),
    t('bills.axis.tue'),
    t('bills.axis.wed'),
    t('bills.axis.thu'),
    t('bills.axis.fri'),
    t('bills.axis.sat'),
    t('bills.axis.sun'),
  ]) {
      weekHead.createSpan({ text: name })
    }

    const grid = pop.createDiv({ cls: 'bz-period-cal' })
    const first = new Date(this.anchor.year, this.anchor.month - 1, 1)
    const offset = (first.getDay() + 6) % 7
    for (let blank = 0; blank < offset; blank += 1) {
      grid.createEl('button', { cls: 'is-empty', text: '' })
    }

    const days = daysInMonth(this.anchor.year, this.anchor.month)
    for (let day = 1; day <= days; day += 1) {
      const active = day === this.anchor.day
      const button = grid.createEl('button', {
        cls: active ? 'is-active' : '',
        text: String(day),
      })
      button.type = 'button'
      button.addEventListener('click', () => {
        this.anchor = { year: this.anchor.year, month: this.anchor.month, day }
        this.categoryFilter = null
        void this.render()
      })
    }
  }

  // ============================================================
  // 分类筛选条
  // ============================================================

  private renderChips(page: HTMLElement, periodEntries: Entry[]): void {
    const buckets = categoryBuckets(periodEntries)
    const wrap = page.createDiv({ cls: 'bz-cat-strip' })

    const items = buckets.expense.map((bucket) => ({
      id: bucket.categoryId,
      label: this.plugin.categoryById(bucket.categoryId)?.name ?? t('bills.month.other'),
      cents: bucket.amountCents,
    }))
    if (buckets.incomeCents > 0) {
      items.push({ id: 'income', label: t('settings.categories.kind.income'), cents: buckets.incomeCents })
    }

    if (items.length === 0) {
      wrap.createSpan({ cls: 'bz-muted', text: t('bills.cat.noExpense') })
      return
    }

    const visible = this.chipsExpanded ? items : items.slice(0, 4)
    for (const item of visible) {
      const active = this.categoryFilter === item.id
      const button = wrap.createEl('button', {
        cls: `bz-chip bz-chip-btn${active ? ' is-active' : ''}${
          this.categoryFilter !== null && !active ? ' is-muted' : ''
        }`,
      })
      button.type = 'button'
      button.createSpan({ cls: 'bz-dot' })
      button.createSpan({ text: `${item.label} ${formatCents(item.cents)}` })
      button.addEventListener('click', () => {
        this.categoryFilter = active ? null : item.id
        this.selected.clear()
        void this.render()
      })
    }

    if (items.length > 4) {
      const more = wrap.createEl('button', { cls: 'bz-chip bz-chip-more' })
      more.type = 'button'
      more.textContent = this.chipsExpanded ? t('bills.cat.collapse') : t('bills.cat.more', { n: items.length - 4 })
      more.addEventListener('click', () => {
        this.chipsExpanded = !this.chipsExpanded
        void this.render()
      })
    }
  }

  private renderFilterBar(page: HTMLElement, periodEntries: Entry[]): void {
    if (this.categoryFilter === null) return

    const bar = page.createDiv({ cls: 'bz-filter-bar' })
    const rows = this.currentRows(periodEntries)
    const label =
      this.categoryFilter === 'income'
        ? t('settings.categories.kind.income')
        : this.plugin.categoryById(this.categoryFilter)?.name ?? t('bills.month.other')
    bar.createSpan({
      cls: 'bz-filter-text',
      text: t('bills.filter.only', { period: periodLabel(this.dim, this.anchor), label, n: rows.length }),
    })

    button(bar, {
      label: t('bills.filter.clear'),
      size: 'sm',
      variant: 'quiet',
      onClick: () => {
        this.categoryFilter = null
        this.selected.clear()
        void this.render()
      },
    })
  }

  private renderToolbar(page: HTMLElement): void {
    const toolbar = page.createDiv({ cls: 'bz-toolbar' })

    const search = toolbar.createEl('label', { cls: 'bz-search' })
    icon(search, 'search')
    const input = search.createEl('input', { type: 'text' })
    input.placeholder = t('bills.search.placeholder')
    input.value = this.keyword
    input.addEventListener('input', () => {
      this.keyword = input.value
      // 不整页重绘：createPage 会 empty() 掉输入框，焦点丢失后连续输入
      // 每敲一个字就得重新点一次。这里只重绘依赖关键词的分类条/筛选条/列表。
      this.refreshFiltered()
    })

    const seg = toolbar.createDiv({ cls: 'bz-seg' })
    for (const filter of FILTERS) {
      const tab = seg.createEl('button', {
        cls: filter.value === this.filter ? 'is-active' : '',
        text: t(filter.labelKey),
      })
      tab.type = 'button'
      tab.addEventListener('click', () => {
        this.filter = filter.value
        void this.render()
      })
    }

    button(toolbar, {
      label: this.selectMode ? t('bills.batch.exit') : t('bills.batch.enter'),
      size: 'sm',
      variant: 'quiet',
      onClick: () => {
        this.selectMode = !this.selectMode
        this.selected.clear()
        void this.render()
      },
    })
  }

  // ============================================================
  // 列表
  // ============================================================

  private matches(entry: Entry): boolean {
    const keyword = this.keyword.trim().toLowerCase()
    if (keyword !== '') {
      // 搜索框承诺「商户、备注、金额」，就真的把金额和日期也算进去：
      // 用户搜「128」多半是想找那笔 128 元的账，不是找名字里带 128 的商户
      const haystack =
        `${entry.merchant} ${entry.note ?? ''} ${entry.categoryId ?? ''} ` +
        `${entry.date} ${formatCents(entry.amountCents)} ${entry.amountCents / 100}`
      if (!haystack.toLowerCase().includes(keyword)) return false
    }
    if (this.filter === 'all') return true
    if (this.filter === 'expense') return entry.flowType === 'expense'
    if (this.filter === 'income') return entry.flowType === 'income'
    if (this.filter === 'reimburse') return entry.reimbursement === 'pending'
    return entry.flowType === 'refund' || entry.flowType === 'transfer'
  }

  /** 当前区间 + 分类 + 方向 + 搜索之后的账目，按时间倒序 */
  private currentRows(periodEntries: Entry[]): Entry[] {
    const rows = filterByCategory(periodEntries, this.categoryFilter).filter((entry) =>
      this.matches(entry),
    )
    return rows.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
  }

  private renderList(container: HTMLElement, periodEntries: Entry[]): void {
    container.empty()
    const rows = this.currentRows(periodEntries)

    if (rows.length === 0) {
      emptyState(container, {
        icon: 'search',
        title: this.categoryFilter !== null ? t('bills.empty.categoryTitle') : t('bills.empty.periodTitle'),
        desc:
          this.categoryFilter !== null
            ? t('bills.empty.categoryDesc')
            : t('bills.empty.periodDesc'),
      })
      return
    }

    if (this.dim === 'year') {
      this.renderYearView(container, rows)
      return
    }

    const byDay = new Map<string, Entry[]>()
    for (const entry of rows) {
      const bucket = byDay.get(entry.date)
      if (bucket) bucket.push(entry)
      else byDay.set(entry.date, [entry])
    }

    for (const day of [...byDay.keys()].sort((a, b) => b.localeCompare(a))) {
      this.renderDay(container, day, byDay.get(day) ?? [])
    }
  }

  private renderDay(container: HTMLElement, day: string, entries: Entry[]): void {
    const section = container.createDiv({ cls: 'bz-day' })
    const head = section.createDiv({ cls: 'bz-day-head' })
    head.createSpan({ cls: 'bz-day-name', text: dayNameOf(day) })
    head.createSpan({ cls: 'bz-day-week', text: weekNameOf(day) })

    const totals = totalsOf(entries)
    const net = totals.netExpenseCents
    head.createSpan({
      cls: 'bz-day-total',
      text: net !== 0
        ? t('bills.dayNet', { amount: signedCents(net) })
        : t('bills.dayIncome', { amount: formatCents(totals.incomeCents) }),
    })

    for (const entry of entries) this.renderBill(section, entry)
  }

  private renderBill(section: HTMLElement, entry: Entry): void {
    const row = section.createDiv({ cls: 'bz-bill' })

    if (this.selectMode) {
      row.addClass('is-select')
      const checkbox = row.createEl('input', { type: 'checkbox', cls: 'bz-batch-check' })
      checkbox.checked = this.selected.has(entry.id)
      checkbox.addEventListener('click', (event) => event.stopPropagation())
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) this.selected.add(entry.id)
        else this.selected.delete(entry.id)
      })
    }

    const tone =
      entry.flowType === 'income'
        ? ' is-info'
        : entry.flowType === 'refund' || entry.flowType === 'transfer'
          ? ' is-warm'
          : ''
    row.createDiv({
      cls: `bz-avatar${tone}`,
      text: (entry.merchant.trim()[0] ?? '·').toUpperCase(),
    })

    const main = row.createDiv({ cls: 'bz-bill-main' })
    const name = main.createDiv({ cls: 'bz-bill-name' })
    name.createSpan({ text: entry.merchant || t('home.noMerchant') })
    name.createSpan({ cls: 'bz-src', text: sourceName(entry.sourceRef.source) })

    const sub = main.createDiv({ cls: 'bz-bill-sub' })
    sub.createSpan({ text: formatShortTime(entry.occurredAt) })
    sub.createSpan({ cls: 'bz-sep' })
    const categoryId = entry.subCategoryId ?? entry.categoryId
    sub.createSpan({
      text: categoryId ? (this.plugin.categoryById(categoryId)?.name ?? t('home.uncategorized')) : t('home.uncategorized'),
    })

    // 标签与报销：出差垫付这类账不改变收支，但需要一眼看出「还没报」
    for (const tag of (entry.tags ?? []).slice(0, 3)) {
      sub.createSpan({ cls: 'bz-bill-tag', text: `#${tag}` })
    }
    if (entry.reimbursement === 'pending') {
      sub.createSpan({ cls: 'bz-bill-tag is-warn', text: t('detail.reimb.pending') })
    } else if (entry.reimbursement === 'done') {
      sub.createSpan({ cls: 'bz-bill-tag is-done', text: t('detail.reimb.done') })
    }

    const amount = row.createDiv({
      cls: `bz-bill-amount${entry.flowType === 'income' ? ' is-in' : ''}`,
    })
    amount.appendText(formatSigned(entry.amountCents, entry.flowType))
    amount.createEl('small', { text: flowLabelOf(entry.flowType) })

    // 整行可点：改金额/日期/商户、删除、看截图都在详情页
    row.addClass('is-clickable')
    row.addEventListener('click', () => {
      new BillDetailModal(this.app, this.plugin, entry, () => void this.render()).open()
    })
  }

  // ============================================================
  // 年视图：12 个月柱状 + 分类排行 + 月份行
  // ============================================================

  private renderYearView(container: HTMLElement, rows: Entry[]): void {
    const year = this.anchor.year
    const buckets = monthBuckets(rows, year)
    const max = Math.max(1, ...buckets.map((bucket) => bucket.expenseCents))

    const chart = container.createDiv({ cls: 'bz-year-chart' })
    const chartHead = chart.createDiv({ cls: 'bz-year-chart-head' })
    chartHead.createSpan({ cls: 'bz-year-chart-title', text: t('bills.chart.monthTitle') })
    chartHead.createSpan({ cls: 'bz-year-chart-hint', text: t('bills.chart.monthHint') })

    const bars = chart.createDiv({ cls: 'bz-year-bars' })
    for (const bucket of buckets) {
      const button = bars.createEl('button', { cls: 'bz-year-bar' })
      button.type = 'button'
      button.title = t('bills.monthRow', { month: bucket.month, amount: formatCents(bucket.expenseCents) })
      const fill = button.createEl('i')
      fill.style.height =
        bucket.expenseCents > 0
          ? `${Math.max(2, Math.round((bucket.expenseCents / max) * 100))}%`
          : '0%'
      button.addEventListener('click', () => {
        this.dim = 'month'
        this.anchor = { year, month: bucket.month, day: 1 }
        this.categoryFilter = null
        void this.render()
      })
    }

    const labels = chart.createDiv({ cls: 'bz-year-bar-labels' })
    for (const bucket of buckets) labels.createSpan({ text: String(bucket.month) })

    // 分类排行
    const ranked = categoryBuckets(rows).expense.slice(0, 8)
    if (ranked.length > 0) {
      const section = container.createDiv({ cls: 'bz-year-rank' })
      const head = section.createDiv({ cls: 'bz-year-chart-head' })
      head.createSpan({ cls: 'bz-year-chart-title', text: t('insight.cat.title') })
      head.createSpan({ cls: 'bz-year-chart-hint', text: t('insight.cat.hint') })

      const top = ranked[0]?.amountCents ?? 1
      for (const item of ranked) {
        const row = section.createDiv({ cls: 'bz-rank-row' })
        row.createSpan({
          cls: 'bz-rank-name',
          text: this.plugin.categoryById(item.categoryId)?.name ?? t('bills.month.other'),
        })
        const track = row.createDiv({ cls: 'bz-rank-track' })
        const fill = track.createDiv({ cls: 'bz-rank-fill' })
        fill.style.width = `${Math.max(2, Math.round((item.amountCents / top) * 100))}%`
        row.createSpan({ cls: 'bz-rank-amount', text: formatCents(item.amountCents) })
      }
    }

    // 月份行：点整行展开这个月的明细，右侧箭头进月视图
    const table = container.createDiv({ cls: 'bz-year-months' })
    const head = table.createDiv({ cls: 'bz-year-chart-head' })
    head.createSpan({ cls: 'bz-year-chart-title', text: t('bills.dim.byMonth') })

    const actions = head.createDiv({ cls: 'bz-year-month-actions' })
    const expandAll = button(actions, {
      label: t('bills.month.expandAll'),
      size: 'sm',
      variant: 'quiet',
      cls: 'bz-fold-btn',
      onClick: () => this.setAllFolded(false),
    })
    const collapseAll = button(actions, {
      label: t('bills.month.collapseAll'),
      size: 'sm',
      variant: 'quiet',
      cls: 'bz-fold-btn',
      onClick: () => this.setAllFolded(true),
    })
    this.foldButtons = { expand: expandAll, collapse: collapseAll }

    this.yearMonthKeys = buckets
      .filter((bucket) => bucket.count > 0)
      .map((bucket) => `${year}-${String(bucket.month).padStart(2, '0')}`)
    this.loadFold()

    for (let index = buckets.length - 1; index >= 0; index -= 1) {
      const bucket = buckets[index]
      if (bucket === undefined || bucket.count === 0) continue
      this.renderYearMonthRow(table, year, bucket, rows)
    }

    this.syncFoldButtons()
  }

  /** 年视图里的一行：拉手 + 月份 + 笔数/收入 + 支出 + 进入月视图 */
  private renderYearMonthRow(
    table: HTMLElement,
    year: number,
    bucket: MonthBucket,
    rows: Entry[],
  ): void {
    const key = `${year}-${String(bucket.month).padStart(2, '0')}`
    const folded = this.foldedMonths.has(key)

    const block = table.createDiv({
      cls: `bz-year-month-block${folded ? ' is-collapsed' : ''}`,
    })
    block.dataset.month = key

    const row = block.createDiv({ cls: 'bz-year-month-row' })
    row.setAttribute('role', 'button')
    row.setAttribute('aria-expanded', String(!folded))
    row.tabIndex = 0

    const caret = row.createSpan({ cls: 'bz-year-month-caret' })
    icon(caret, 'chevron-down')
    row.createSpan({ cls: 'bz-year-month-name', text: t('bills.monthLabel', { month: bucket.month }) })
    row.createSpan({
      cls: 'bz-year-month-meta',
      text:
        t('bills.countLabel', { n: bucket.count }) +
        (bucket.incomeCents > 0 ? t('bills.monthRowIncome', { amount: formatCents(bucket.incomeCents) }) : ''),
    })
    row.createSpan({
      cls: 'bz-year-month-amount',
      text: bucket.expenseCents > 0 ? formatCents(bucket.expenseCents) : '—',
    })

    const enter = row.createEl('button', { cls: 'bz-year-month-enter', text: '→' })
    enter.type = 'button'
    enter.setAttribute('aria-label', t('bills.dim.enter', { month: bucket.month }))
    enter.title = t('bills.dim.onlyMonth', { month: bucket.month })
    enter.addEventListener('click', (event) => {
      event.stopPropagation()
      this.openMonth(year, bucket.month)
    })

    row.addEventListener('click', () => this.toggleMonthFold(key))
    row.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      this.toggleMonthFold(key)
    })

    const body = block.createDiv({ cls: 'bz-year-month-body' })
    const inner = body.createDiv({ cls: 'bz-year-month-inner' })

    const monthText = String(bucket.month).padStart(2, '0')
    const monthEntries = rows.filter((entry) => entry.date.slice(5, 7) === monthText)
    if (monthEntries.length === 0) {
      inner.createDiv({ cls: 'bz-muted', text: t('bills.month.empty') })
    } else {
      for (const entry of monthEntries) this.renderBill(inner, entry)
    }
  }

  private openMonth(year: number, month: number): void {
    this.dim = 'month'
    this.anchor = { year, month, day: 1 }
    this.categoryFilter = null
    void this.render()
  }

  // ============================================================
  // 按月折叠
  // ============================================================

  private loadFold(): void {
    if (this.foldLoaded) return
    this.foldLoaded = true

    let raw: string | null = null
    try {
      raw = window.localStorage.getItem(FOLD_STORAGE_KEY)
    } catch {
      // 隐私模式或存储被禁用：不记忆，折叠本身照常可用
      raw = null
    }

    // 第一次进年视图默认全收起：先看全年汇总，想看明细再点开；
    // 存过就按存的来，用户上次怎么折的这次还怎么折
    this.foldedMonths =
      raw === null
        ? new Set(this.yearMonthKeys)
        : new Set(parseCollapsed(raw, this.yearMonthKeys))
  }

  private persistFold(): void {
    try {
      window.localStorage.setItem(
        FOLD_STORAGE_KEY,
        serializeCollapsed([...this.foldedMonths]),
      )
    } catch {
      /* 写不进去不影响本次浏览 */
    }
  }

  private toggleMonthFold(key: string): void {
    this.foldedMonths = new Set(toggleMonth([...this.foldedMonths], key))
    this.persistFold()
    this.applyFoldToDom()
    this.syncFoldButtons()
  }

  private setAllFolded(closed: boolean): void {
    this.foldedMonths = new Set(setAllCollapsed(this.yearMonthKeys, closed))
    this.persistFold()
    this.applyFoldToDom()
    this.syncFoldButtons()
  }

  private syncFoldButtons(): void {
    if (this.foldButtons === null) return
    const folded = [...this.foldedMonths]
    this.foldButtons.expand.disabled = allExpanded(this.yearMonthKeys, folded)
    this.foldButtons.collapse.disabled = allCollapsed(this.yearMonthKeys, folded)
  }

  /** 只改 class，不整页重绘：收起时得保住滚动位置 */
  private applyFoldToDom(): void {
    const blocks = this.contentEl.querySelectorAll<HTMLElement>('.bz-year-month-block')
    blocks.forEach((block) => {
      const key = block.dataset.month
      if (key === undefined) return
      const folded = this.foldedMonths.has(key)
      block.toggleClass('is-collapsed', folded)
      block.querySelector('.bz-year-month-row')?.setAttribute('aria-expanded', String(!folded))
    })
  }

  // ============================================================
  // 批量
  // ============================================================

  /** 批量操作条：勾了几笔、挪到哪个分类 */
  private renderBatchOps(page: HTMLElement, periodEntries: Entry[]): void {
    if (!this.selectMode) return

    const rows = this.currentRows(periodEntries)
    const bar = page.createDiv({ cls: 'bz-batch-ops' })
    const count = bar.createSpan({ cls: 'bz-batch-count', text: t('bills.batch.selected', { n: this.selected.size }) })

    const select = bar.createEl('select', { cls: 'bz-input bz-batch-cat' })
    fillCategoryOptions(select, this.plugin.allCategories())

    button(bar, {
      label: t('bills.batch.selectAll'),
      size: 'sm',
      variant: 'quiet',
      onClick: () => {
        for (const entry of rows) this.selected.add(entry.id)
        count.setText(t('bills.batch.selected', { n: this.selected.size }))
        void this.render()
      },
    })

    button(bar, {
      label: t('bills.batch.apply'),
      size: 'sm',
      variant: 'ink',
      disabled: this.selected.size === 0,
      onClick: () => {
        const picked = this.plugin.categoryById(select.value)
        if (picked === undefined) {
          new Notice(t('bills.batch.noCategory'))
          return
        }
        const patch = picked.parentId
          ? { categoryId: picked.parentId, subCategoryId: picked.id }
          : { categoryId: picked.id, subCategoryId: undefined }

        void (async () => {
          // 批量改分类：按分片合并写，逐条 updateEntry 会把同一个月重写 N 次
          await this.plugin.repo.updateEntries(
            [...this.selected].map((id) => ({ id, patch })),
          )
          new Notice(t('bills.batch.renamed', { n: this.selected.size, name: picked.name }))
          this.selected.clear()
          this.selectMode = false
          await this.render()
          void this.plugin.refreshViews()
        })()
      },
    })
  }

  /**
   * 月报：把目前选中的月份写成一篇可读的 Markdown 笔记。
   *
   * 和「导出」不同：导出是给机器/备份的固定格式，月报是给人翻的——
   * 收支、分类、商户、异常，一屏能看完。
   */
  private async exportReport(): Promise<void> {
    const selection = monthlyReportSelection(this.dim, this.anchor)
    if (selection === null) {
      new Notice(t('bills.notice.selectReportMonth'))
      return
    }
    const { month, from, to } = selection
    const all = await this.plugin.repo.listEntries()
    // Keep history available for cross-month links but only report the selected month.
    if (!all.some((entry) => entry.date >= from && entry.date <= to)) {
      new Notice(t('bills.notice.noReport'))
      return
    }

    const categoryNameMap: Record<string, string> = {}
    for (const category of this.plugin.allCategories()) {
      categoryNameMap[category.id] = category.name
    }

    try {
      const markdown = toMonthlyReport(all, month, { categoryNameMap, detailLimit: 200 })
      /* 路径固定用中文「账单」：这是数据目录约定，不跟界面语言走。
         换成 Bills 会让英文用户和老用户看到两套目录（见 core/export/markdown 的同一条注释）。 */
      const folder = '账单/报告'
      if (!(await this.app.vault.adapter.exists('账单'))) {
        await this.app.vault.adapter.mkdir('账单')
      }
      if (!(await this.app.vault.adapter.exists(folder))) {
        await this.app.vault.adapter.mkdir(folder)
      }
      const path = `${folder}/${month}.md`
      await this.app.vault.adapter.write(path, markdown)
      new Notice(t('bills.notice.reportWritten', { path }))
    } catch (error) {
      new Notice(t('bills.notice.reportFail2', { reason: error instanceof Error ? error.message : String(error) }))
    }
  }

  private async exportAll(entries?: Entry[]): Promise<void> {
    const all = entries ?? (await this.plugin.repo.listEntries())

    // 「导出」导的是当前看到的东西：期间、搜索、收支方向、分类筛选全部生效。
    // 想导全库就切到「全部」维度、清空搜索与分类筛选。
    const scoped =
      entries === undefined
        ? this.currentRows(
            all.filter((entry) => {
              const range = rangeOf(this.dim, this.anchor)
              return entry.date >= range.from && entry.date <= range.to
            }),
          )
        : all

    if (scoped.length === 0) {
      new Notice(t('bills.notice.noExport'))
      return
    }
    try {
      const categoryNameMap: Record<string, string> = {}
      for (const category of this.plugin.allCategories()) categoryNameMap[category.id] = category.name
      // 账户名要从库里读：只映射 external 会让导出文件里出现 acct_wechat_wallet
      // 这类内部 ID，用户拿到 md / csv 根本看不懂
      const accountNameMap: Record<string, string> = { external: t('settings.account.kind.external') }
      for (const account of await this.plugin.repo.listAccounts()) {
        /* 内置账户（微信零钱等）的 name 是入库时的中文原名，导出按当前界面语言取 */
        accountNameMap[account.id] = accountDisplayName(account)
      }

      const files = new Map<string, string>()
      if (this.plugin.settings.defaultExportFormat === 'markdown') {
        const markdown = toMarkdown(scoped, {
          monthFiles: true,
          includeSummary: true,
          categoryNameMap,
          accountNameMap,
        })
        for (const [path, content] of markdown) files.set(path, content)
      } else if (this.plugin.settings.defaultExportFormat === 'json') {
        files.set(
          '账单/export.json',
          toJson(scoped, {
            schemaVersion: 1,
            exportedAt: new Date().toISOString(),
            appVersion: this.plugin.manifest.version,
          }),
        )
      } else {
        files.set('账单/export.csv', toCsv(scoped, { categoryNameMap, accountNameMap }))
      }

      for (const [path, content] of files) {
        const folder = path.slice(0, path.lastIndexOf('/'))
        if (folder && !(await this.app.vault.adapter.exists(folder))) {
          await this.app.vault.adapter.mkdir(folder)
        }
        await this.app.vault.adapter.write(path, content)
      }

      new Notice(t('bills.notice.exported2', { n: scoped.length, files: files.size, folder: '账单' }))
    } catch (error) {
      new Notice(t('bills.notice.exportFail2', { reason: error instanceof Error ? error.message : String(error) }))
    }
  }
}
