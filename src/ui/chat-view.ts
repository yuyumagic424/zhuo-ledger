/**
 * AI 对话视图：和专业模型客户端一样用，而不是嵌在统计页底部的一个输入框。
 *
 * 四件事决定它「像不像一个真对话框」：
 * 1. 流式输出——第一个字 1 秒内出现，用户知道模型在干活；
 * 2. Markdown 渲染——模型爱用列表和加粗，纯文本读起来是灾难；
 * 3. 会话管理——新建、切换、清空，且自动落盘，关掉 Obsidian 也不丢；
 * 4. 出错有话说——密钥错、余额不足、超时，都要原样告诉用户。
 *
 * 统计数字仍然由 `core/insight` 先算好再喂给模型（见 main.askLedgerAi），
 * 这里只负责把过程和结果画出来。
 */

import { MarkdownRenderer, Notice } from 'obsidian'

import { buildChartPayload, guessChartKind, parseChartSpec } from '../core/chart'
import {
  createChatSession,
  sessionTitle,
  upsertChatSession,
  type ChatMessageRecord,
  type ChatSession,
} from '../core/chat/session'
import { t, type MsgKey } from '../i18n/strings'
import { summarizeEntries } from '../core/insight'
import type { InsightSummary } from '../core/insight'
import type BzBillPlugin from '../main'
import { renderChart } from './chart'
import { confirmAction } from './confirm-modal'
import { button, icon, type IconName } from './kit'
import { Pane, type ShellHost } from './pane'

/** 剪贴板在移动端/非安全上下文可能没有，调用方不捕获 rejection 会炸成未处理错误 */
async function copyText(text: string): Promise<void> {
  if (navigator.clipboard === undefined) {
    new Notice(t('chat.copyFail'))
    return
  }
  try {
    await navigator.clipboard.writeText(text)
    new Notice(t('chat.copied'))
  } catch {
    new Notice(t('chat.copyFail'))
  }
}

/** 存文案 key，用时再取：模块级 t() 会把初始语言固化，切英文后仍是中文 */
const SUGGESTION_KEYS: MsgKey[] = [
  'chat.suggest.spend',
  'chat.suggest.subs',
  'chat.suggest.compare',
  'chat.suggest.review',
]

/** 历史浮层的分组：不按自然周，按「离现在多久」分，跨周也不会出现空组 */
function historyGroupOf(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return t('insight.head.from')

  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const gap = startOfToday - date.getTime()
  if (gap <= 0) return t('insight.head.to')
  if (gap < 7 * 24 * 60 * 60 * 1000) return t('chat.recent7')
  return t('insight.head.from')
}

function nowIso(): string {
  return new Date().toISOString()
}

function newId(): string {
  return `chat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

function clockText(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function dateText(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clockText(iso)}`
}

export class ChatPane extends Pane {
  private sessions: ChatSession[] = []
  private current: ChatSession | null = null

  private busy = false
  private stopped = false
  private streamText = ''

  /** 当前账本摘要：回答里的 `chart` 块要用它填数字 */
  private summary: InsightSummary | null = null
  /** 画过的图表清理函数。视图重绘前必须跑完，否则尺寸监听会漏在已拆的 DOM 上 */
  private chartDisposers: (() => void)[] = []

  private logEl: HTMLElement | null = null
  private streamEl: HTMLElement | null = null
  private inputEl: HTMLTextAreaElement | null = null
  private sendBtn: HTMLButtonElement | null = null
  private stopBtn: HTMLButtonElement | null = null
  private headTitle: HTMLElement | null = null
  private headMeta: HTMLElement | null = null

  /** 头部动画胶囊与历史浮层的状态 */
  private historyOpen = false
  private moreOpen = false
  private historyKeyword = ''
  /** 文档级的「点外面」「按 Esc」只绑一次，来回切页面不该累积监听 */
  private globalBound = false

  private topEl: HTMLElement | null = null
  private pipEl: HTMLElement | null = null
  private historyEl: HTMLElement | null = null
  private historyListEl: HTMLElement | null = null
  private historySearchEl: HTMLInputElement | null = null
  private historyBtn: HTMLButtonElement | null = null
  private historyCountEl: HTMLElement | null = null
  private moreMenuEl: HTMLElement | null = null

  constructor(plugin: BzBillPlugin, host: ShellHost, contentEl: HTMLElement) {
    super(plugin, host, contentEl)
  }

