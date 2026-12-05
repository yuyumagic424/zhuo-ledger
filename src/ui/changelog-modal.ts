/**
 * 更新日志弹窗 —— 与 bz Reader 的日志窗同一副骨架。
 *
 * 左栏版本时间轴 + 右栏单版正文（新增 / 体验优化 / 修复三段），
 * 移动端整篇文档流。DOM 类名和 Reader 的 settings-panel/changelog-note.ts
 * 一致（bz-chgn-*），样式也直接搬自它的 styles.css；数据是在线日志
 * （data/changelog），链接按本插件改。
 *
 * 所有文案与纯渲染都在 `./changelog-html`：那一层不 import obsidian，
 * 能在 Node 下测（语言切换、QQ 入口在英文界面隐藏这两条都有断言）。
 */

import { Modal, Notice, type App } from 'obsidian'

import {
  changelogStatus,
  currentChangelog,
  onChangelogChange,
  pickReleaseFor,
  refreshChangelog,
  type ChangelogRelease,
} from '../data/changelog'
import { QQ_GROUP_NUMBER, REPO_URL, openExternalUrl, purchaseUrl } from '../data/links'
import { currentPatrons } from '../data/patrons'
import { feedbackItems, roadmapThemes, sharedStats } from '../data/roadmap-filter'
import { currentRoadmapDoc, onRoadmapChange, refreshRoadmap } from '../data/roadmap'
import { isChineseUI, locale, t } from '../i18n/strings'
import {
  CLOSE_SVG,
  closeLabel,
  entryCount,
  footerLinksHtml,
  groupsHtml,
  headHtml,
  mobileHtml,
  railHtml,
  toolbarHtml,
  viewsHtml,
  type ToolbarData,
  type ViewsData,
} from './changelog-html'
import { confirmAction } from './confirm-modal'
import { trackModal } from './modal-registry'
import { SupportModal } from './support-modal'
import { replaceHtml, setHtml } from './dom'
import { hideNativeClose } from './native-close'

export class ChangelogModal extends Modal {
  private readonly focusVersion: string | null
  private off: () => void = () => undefined
  private releases: ChangelogRelease[] = []
  private active = 0
  private shell: HTMLElement | null = null
  private offRoadmap: () => void = () => undefined
  /** 卸载登记（见 ui/modal-registry）：插件禁用 / 重载时统一关掉 */
  private untrack: () => void = () => undefined
  private unhideNativeClose: () => void = () => undefined
  private view: 'roadmap' | 'feature' | 'bug' | null = null

  constructor(app: App, opts: { version?: string } = {}) {
    super(app)
    this.focusVersion = opts.version?.trim() || null
  }