  override async onOpen(): Promise<void> {
    // 视图容器自己铺底色，滚动交给内部的 log，不要出现两层滚动条。
    // 同时挂 bz-page：设计 token（--bz-*）都定义在它上面，缺了这层
    // 用户气泡会变成「白字 + 透明底」，等于看不见。
    this.contentEl.addClass('bz-chat-view')
    this.contentEl.addClass('bz-page')
    this.bindGlobal()
    await this.reload()
  }

  override async refresh(): Promise<void> {
    await this.reload()
  }

  private async reload(): Promise<void> {
    const stored = await this.plugin.loadChatSessions()

    // 历史消息里的图每次重绘都要重画，所以摘要也得有。
    // 995 笔约 1ms，比缓存一份会过期的摘要更省心。
    this.summary = await this.computeSummary()

    if (this.current === null) {
      this.current = stored[0] ?? createChatSession(newId(), nowIso())
    }

    // 当前会话可能还没落盘（刚打开面板就 refresh 一次），必须补回列表：
    // 否则第二次 reload 会把 sessions 覆盖成空，历史下拉变成一个空白方块。
    const known = stored.some((session) => session.id === this.current?.id)
    this.sessions = known ? stored : upsertChatSession(stored, this.current)

    this.render()
  }

  // ============================================================
  // 结构
  // ============================================================

  private render(): void {
    // 上一轮的图表要先拆掉：Chartist 挂着尺寸监听，DOM 被清空后
    // 不 destroy 就等于每刷新一次漏一个观察器
    for (const dispose of this.chartDisposers) dispose()
    this.chartDisposers = []

    // 引用全部作废：下一轮 renderTop 会重建，旧节点留着只会把事件
    // 挂到已经不在文档里的按钮上
    this.topEl = null
    this.pipEl = null
    this.historyEl = null
    this.historyListEl = null
    this.historySearchEl = null
    this.historyBtn = null
    this.historyCountEl = null
    this.moreMenuEl = null
    // 流式回答的落点也在 root 里：重绘后旧节点已脱离文档，必须一起作废，
    // 否则在途 delta 会写进游离节点，界面上那条消息永远停在空白。
    this.logEl = null
    this.streamEl = null
    this.inputEl = null
    // 浮层跟着 DOM 一起重建，状态也必须回到关闭：否则下一轮点历史按钮
    // 会以为面板已经开着，第一下反而关不掉
    this.historyOpen = false
    this.moreOpen = false

    const root = this.contentEl
    root.empty()

    const page = root.createDiv({ cls: 'bz-chat-page' })
    this.renderTop(page)

    this.logEl = page.createDiv({ cls: 'bz-chat-log' })
    this.renderMessages(this.logEl)

    this.renderCompose(page)
  }