  override onOpen(): void {
    this.untrack = trackModal(this)
    this.modalEl.addClass('bz-chg-note', 'bz-sp-skin')
    this.modalEl.addClass('bz-overlay-popup')
    /* 宿主自带的 × 和自绘的 × 并排像关不掉。observer 持续清理，
       不管原生按钮何时插入都只留自绘那一颗。 */
    this.unhideNativeClose = hideNativeClose(this.modalEl)
    this.contentEl.empty()
    const data = this.toolbarData()
    this.shell = createDiv()
    this.shell.className = 'bz-log-shell'
    /* 语言标记只给样式用：英文的域名与入口标签更长，窄列会截断 */
    this.shell.dataset.locale = locale()
    setHtml(this.shell,
      '<div class="bz-chgn bzs-chgn">' +
      '<aside class="bz-chgn-rail"></aside>' +
      '<main class="bz-chgn-pane">' +
      '<div class="bz-chgn-hd"></div>' +
      toolbarHtml(data) +
      '<div class="bz-chgn-wrap">' +
      '<div class="bz-chgn-fade-top"></div>' +
      '<div class="bz-chgn-body"></div>' +
      '<div class="bz-chgn-fade-bot"></div>' +
      '</div>' +
      /* 三视图放在 main 里面：main 是 flex 列，视图靠 flex:1 吃掉正文剩余高度。
         放到 main 外面会与 main 抢 grid 的第 2 列第 1 行，两块叠着画——2026-11-30
         真机就是这样：卡片直接压在版本号和统计卡上。 */
      viewsHtml(this.viewsData()) +
      '</main>' +
      `<footer class="bz-chgn-ft"><span class="bz-chgn-grow"></span>${footerLinksHtml(data.patrons)}</footer>` +
      `<button class="bz-chgn-close" type="button" aria-label="${closeLabel()}">${CLOSE_SVG}</button>` +
      '</div>' +
      '<div class="bz-chgn-m bzs-chgn-m">' +
      `<div class="bz-chgn-mbar"><div class="bz-chgn-mtitle">${t('changelog.title')}</div>` +
      `<button class="bz-chgn-close" type="button" aria-label="${closeLabel()}">${CLOSE_SVG}</button>` +
      '</div>' +
      /* 手机版也要统计条：三视图的入口（路线图 / 功能建议 / 问题反馈）就在这条上，
         少了它手机上根本切不到那三个视图。 */
      `<div class="bzs-chgn-mtop">${toolbarHtml(data)}</div>` +
      '<div class="bz-chgn-mpage"></div>' +
      viewsHtml(this.viewsData()) +
      `<div class="bz-chgn-mtools">${footerLinksHtml(data.patrons)}</div>` +
      '</div>',
    )

    this.contentEl.appendChild(this.shell)
    this.shell.querySelectorAll('.bz-chgn-close').forEach((button) => {
      button.addEventListener('click', () => this.close())
    })
    this.shell.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null
      const railButton = target?.closest<HTMLElement>('.bz-chgn-v')
      if (railButton !== null && railButton !== undefined) {
        this.active = Number(railButton.dataset.i ?? 0)
        this.paint()
        return
      }
      const viewButton = target?.closest<HTMLElement>('[data-view-btn]')
      if (viewButton !== null && viewButton !== undefined) {
        const next = viewButton.dataset.viewBtn as 'roadmap' | 'feature' | 'bug'
        this.view = this.view === next ? null : next
        this.applyView()
        return
      }
      const stat = target?.closest<HTMLElement>('[data-stat]')?.dataset.stat
      /* 三张卡问的是三件事，不能都开同一扇窗（2026-11-30 用户要求对齐 Reader）：
           打赏   → 直接看赞赏码与名单（英文界面没有赞赏码，只有两个出口）；
           高级用户 → 先问「去购买」，确认才离开 Obsidian；
           赞助人   → 先问「去赞助店」，确认才走。
         两个确认窗都用本插件自己的 ConfirmModal：Esc / 点遮罩都是取消，
         焦点默认落在取消上（与 Reader 的二次确认同一行为）。 */
      if (stat === 'reward') {
        new SupportModal(this.app).open()
        return
      }
      if (stat === 'pro' || stat === 'patrons') {
        this.confirmStore(stat)
        return
      }
      const act = target?.closest<HTMLElement>('[data-act]')?.dataset.act
      if (act === 'repo') openExternalUrl(REPO_URL)
      /* 英文界面不渲染这两个钮（见 changelog-html 的页脚）；这里再拦一道，
         挡住旧 DOM 或脚本直接点。 */
      if (act === 'qq' && isChineseUI()) void navigator.clipboard?.writeText(QQ_GROUP_NUMBER)
      if (act === 'video' && isChineseUI()) new Notice(t('tutorial.soon'), 6000)
      if (act === 'donate') new SupportModal(this.app).open()
    })

    this.paint()
    this.off = onChangelogChange(() => this.paint())
    this.offRoadmap = onRoadmapChange(() => this.paint())
    void refreshChangelog({ force: true }).then(() => this.paint())
    void refreshRoadmap(true).then(() => this.paint())
  }

  /** 顶部三张统计卡与三个入口的计数 */
  private toolbarData(): ToolbarData {
    const doc = currentRoadmapDoc()
    const stats = sharedStats(doc)
    return {
      reward: stats?.reward ?? 0,
      patrons: stats?.patrons ?? currentPatrons().length,
      roadmapCount: roadmapThemes(doc).reduce((sum, theme) => sum + theme.items.length, 0),
      featureCount: feedbackItems(doc, 'feature').length,
      bugCount: feedbackItems(doc, 'bug').length,
    }
  }

  private viewsData(): ViewsData {
    const doc = currentRoadmapDoc()
    return {
      themes: roadmapThemes(doc),
      feature: feedbackItems(doc, 'feature'),
      bug: feedbackItems(doc, 'bug'),
    }
  }

  /**
   * 统计卡 → 二次确认 → 店铺。
   *
   * 两张卡的区别只在文案：高级用户是「买码解锁」，赞助人是「打赏，不影响
   * 功能」。去处按界面语言分：简中走国内赞助店，其余走国际店（与 Reader
   * 同一口径）——海外用户打不开国内店铺。
   */
  private confirmStore(kind: 'pro' | 'patrons'): void {
    const buy = kind === 'pro'
    void confirmAction(this.app, {
      icon: buy ? 'star' : 'heart',
      title: t(buy ? 'chgn.buy.title' : 'chgn.support.title'),
      body: t(buy ? 'chgn.buy.desc' : 'chgn.support.desc'),
      confirmLabel: t(buy ? 'chgn.buy.ok' : 'chgn.support.ok'),
    }).then((ok) => {
      if (ok) openExternalUrl(purchaseUrl())
    })
  }

  private applyView(): void {
    const shell = this.shell
    if (shell === null) return
    for (const host of Array.from(shell.querySelectorAll<HTMLElement>('.bz-chgn, .bz-chgn-m'))) {
      if (this.view === null) host.removeAttribute('data-view')
      else host.setAttribute('data-view', this.view)
    }
    shell.querySelectorAll<HTMLElement>('[data-view-btn]').forEach((button) => {
      const on = button.dataset.viewBtn === this.view
      button.toggleClass('on', on)
      button.setAttribute('aria-pressed', String(on))
    })
  }

  private paint(): void {
    const shell = this.shell
    if (shell === null || !shell.isConnected) return

    const data = this.toolbarData()
    const toolbar = toolbarHtml(data)
    const statsHtml = toolbar.match(/<div class="bzs-chgn-mini" data-stats>[\s\S]*?<\/div>/)?.[0]
    const toolsHtml = toolbar.match(/<div class="bzs-chgn-tools" data-tools>([\s\S]*?)<\/div>/)?.[1]
    /* 桌面与手机各有一条统计条，两处都要换：只取 querySelector 的第一个，
       手机那条会一直停在打开时的 0（2026-11-30 真机就是这个症状）。 */
    for (const host of Array.from(shell.querySelectorAll<HTMLElement>('[data-stats]'))) {
      if (statsHtml !== undefined) replaceHtml(host, statsHtml)
    }
    for (const host of Array.from(shell.querySelectorAll<HTMLElement>('[data-tools]'))) {
      if (toolsHtml !== undefined) setHtml(host, toolsHtml)
    }
    for (const host of Array.from(shell.querySelectorAll<HTMLElement>('[data-views]'))) {
      replaceHtml(host, viewsHtml(this.viewsData()))
    }
    this.applyView()

    const all = currentChangelog().filter((release) => entryCount(release) > 0)
    this.releases = all
    const focus = this.focusVersion ? pickReleaseFor(all, this.focusVersion) : null
    const focusedIndex = focus ? all.indexOf(focus) : -1
    if (focusedIndex >= 0) this.active = focusedIndex
    if (this.active >= all.length) this.active = 0

    const rail = shell.querySelector<HTMLElement>('.bz-chgn-rail')
    const head = shell.querySelector<HTMLElement>('.bz-chgn-hd')
    const body = shell.querySelector<HTMLElement>('.bz-chgn-body')
    const mobile = shell.querySelector<HTMLElement>('.bz-chgn-mpage')
    const status = changelogStatus()
    const empty =
      all.length === 0
        ? status === 'loading'
          ? `<div class="bz-chgn-empty">${t('changelog.loading')}</div>`
          : status === 'failed'
            ? `<div class="bz-chgn-empty">${t('changelog.loadFailed')}</div>`
            : `<div class="bz-chgn-empty">${t('changelog.empty')}</div>`
        : ''

    if (rail !== null) setHtml(rail, all.length === 0 ? '' : railHtml(all, this.active))
    if (head !== null) {
      setHtml(head, all.length === 0 ? '' : headHtml(all[this.active]!, this.active === 0))
    }
    if (body !== null) setHtml(body, all.length === 0 ? empty : groupsHtml(all[this.active]!))
    if (mobile !== null) setHtml(mobile, all.length === 0 ? empty : mobileHtml(all))
  }

  override onClose(): void {
    this.unhideNativeClose()
    this.unhideNativeClose = () => undefined
    this.untrack()
    this.untrack = () => undefined
    this.off()
    this.offRoadmap()
    this.off = () => undefined
    this.offRoadmap = () => undefined
    this.shell = null
    this.contentEl.empty()
  }
}