  private renderTop(page: HTMLElement): void {
    const header = page.createDiv({ cls: 'bz-chat-top' })
    this.topEl = header

    const left = header.createDiv({ cls: 'bz-chat-id' })
    left.createDiv({ cls: 'bz-eyebrow', text: t('chat.eyebrow') })
    this.headTitle = left.createDiv({ cls: 'bz-chat-title', text: this.current?.title ?? t('chat.newTitle') })
    this.headMeta = left.createDiv({ cls: 'bz-chat-meta' })

    // 三个动作装进一条胶囊里，白色滑块跟着鼠标走——这是「动画框」的全部秘密
    const actions = header.createDiv({ cls: 'bz-chat-actions' })
    // 滑块必须排在按钮前面：它靠 left / width 贴着按钮走，层级要压在按钮下面
    this.pipEl = actions.createSpan({ cls: 'bz-chat-pip' })

    const newBtn = this.actionButton(actions, 'plus', t('chat.newTitle'))
    newBtn.addEventListener('click', () => void this.newSession())

    const historyBtn = this.actionButton(actions, 'clock', t('chat.history.label'))
    this.historyBtn = historyBtn
    historyBtn.setAttribute('aria-expanded', 'false')
    this.historyCountEl = historyBtn.createSpan({ cls: 'bz-chat-act-count' })
    historyBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      this.toggleHistory(!this.historyOpen)
    })

    const moreBtn = actions.createEl('button', { cls: 'bz-chat-act is-icon' })
    moreBtn.type = 'button'
    moreBtn.setAttribute('aria-label', t('nav.more'))
    icon(moreBtn, 'more')
    moreBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      this.toggleMore(!this.moreOpen)
    })

    // 悬停与键盘聚焦都让滑块滑过去；点开面板后停在「历史」上
    for (const target of [newBtn, historyBtn]) {
      target.addEventListener('mouseenter', () => this.movePip(target))
      target.addEventListener('focus', () => this.movePip(target))
    }

    this.renderHistoryPanel(header)
    this.renderMoreMenu(header)

    this.updateHeader()
    this.updateHistoryCount()

    // 等一帧再量：刚插进 DOM 时 offsetLeft 还是 0
    window.requestAnimationFrame(() => this.movePip(this.historyBtn))
  }

  private actionButton(host: HTMLElement, iconName: IconName, label: string): HTMLButtonElement {
    const element = host.createEl('button', { cls: 'bz-chat-act' })
    element.type = 'button'
    icon(element, iconName)
    element.createSpan({ text: label })
    return element
  }

  private updateHeader(animateTitle = false): void {
    if (this.current === null) return
    if (this.headTitle !== null) {
      if (animateTitle) this.animateTitle(this.current.title)
      else this.headTitle.setText(this.current.title)
    }

    if (this.headMeta !== null) {
      const count = this.current.messages.filter((message) => message.content !== '').length
      const model = this.plugin.aiModelLabel()
      const keyed = this.plugin.aiConfigured()
      this.headMeta.setText(
        keyed
          ? t('chat.metaLine', { model, n: count })
          : t('chat.noKey'),
      )
      this.headMeta.toggleClass('is-warn', !keyed)
    }
  }

  // ============================================================
  // 头部：滑块 / 历史浮层 / 更多
  // ============================================================

  /** 滑块贴着当前按钮：宽度与位置都从按钮身上量，不写死像素 */
  private movePip(button: HTMLButtonElement | null): void {
    if (this.pipEl === null || button === null) return
    this.pipEl.style.left = `${button.offsetLeft}px`
    this.pipEl.style.width = `${button.offsetWidth}px`
    this.pipEl.addClass('is-visible')
  }

  private updateHistoryCount(): void {
    this.historyCountEl?.setText(String(this.sessions.length))
  }

  private renderHistoryPanel(header: HTMLElement): void {
    const panel = header.createDiv({ cls: 'bz-chat-history bz-hidden' })
    this.historyEl = panel

    const head = panel.createDiv({ cls: 'bz-chat-history-head' })
    head.createSpan({ text: t('chat.history.title') })
    head.createSpan({ cls: 'bz-chat-history-hint', text: t('chat.history.autosave') })

    const search = panel.createDiv({ cls: 'bz-chat-history-search' })
    icon(search, 'search')
    const input = search.createEl('input', { type: 'text' })
    input.placeholder = t('chat.history.search')
    input.value = this.historyKeyword
    this.historySearchEl = input
    input.addEventListener('input', () => {
      this.historyKeyword = input.value
      this.renderHistoryList()
    })
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      this.toggleHistory(false)
    })

    this.historyListEl = panel.createDiv({ cls: 'bz-chat-history-list' })

    const foot = panel.createDiv({ cls: 'bz-chat-history-foot' })
    foot.createSpan({ text: t('chat.history.count', { n: this.sessions.length }) })
    const fresh = foot.createEl('button', { text: t('chat.history.new') })
    fresh.type = 'button'
    fresh.addEventListener('click', (event) => {
      event.stopPropagation()
      void this.newSession()
    })

    this.renderHistoryList()
  }

  private renderHistoryList(): void {
    const list = this.historyListEl
    if (list === null) return
    list.empty()

    const keyword = this.historyKeyword.trim().toLowerCase()
    // 按更新时间倒序：不依赖存储顺序，从旧版本文件读回来也能排对
    const sessions = [...this.sessions]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .filter((session) => keyword === '' || session.title.toLowerCase().includes(keyword))

    if (sessions.length === 0) {
      list.createDiv({
        cls: 'bz-chat-history-note',
        text: keyword === '' ? t('chat.history.empty') : t('chat.history.noMatch'),
      })
      return
    }

    let lastGroup = ''
    for (const session of sessions) {
      const group = historyGroupOf(session.updatedAt)
      if (group !== lastGroup) {
        lastGroup = group
        list.createDiv({ cls: 'bz-chat-history-group', text: group })
      }

      const item = list.createEl('button', {
        cls: `bz-chat-history-item${session.id === this.current?.id ? ' is-current' : ''}`,
      })
      item.type = 'button'
      item.createSpan({ cls: 'bz-chat-history-title', text: session.title })
      item.createSpan({ cls: 'bz-chat-history-time', text: dateText(session.updatedAt) })
      const filled = session.messages.filter((message) => message.content !== '').length
      item.createSpan({ cls: 'bz-chat-history-meta', text: t('chat.history.messages', { n: filled }) })
      item.addEventListener('click', () => this.switchSession(session))
    }
  }

  private toggleHistory(open: boolean): void {
    this.historyOpen = open
    this.historyEl?.toggleClass('bz-hidden', !open)
    this.historyBtn?.toggleClass('is-active', open)
    this.historyBtn?.setAttribute('aria-expanded', String(open))

    if (open) {
      this.toggleMore(false)
      this.renderHistoryList()
      this.movePip(this.historyBtn)
      window.setTimeout(() => this.historySearchEl?.focus(), 30)
    } else {
      this.movePip(this.historyBtn)
    }
  }

  private renderMoreMenu(header: HTMLElement): void {
    const menu = header.createDiv({ cls: 'bz-chat-more bz-hidden' })
    this.moreMenuEl = menu

    const clear = menu.createEl('button', { text: t('chat.more.clear') })
    clear.type = 'button'
    clear.addEventListener('click', () => {
      this.toggleMore(false)
      void this.clearSession()
    })

    const copy = menu.createEl('button', { text: t('chat.more.copyLast') })
    copy.type = 'button'
    copy.addEventListener('click', () => {
      this.toggleMore(false)
      void this.copyLastAnswer()
    })
  }

  private toggleMore(open: boolean): void {
    this.moreOpen = open
    this.moreMenuEl?.toggleClass('bz-hidden', !open)
    if (open) this.toggleHistory(false)
  }

  /**
   * 切换会话只重画消息区，不重画整页。
   *
   * 整页重绘会把头部一起换掉，标题的过渡动画就没得做了——元素刚插进去
   * 就是最终状态，看起来像闪了一下。
   */
  private switchSession(session: ChatSession): void {
    if (this.busy) {
      new Notice(t('chat.busy'))
      return
    }

    this.current = session
    this.toggleHistory(false)
    this.toggleMore(false)
    if (this.logEl !== null) this.renderMessages(this.logEl)
    this.updateHeader(true)
    this.updateHistoryCount()
  }

  private async copyLastAnswer(): Promise<void> {
    const last = [...(this.current?.messages ?? [])]
      .reverse()
      .find((message) => message.role === 'assistant' && message.content.trim() !== '')
    if (last === undefined) {
      new Notice(t('chat.more.noAnswer'))
      return
    }

    await copyText(last.content)
  }

  private animateTitle(text: string): void {
    const element = this.headTitle
    if (element === null) return

    element.addClass('is-swapping')
    // 等淡出跑完再换字，换完立刻淡入：像翻页，不像闪一下
    window.setTimeout(() => {
      element.setText(text)
      window.requestAnimationFrame(() => element.removeClass('is-swapping'))
    }, 110)
  }

  /** 点空白处关浮层、Esc 关浮层：只挂一次，Component 卸载时自动回收 */
  private bindGlobal(): void {
    if (this.globalBound) return
    this.globalBound = true

    this.registerDomEvent(document, 'click', (event) => {
      const target = event.target as Node | null
      // 头部里面的点击交给各自的 handler，这里只管「点到外面」
      if (target !== null && this.topEl?.contains(target) === true) return
      if (this.historyOpen) this.toggleHistory(false)
      if (this.moreOpen) this.toggleMore(false)
    })

    this.registerDomEvent(document, 'keydown', (event) => {
      if (event.key !== 'Escape') return
      if (this.historyOpen) {
        event.stopPropagation()
        this.toggleHistory(false)
      }
      if (this.moreOpen) this.toggleMore(false)
    })
  }

  private renderMessages(log: HTMLElement): void {
    if (this.current === null) return

    if (this.current.messages.length === 0) {
      this.renderWelcome(log)
      return
    }

    for (const message of this.current.messages) {
      this.appendMessage(log, message)
    }
    this.scrollToEnd()
  }

  private renderWelcome(log: HTMLElement): void {
    const box = log.createDiv({ cls: 'bz-chat-hello' })
    const badge = box.createDiv({ cls: 'bz-chat-hello-icon' })
    icon(badge, 'message')

    box.createDiv({ cls: 'bz-chat-hello-title', text: t('chat.hello.title') })
    box.createDiv({
      cls: 'bz-chat-hello-desc',
      text: t('chat.hello.desc'),
    })

    const chips = box.createDiv({ cls: 'bz-chat-hello-chips' })
    for (const key of SUGGESTION_KEYS) {
      const question = t(key)
      const chip = chips.createEl('button', { cls: 'bz-chip', text: question })
      chip.type = 'button'
      chip.addEventListener('click', () => {
        if (this.inputEl === null) return
        this.inputEl.value = question
        void this.send(question)
      })
    }

    box.createDiv({
      cls: 'bz-chat-hello-foot',
      text: t('chat.composeHint'),
    })
  }

  /**
   * 追加一条消息，返回可以继续写内容的容器。
   *
   * 用户消息是气泡，助手消息是「头像 + Markdown 正文」，和主流客户端一致。
   */
  private appendMessage(
    container: HTMLElement,
    message: ChatMessageRecord,
    streaming = false,
  ): HTMLElement {
    const row = container.createDiv({
      cls: `bz-msg ${message.role === 'user' ? 'is-user' : 'is-ai'}${streaming ? ' is-streaming' : ''}`,
    })

    if (message.role === 'assistant') row.createDiv({ cls: 'bz-msg-avatar', text: 'bz' })

    const content = row.createDiv({ cls: 'bz-msg-content' })
    const bubble = content.createDiv({ cls: 'bz-msg-bubble' })

    if (message.role === 'user') {
      bubble.addClass('bz-msg-plain')
      bubble.setText(message.content)
      content.createDiv({ cls: 'bz-msg-time', text: clockText(message.at) })
      return bubble
    }

    const md = bubble.createDiv({ cls: 'bz-msg-md markdown-rendered' })

    if (streaming) {
      // 流式时不渲染 Markdown：每来一个字都重排一遍会把页面抖散
      md.addClass('is-streaming')
      md.setText(message.content)
      md.createSpan({ cls: 'bz-cursor' })
    } else if (message.content !== '') {
      void this.renderMarkdown(md, message.content)
    }

    const foot = content.createDiv({ cls: 'bz-msg-foot' })
    foot.createSpan({ cls: 'bz-msg-time', text: clockText(message.at) })
    if (message.content !== '') {
      const copy = foot.createEl('button', { cls: 'bz-msg-tool', text: t('chat.copy') })
      copy.type = 'button'
      copy.addEventListener('click', () => {
        void copyText(message.content)
      })
    }

    return md
  }

  /**
   * 渲染 Markdown，顺手把 ```chart 代码块换成图。
   *
   * 返回 true 表示这段文本里出现过 chart 块——无论最终画没画成。
   * 调用方据此决定要不要再补一张兜底图：模型已经点过图却画不出来时，
   * 再自动塞一张，等于替模型改主意。
   */
  private async renderMarkdown(el: HTMLElement, markdown: string): Promise<boolean> {
    el.empty()
    try {
      await MarkdownRenderer.render(this.app, markdown, el, '', this)
      return this.hydrateCharts(el)
    } catch {
      // 渲染器出问题也不能让回答消失：退回纯文本
      el.empty()
      el.addClass('bz-msg-plain')
      el.setText(markdown)
      return false
    }
  }

  private renderCompose(page: HTMLElement): void {
    const compose = page.createDiv({ cls: 'bz-chat-compose' })
    const box = compose.createDiv({ cls: 'bz-chat-box' })

    const input = box.createEl('textarea', { cls: 'bz-chat-input' })
    // 默认三行：一句话的提问不用先点一下才看得见输入区，长问题也有地方写
    input.rows = 3
    input.placeholder = t('chat.placeholder')
    this.inputEl = input
    this.autosize(input)

    input.addEventListener('input', () => this.autosize(input))

    const tools = box.createDiv({ cls: 'bz-chat-tools' })
    tools.createDiv({ cls: 'bz-chat-compose-hint', text: t('chat.localOnly') })

    this.stopBtn = button(tools, {
      label: t('chat.btn.stop'),
      icon: 'stop',
      variant: 'quiet',
      cls: 'bz-chat-stop bz-hidden',
      onClick: () => this.stop(),
    })

    this.sendBtn = button(tools, {
      label: t('chat.btn.send'),
      icon: 'send',
      variant: 'accent',
      onClick: () => this.submit(),
    })

    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return
      if (event.shiftKey) return
      event.preventDefault()
      this.submit()
    })

    if (this.busy) this.setBusy(true)
    window.setTimeout(() => input.focus(), 0)
  }

  /**
   * 三行是下限、八行是上限：上限再由 CSS 的 max-height 兜一次。
   *
   * 69 = 13.5px × 1.6 × 3 行 + 上下 padding，和 `.bz-chat-input` 的
   * min-height 对齐；两边写成同一个数，清空时才不会跳一下。
   */
  private autosize(input: HTMLTextAreaElement): void {
    const MIN = 69
    const MAX = 180
    input.setCssProps({ height: 'auto' })
    input.setCssProps({ height: `${Math.max(MIN, Math.min(MAX, input.scrollHeight))}px` })
  }

  private submit(): void {
    const input = this.inputEl
    if (input === null) return
    const question = input.value.trim()
    if (question === '' || this.busy) return
    input.value = ''
    input.setCssProps({ height: '69px' })
    void this.send(question)
  }

  // ============================================================
  // 发送 / 流式
  // ============================================================

  private async send(question: string): Promise<void> {
    const log = this.logEl
    if (log === null || this.current === null || this.busy) return

    this.busy = true
    this.stopped = false
    this.streamText = ''

    log.querySelector('.bz-chat-hello')?.remove()

    const userMessage: ChatMessageRecord = { role: 'user', content: question, at: nowIso() }
    this.current.messages.push(userMessage)
    this.appendMessage(log, userMessage)

    const placeholder: ChatMessageRecord = { role: 'assistant', content: '', at: nowIso() }
    this.current.messages.push(placeholder)
    this.streamEl = this.appendMessage(log, placeholder, true)
    this.streamEl.setText('')

    this.current.title = sessionTitle(this.current.messages)
    this.current.updatedAt = nowIso()
    this.sessions = upsertChatSession(this.sessions, this.current)
    this.updateHeader()
    this.updateHistoryCount()
    if (this.historyOpen) this.renderHistoryList()
    this.setBusy(true)
    this.scrollToEnd()

    try {
      // 历史不含刚插入的这条提问与占位回答
      const history = this.current.messages
        .slice(0, -2)
        .map((message) => ({ role: message.role, content: message.content }))

      const result = await this.plugin.askLedgerAi(question, history, (delta) => {
        if (this.stopped) return
        this.streamText += delta
        this.paintStream()
      })

      // 摘要跟着回答一起回来：图上的数字用它，不必再扫一遍账本
      this.summary = result.summary
      placeholder.content = this.stopped ? this.streamText : result.answer
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      placeholder.content = t('chat.fail.noAnswer', { reason: message })
      this.streamEl?.addClass('is-error')
      new Notice(t('chat.fail.error', { reason: message }))
    } finally {
      this.busy = false
      this.stopped = false
      this.setBusy(false)
      await this.finishStream(placeholder, question)
      this.current.updatedAt = nowIso()
      this.sessions = upsertChatSession(this.sessions, this.current)
      await this.plugin.saveChatSessions(this.sessions)
      this.updateHeader()
      this.updateHistoryCount()
    }
  }

  /** 流式阶段只写纯文本，保留换行由 CSS 负责 */
  private paintStream(): void {
    const el = this.streamEl
    if (el === null) return
    el.setText(this.streamText)
    this.scrollToEnd()
  }

  /** 结束后换成渲染后的 Markdown，并补上复制按钮 */
  private async finishStream(record: ChatMessageRecord, question: string): Promise<void> {
    const el = this.streamEl
    this.streamEl = null
    if (el === null) {
      // 请求在途时界面被重绘过（导入/切页），流节点已作废。回答内容此时
      // 已写进 record 并存盘，重绘一次才能让用户看到，否则那条永远空白。
      this.render()
      return
    }

    el.removeClass('is-streaming')
    el.parentElement?.parentElement?.removeClass('is-streaming')

    if (record.content.trim() !== '') {
      const hadChart = await this.renderMarkdown(el, record.content)
      // 模型没点图就替它点一张：问「钱花哪了」只回一段文字，是最常见的失望
      if (!hadChart) this.appendFallbackChart(el, question)
    } else {
      el.setText(t('chat.emptyAnswer'))
    }

    const contentEl = el.parentElement?.parentElement
    if (contentEl !== null && contentEl !== undefined) {
      const foot = contentEl.querySelector('.bz-msg-foot')
      if (foot !== null) {
        const copy = foot.createEl('button', { cls: 'bz-msg-tool', text: t('chat.copy') })
        copy.type = 'button'
        copy.addEventListener('click', () => {
          void copyText(record.content)
        })
      }
    }

    this.scrollToEnd()
  }

  private stop(): void {
    if (!this.busy) return
    this.stopped = true
    this.stopBtn?.addClass('bz-hidden')
    this.sendBtn?.removeClass('bz-hidden')
    new Notice(t('chat.stopped'))
  }

  private setBusy(busy: boolean): void {
    this.sendBtn?.toggleClass('bz-hidden', busy)
    this.stopBtn?.toggleClass('bz-hidden', !busy)
    if (this.sendBtn !== null) this.sendBtn.disabled = busy
  }

  private scrollToEnd(): void {
    const log = this.logEl
    if (log === null) return
    log.scrollTop = log.scrollHeight
  }

  // ============================================================
  // 图表
  // ============================================================

  private categoryNames(): Record<string, string> {
    const names: Record<string, string> = {}
    for (const category of this.plugin.allCategories()) names[category.id] = category.name
    return names
  }

  /** 重绘历史消息时要重算：图上的数字必须反映当前账本，不是三天前那份 */
  private async computeSummary(): Promise<InsightSummary | null> {
    try {
      const entries = await this.plugin.repo.listEntries()
      if (entries.length === 0) return null
      return summarizeEntries(entries, { now: nowIso(), categoryNames: this.categoryNames() })
    } catch {
      // 摘要算不出来只是没有图，不该让对话打不开
      return null
    }
  }

  /**
   * 把回答里的 ```chart 代码块换成真图。
   *
   * 返回 true 表示见过 chart 块（画没画成另说）。
   *
   * 无论成败都先把代码块撤掉：留着半截 JSON 或一句「数据不足」在对话里，
   * 比什么都不显示更难看。数据不够时，那段文字本来就是模型要说的话。
   */
  private hydrateCharts(el: HTMLElement): boolean {
    const blocks = Array.from(el.querySelectorAll('pre > code.language-chart'))
    if (blocks.length === 0) return false

    const summary = this.summary
    const names = this.categoryNames()

    for (const code of blocks) {
      const holder = code.closest('pre')
      if (holder === null) continue

      const host = createDiv()
      holder.replaceWith(host)

      if (summary === null) continue
      const spec = parseChartSpec(code.textContent ?? '')
      if (spec === null) continue

      const payload = buildChartPayload(spec, summary, { categoryNames: names })
      if (payload === null) continue

      this.chartDisposers.push(renderChart(host, payload))
    }

    return true
  }

  /** 模型没点图时按问题补一张；猜不准就什么都不加 */
  private appendFallbackChart(el: HTMLElement, question: string): void {
    const summary = this.summary
    if (summary === null) return

    const kind = guessChartKind(question)
    if (kind === null) return

    const payload = buildChartPayload({ kind }, summary, {
      categoryNames: this.categoryNames(),
    })
    if (payload === null) return

    this.chartDisposers.push(renderChart(el, payload))
  }

  // ============================================================
  // 会话
  // ============================================================

  private async newSession(): Promise<void> {
    if (this.busy) {
      new Notice(t('chat.busy'))
      return
    }
    // 当前会话还是空的就别再开一个，否则点两下会堆出一串空会话
    if (this.current !== null && this.current.messages.length === 0) return

    const session = createChatSession(newId(), nowIso())
    this.sessions = upsertChatSession(this.sessions, session)
    this.current = session
    await this.plugin.saveChatSessions(this.sessions)
    this.render()
  }

  private async clearSession(): Promise<void> {
    if (this.busy) {
      new Notice(t('chat.busy'))
      return
    }
    if (this.current === null || this.current.messages.length === 0) return

    const ok = await confirmAction(this.app, {
      title: t('confirm.clearChat.title'),
      body: t('confirm.clearChat.body'),
      confirmLabel: t('confirm.clearChat.ok'),
      danger: true,
      icon: 'trash',
    })
    if (!ok) return

    this.current.messages = []
    this.current.title = t('chat.newTitle')
    this.current.updatedAt = nowIso()
    this.sessions = upsertChatSession(this.sessions, this.current)
    await this.plugin.saveChatSessions(this.sessions)
    this.render()
    new Notice(t('chat.cleared'))
  }
}
