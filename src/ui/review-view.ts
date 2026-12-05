import { Notice } from 'obsidian'

import type { Category, ChangeRecord, Decision, ReviewTier, Txn } from '../core/model/types'
import { commitDecisions } from '../core/pipeline/commit'
import { reconcileImportedRefunds, type ImportResult } from '../core/pipeline/index'
import { applyChanges } from '../core/change/apply'
import { canSubmit, groupByMerchant, tierOf } from '../core/review/index'
import { choosePurchase, mergeManuallyLinkedPurchase, purchaseAmount, purchaseDate, selectManuallyLinkedPurchase } from '../core/purchase/reconcile'
import { chooseWechatTransfer, reviewedWechatTransferFlow } from '../core/review/wechat-transfer'
import type { MerchantGroup } from '../core/review/index'
import { saveMerchantRule } from '../core/classify/merchant-rule'
import { isChineseUI, locale, t, type MsgKey } from '../i18n/strings'
import type BzBillPlugin from '../main'
import {
  dropReasonText,
  formatCents,
  formatShortTime,
  formatSigned,
  sourceName,
} from './format'
import {
  button,
  createPage,
  emptyState,
  pageHead,
  stat,
  type ChipSpec,
} from './kit'
import { Pane, type ShellHost } from './pane'
import { confirmAction } from './confirm-modal'
import { FailureListModal } from './failure-list-modal'
import { TxnEditModal } from './txn-edit-modal'

/**
 * 没有信息量的交易描述：中英文账单都常见。
 *
 * 匹配时原文与小写各比一次，英文首字母大写的 "Consumption" 也能滤掉；
 * 只影响第二行要不要显示这句描述，不改变任何账目数据。
 */
function needsExplicitChoice(d: Decision): boolean {
  return d.action === 'unknown' && (d.issueGroup === 'wechat_transfer' ||
    d.issueGroup === 'purchase_review' || d.issueGroup === 'purchase_conflict')
}

function isPendingRefund(decision: Decision): boolean {
  return decision.issueGroup === 'refund_unpaired' && decision.action !== 'drop'
}

const NOISY_DESC = new Set([
  '消费', '支出', '收入', '其他', '交易', '转账', '退款',
  'consumption', 'expense', 'payment', 'income', 'other', 'transaction', 'transfer', 'refund',
])

/**
 * 用户亲手选分类后的置信度。
 *
 * 卡在 0.85：绿区门槛是 0.9，所以卡片留在黄区，用户可以继续改、可以点「确认本组」。
 * 设成 1 的后果是卡片当场从黄区消失，用户刚点完下拉就找不到刚才那一组了。
 */
const USER_PICKED_CONFIDENCE = 0.85

const TIER_META: Record<
  ReviewTier,
  { titleKey: MsgKey; hintKey: MsgKey; icon: string; tone: string }
> = {
  green: { titleKey: 'revi.tier.green.title', hintKey: 'revi.tier.green.hint', icon: '✓', tone: '' },
  orange: { titleKey: 'revi.tier.orange.title', hintKey: 'revi.tier.orange.hint', icon: '!', tone: 'is-info' },
  yellow: { titleKey: 'revi.tier.yellow.title', hintKey: 'revi.tier.yellow.hint', icon: '?', tone: 'is-warn' },
  red: { titleKey: 'revi.tier.red.title', hintKey: 'revi.tier.red.hint', icon: '×', tone: 'is-warn' },
}

const ACTION_LABEL_KEYS: Record<Decision['action'], MsgKey> = {
  accept: 'revi.action.accept',
  merge: 'revi.action.merge',
  drop: 'revi.action.drop',
  unknown: 'revi.action.unknown',
}

function actionLabel(action: Decision['action']): string {
  const key = ACTION_LABEL_KEYS[action]
  return key ? t(key) : action
}

/** 变更记录的一句话说明，用户不需要看到字段名 */
function describeChange(change: ChangeRecord): string {
  if (change.kind === 'amount_changed') {
    return t('revi.change.amount', {
      before: formatCents(Number(change.before.amountCents)),
      after: formatCents(Number(change.after.amountCents)),
    })
  }
  if (change.kind === 'direction_changed') {
    const dir = (value: unknown): string =>
      t(value === 'in' ? 'revi.change.income' : 'revi.change.expense')
    return t('revi.change.direction', { before: dir(change.before.direction), after: dir(change.after.direction) })
  }
  const next = t(change.after.flowType === 'refund' ? 'revi.change.flowAdded' : 'revi.change.flowUpdate')
  const status = t('revi.change.status', {
    before: typeof change.before.sourceStatus === 'string' ? change.before.sourceStatus || '—' : '—',
    after: typeof change.after.sourceStatus === 'string' ? change.after.sourceStatus || '—' : '—',
  })
  /* 中文用全角括号自带间距，英文的圆括号前要一个空格 */
  return status + (isChineseUI() ? '' : ' ') + t('revi.change.note', { text: next })
}

export class ReviewPane extends Pane {
  private decisions: Decision[] = []
  private decisionByTxnId = new Map<string, Decision>()
  private txns = new Map<string, Txn>()
  private renderedFor: ImportResult | null = null
  /** 当前查看第几批；导入多份文件时不会互相顶掉 */
  private batchIndex = 0
  /** 本次导入检测到的平台侧变更（金额/状态/方向），按批次过滤后显示 */
  private changes: ChangeRecord[] = []
  /** 「这批没有需要新增的账目」空态下，用户点了「看明细」就强制渲染明细 */
  private showEmptyDetail = false
  /** 拖拽监听只绑一次：contentEl 复用，重复 addEventListener 会让一次拖拽触发 N 次导入 */
  private dropBound = false
  /** 上一轮 AI 的结果摘要，常驻在 AI 栏里——Notice 两秒就消失，用户回头看不到 */
  private aiSummary: string | null = null
  constructor(plugin: BzBillPlugin, host: ShellHost, contentEl: HTMLElement) {
    super(plugin, host, contentEl)
  }

  override async onOpen(): Promise<void> {
    if (this.plugin.pendingImports.length === 0) {
      this.plugin.pendingImports = await this.plugin.restoreImports()
      this.batchIndex = Math.max(0, this.plugin.pendingImports.length - 1)
    }
    await this.reloadChanges()
    this.render()
  }

  private async reloadChanges(): Promise<void> {
    try {
      this.changes = (await this.plugin.repo.listChanges()).filter(
        (change) => change.state === 'detected',
      )
    } catch {
      this.changes = []
    }
  }

  /** 当前批；索引越界时退回最后一批，删批次后不会白屏 */
  private current(): ImportResult | null {
    const batches = this.plugin.pendingImports
    if (batches.length === 0) return null
    const index = Math.min(Math.max(0, this.batchIndex), batches.length - 1)
    return batches[index] ?? null
  }

  render(): void {
    const root = this.contentEl
    root.addClass('bz-bill-review')

    const result = this.current()
    if (!result) {
      this.renderEmpty(root)
      return
    }

    if (this.renderedFor !== result) {
      this.renderedFor = result
      // 直接引用 batch 里的 decision 对象：关掉标签页再打开时，用户的修改不能丢
      this.decisions = [...result.decisions]
      this.decisionByTxnId = new Map(this.decisions.map((decision) => [decision.txnId, decision]))
      this.txns = new Map(result.txns.map((txn) => [txn.id, txn]))
    }

    const page = createPage(root)
    this.renderHeader(page, result)
    this.renderChanges(page, result)
    this.renderBatchBar(page, result)
    this.renderAiReview(page)

    // 整批都没有要新增的账目时，不要装作有 995 笔待审核；
    // 但必须留一个「看明细」的入口，否则用户想把某笔改回「录入」都没有路。
    // 判断要用实时状态：用户把 accept 全改成 drop 之后也应该进空态。
    const nothingToAdd = this.decisions.every((decision) => decision.action === 'drop')
    if (nothingToAdd && !this.showEmptyDetail) {
      this.renderNothingToAdd(page, result)
      this.renderFooter(page)
      return
    }

    this.renderSections(page)
    this.renderFooter(page)
  }

  private renderNothingToAdd(page: HTMLElement, result: ImportResult): void {
    emptyState(page, {
      icon: 'check',
      title: t('revi.empty.nothing.title', { n: result.decisions.length }),
      desc: t('revi.empty.nothing.desc', { file: result.batch.fileName }),
      actions: (host) => {
        button(host, {
          label: t('revi.empty.nothing.detail'),
          variant: 'quiet',
          onClick: () => {
            this.showEmptyDetail = true
            this.render()
          },
        })
        button(host, {
          label: t('revi.empty.nothing.bills'),
          variant: 'ink',
          onClick: () => {
            void this.finishBatch(result, 'bills')
          },
        })
      },
    })
  }

  private renderEmpty(root: HTMLElement): void {
    const page = createPage(root)

    emptyState(page, {
      icon: 'receipt',
      title: t('revi.empty.import.title'),
      desc: t('revi.empty.import.desc'),
      actions: (host) => {
        button(host, {
          label: t('revi.empty.import.choose'),
          variant: 'ink',
          onClick: () => this.plugin.pickFile(),
        })
        button(host, {
          label: t('revi.empty.import.screenshot'),
          icon: 'image',
          onClick: () => this.plugin.openEntryModal('screenshot'),
        })
        button(host, {
          label: t('revi.empty.import.manual'),
          icon: 'plus',
          onClick: () => this.plugin.openEntryModal('manual'),
        })
      },
      footnote: t('revi.empty.import.footnote'),
    })

    if (!this.dropBound) {
      this.dropBound = true
      root.addEventListener('dragover', this.onDragOver)
      root.addEventListener('drop', this.onDrop)
    }
  }

  private readonly onDragOver = (event: DragEvent): void => {
    event.preventDefault()
  }

  private readonly onDrop = (event: DragEvent): void => {
    event.preventDefault()
    const file = event.dataTransfer?.files?.[0]
    if (!file) return
    void (async () => {
      try {
        const buffer = await file.arrayBuffer()
        const imported = await this.plugin.importFromBytes(file.name, new Uint8Array(buffer))
        new Notice(t('revi.notice.parsed', { n: imported.stats.parsed }))
        this.renderedFor = null
        this.render()
      } catch (error) {
        new Notice(
          t('revi.notice.importFail', {
            reason: error instanceof Error ? error.message : String(error),
          }),
        )
      }
    })()
  }

  private counts(): Record<Decision['action'], number> {
    const counts: Record<Decision['action'], number> = {
      accept: 0,
      merge: 0,
      drop: 0,
      unknown: 0,
    }
    for (const decision of this.decisions) counts[decision.action] += 1
    return counts
  }

  /** 决策变更落盘（防抖 300ms）：改一笔写一次盘，1000 笔会卡 */
  private persistTimer: number | null = null

  override onunload(): void {
    if (this.persistTimer !== null) {
      window.clearTimeout(this.persistTimer)
      this.persistTimer = null
      // 用户刚改完决策就切页/重载：防抖还没落地，立刻补写一次，别丢审核结果
      void this.plugin.persistImport()
    }
    super.onunload()
  }

  /**
   * 决策状态变了就落盘。
   *
   * `this.decisions` 里的对象就是 `pendingImports` 里那一份，改完不写盘的话，
   * 切个标签页或重载插件，用户审了半天的结果全丢。
   */
  private persistDecisions(): void {
    if (this.persistTimer !== null) window.clearTimeout(this.persistTimer)
    this.persistTimer = window.setTimeout(() => {
      this.persistTimer = null
      void this.plugin.persistImport()
    }, 300)
  }

  /** 需要用户再确认一次才能提交的笔数 */
  private waitingCount(): number {
    return this.decisions.filter(
      (decision) => tierOf(decision) !== 'green' && decision.state !== 'confirmed',
    ).length
  }

  /**
   * 平台侧变更：同一笔在两次导出之间金额/方向/状态变了。
   *
   * 只提示、不自动改：先导成功、后退款的情况，用户需要看到「原消费还在，
   * 退款另记一条冲销」，而不是原来的支出凭空消失。
   */
  private renderChanges(page: HTMLElement, result: ImportResult): void {
    const items = this.changes.filter((change) => change.batchId === result.batch.id)
    if (items.length === 0) return

    const section = page.createDiv({ cls: 'bz-changes' })
    const head = section.createDiv({ cls: 'bz-changes-head' })
    head.createSpan({ cls: 'bz-changes-title', text: t('revi.changes.title', { n: items.length }) })
    head.createSpan({ cls: 'bz-muted', text: t('revi.changes.hint') })

    for (const change of items) {
      const row = section.createDiv({ cls: 'bz-change' })
      const text = row.createDiv({ cls: 'bz-change-text' })
      text.createDiv({
        cls: 'bz-change-merchant',
        text: [
          change.before.merchant,
          change.after.merchant,
          t('detail.noMerchant'),
        ].find((v): v is string => typeof v === 'string' && v !== '') ?? '',
      })
      text.createDiv({ cls: 'bz-change-detail', text: describeChange(change) })

      const ops = row.createDiv({ cls: 'bz-change-ops' })
      button(ops, {
        label: t('revi.changes.apply'),
        size: 'sm',
        variant: 'ink',
        onClick: () => void this.applyChange(change),
      })
      button(ops, {
        label: t('revi.changes.ignore'),
        size: 'sm',
        variant: 'quiet',
        onClick: () => void this.ignoreChange(change),
      })
    }
  }

  private async applyChange(change: ChangeRecord): Promise<void> {
    const result = await applyChanges(this.plugin.repo, [change])
    if (result.applied === 0) {
      new Notice(t('revi.notice.changeDone'))
    } else {
      new Notice(
        t(change.kind === 'status_changed' && change.after.flowType === 'refund' ? 'revi.notice.changeRefund' : 'revi.notice.changeUpdated'),
      )
      await this.plugin.pairRefundsNow()
    }
    await this.reloadChanges()
    this.render()
    void this.plugin.refreshViews()
  }

  private async ignoreChange(change: ChangeRecord): Promise<void> {
    await this.plugin.repo.updateChange(change.id, { state: 'ignored' })
    this.changes = this.changes.filter((item) => item.id !== change.id)
    this.render()
  }

  /** AI 复核整批：只标分歧，不覆盖用户已选的分类 */
  private renderAiReview(page: HTMLElement): void {
    if (!this.plugin.aiConfigured()) return

    const bar = page.createDiv({ cls: 'bz-ai-bar' })
    const host = bar.createDiv({ cls: 'bz-head-actions' })
    const btn = button(host, {
      label: t('revi.ai.review'),
      variant: 'quiet',
      size: 'sm',
      onClick: () => void this.runAiReview(btn),
    })
    bar.createSpan({
      cls: 'bz-ai-note',
      text: t('revi.ai.reviewHint'),
    })
  }

  private async runAiReview(buttonEl: HTMLButtonElement): Promise<void> {
    buttonEl.disabled = true
    buttonEl.setText(t('revi.ai.reviewing'))
    try {
      const outcome = await this.plugin.runAiClassify(
        (done, total) => buttonEl.setText(t('revi.ai.reviewingN', { done, total })),
        'all',
        this.current() ?? undefined,
      )
      if (outcome === null) {
        new Notice(t('revi.notice.noRows'))
        return
      }
      this.renderedFor = null
      this.decisions = []
      this.txns.clear()
      this.decisionByTxnId.clear()
      this.render()
      new Notice(t('revi.notice.aiDiff'))
    } catch (error) {
      new Notice(
        t('revi.notice.aiFail', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      )
    } finally {
      buttonEl.disabled = false
      buttonEl.setText(t('revi.ai.review'))
    }
  }

  /** 多批共存时的切换条；只有一批时不占地方 */
  private renderBatchBar(page: HTMLElement, current: ImportResult): void {
    const batches = this.plugin.pendingImports
    if (batches.length <= 1) return

    const bar = page.createDiv({ cls: 'bz-batch-bar' })
    bar.createSpan({
      cls: 'bz-batch-label',
      text: t('revi.batch.pending', { n: batches.length, i: this.batchIndex + 1 }),
    })

    const select = bar.createEl('select', { cls: 'bz-input bz-batch-select' })
    select.setAttribute('aria-label', t('revi.batch.switch'))
    batches.forEach((batch, index) => {
      const option = select.createEl('option', {
        text: t('revi.batch.option', {
          i: index + 1,
          file: batch.batch.fileName,
          n: batch.batch.stats.parsed,
        }),
      })
      option.value = String(index)
      if (batch.batch.id === current.batch.id) option.selected = true
    })

    select.addEventListener('change', () => {
      this.batchIndex = Number(select.value)
      this.renderedFor = null
      this.decisions = []
      this.txns.clear()
      this.decisionByTxnId.clear()
      this.render()
    })
  }

  private renderHeader(page: HTMLElement, result: ImportResult): void {
    const counts = this.counts()
    const waiting = this.waitingCount()
    const chips: ChipSpec[] = [
      { label: sourceName(result.batch.source), dot: true },
      { label: result.batch.fileName },
    ]
    if (result.batch.periodFrom !== undefined && result.batch.periodTo !== undefined) {
      chips.push({ label: `${result.batch.periodFrom} — ${result.batch.periodTo}` })
    }
    chips.push({ label: t('revi.chip.count', { n: this.decisions.length }) })

    const failed = result.failedRows.length
    pageHead(page, {
      eyebrow: t('revi.head.eyebrow'),
      title: t('revi.head.title', { n: this.decisions.length }),
      accent: waiting > 0 ? t('revi.head.accentWaiting', { n: waiting }) : t('revi.head.accentAll'),
      lede: failed > 0 ? t('revi.head.ledeFailed', { n: failed }) : t('revi.head.ledeNormal'),
      chips,
      actions: (host) => {
        if (failed > 0) {
          button(host, {
            label: t('revi.head.viewFailed', { n: failed }),
            icon: 'alert',
            onClick: () => {
              new FailureListModal(this.app, this.plugin, result.batch, result.failedRows).open()
            },
          })
        }
        button(host, {
          label: t('revi.btn.screenshot'),
          icon: 'image',
          onClick: () => this.plugin.openEntryModal('screenshot'),
        })
        button(host, {
          label: t('revi.btn.manual'),
          icon: 'plus',
          onClick: () => this.plugin.openEntryModal('manual'),
        })
        button(host, {
          label: t('revi.btn.importMore'),
          icon: 'download',
          variant: 'ink',
          onClick: () => this.plugin.pickFile(),
        })
      },
    })

    const stats = page.createDiv({ cls: 'bz-stats' })
    stat(stats, t('revi.stat.accept'), counts.accept, 'accept')
    stat(stats, t('revi.stat.merge'), counts.merge, 'merge')
    stat(stats, t('revi.stat.drop'), counts.drop, 'drop')
    stat(stats, t('revi.stat.unknown'), counts.unknown, 'unknown')
  }

  private renderSections(page: HTMLElement): void {
    const buckets = new Map<ReviewTier, Decision[]>([
      ['red', []],
      ['yellow', []],
      ['orange', []],
      ['green', []],
    ])
    for (const decision of this.decisions) {
      buckets.get(tierOf(decision))?.push(decision)
    }

    for (const tier of ['red', 'yellow', 'orange', 'green'] as const) {
      const items = buckets.get(tier) ?? []
      if (items.length === 0) continue
      this.renderSection(page, tier, items)
    }
  }

  private renderSection(page: HTMLElement, tier: ReviewTier, items: Decision[]): void {
    const meta = TIER_META[tier]
    const section = page.createDiv({ cls: `bz-group ${meta.tone}`.trim() })

    const head = section.createDiv({ cls: 'bz-group-head' })
    const left = head.createDiv()
    const title = left.createDiv({ cls: 'bz-group-title' })
    title.createSpan({ cls: 'bz-group-mark', text: meta.icon })
    title.createSpan({ text: t('revi.group.title', { title: t(meta.titleKey), n: items.length }) })

    const confirmed = items.filter((item) => item.state === 'confirmed').length
    title.createSpan({
      cls: 'bz-group-progress',
      text:
        confirmed === items.length
          ? t('revi.group.allConfirmed')
          : t('revi.group.confirmed', { n: confirmed }),
    })
    left.createDiv({ cls: 'bz-group-sub', text: t(meta.hintKey) })

    const headActions = head.createDiv({ cls: 'bz-head-actions' })
    const confirmAll = button(headActions, {
      label: t(tier === 'yellow' ? 'revi.group.confirmAllPicked' : 'revi.group.confirmAll'),
      size: 'sm',
      onClick: () => {
        for (const decision of items) {
          if (needsExplicitChoice(decision)) continue
          if (decision.state !== 'confirmed') decision.state = 'confirmed'
        }
        this.persistDecisions()
        this.render()
      },
    })
    if (items.every((d) => d.state === 'confirmed' || needsExplicitChoice(d))) confirmAll.disabled = true

    // 黄区先分组：AI 栏要显示「多少个商户已经有分类了」，得先知道组
    const groups = tier === 'yellow' ? groupByMerchant([...this.txns.values()], items) : []

    // AI 入口必须在列表前面：追加到 section 末尾的话，170 笔卡片会把它挤到页尾
    if (tier === 'yellow') this.renderAiBar(section, items, groups)

    const list = section.createDiv({ cls: 'bz-list' })

    if (tier === 'yellow') {
      this.renderYellowList(list, items, groups)
    } else {
      const collapsed = items.length > 30
      const limit = collapsed ? 8 : items.length
      for (const decision of items.slice(0, limit)) {
        list.appendChild(this.renderRow(decision, tier))
      }

      if (collapsed) {
        // 一次 50 行，而不是「展开其余 475 笔」：后者会一次性建几百个节点，
        // 手机端直接卡住；分批至少让用户能看到自己在往哪走。
        let shown = limit
        const step = 50
        const more = button(section, {
          label: t('revi.group.more', { n: Math.min(step, items.length - shown) }),
          variant: 'quiet',
          size: 'sm',
          cls: 'bz-more',
          onClick: () => {
            const next = items.slice(shown, shown + step)
            for (const decision of next) list.appendChild(this.renderRow(decision, tier))
            shown += next.length
            if (shown >= items.length) more.remove()
            else more.setText(t('revi.group.more', { n: Math.min(step, items.length - shown) }))
          },
        })
      }
    }
  }

  /**
   * 黄色区渲染：先按商户聚成组，再把剩下的逐行画。
   *
   * 分组的价值不是省鼠标，是**让用户只做一次决定**。真实账单里 170 笔
   * 「商户未识别」只对应 81 个商户，逐行审核等于让用户对同一个「天豪」
   * 做 11 次一模一样的判断。
   */
  private renderYellowList(
    list: HTMLElement,
    items: Decision[],
    groups: MerchantGroup[],
  ): void {
    const grouped = new Set<string>()
    for (const group of groups) {
      for (const txnId of group.txnIds) grouped.add(txnId)
    }

    for (const group of groups) {
      list.appendChild(this.renderMerchantGroup(group))
    }

    const rest = items.filter((decision) => !grouped.has(decision.txnId))
    for (const decision of rest) {
      list.appendChild(this.renderRow(decision, 'yellow'))
    }
  }

  /** AI 入口：只在真的有商户名可认时才出现 */
  private renderAiBar(
    section: HTMLElement,
    items: Decision[],
    groups: MerchantGroup[],
  ): void {
    const candidates = items.filter(
      (decision) => decision.issueGroup === 'merchant_unknown' && decision.action === 'accept',
    )
    if (candidates.length === 0) return

    const merchantCount = new Set(
      candidates
        .map((decision) => this.txns.get(decision.txnId))
        .filter((txn): txn is Txn => txn !== undefined && txn.merchantKey !== '')
        .map((txn) => `${txn.flowType}\u0000${txn.merchantKey}`),
    ).size

    // 视图重建（切标签页、重载插件）之后 aiSummary 会丢，从数据里重新数一遍：
    // 用户得能看出来「AI 已经跑过了」，否则会重复点
    const answered = groups.filter((group) => group.categoryId !== undefined).length
    if (answered > 0) {
      const left = groups.length - answered
      this.aiSummary =
        left === 0
          ? t('revi.merchant.allAnswered', { n: answered })
          : t('revi.merchant.partial', { n: answered, left })
    }

    const bar = section.createDiv({ cls: 'bz-ai-bar' })
    const host = bar.createDiv({ cls: 'bz-head-actions' })
    const aiButton = button(host, {
      label: t('revi.merchant.run'),
      variant: 'ink',
      size: 'sm',
      onClick: () => void this.runAi(aiButton),
    })
    bar.createSpan({
      cls: this.aiSummary === null ? 'bz-ai-note' : 'bz-ai-summary',
      text:
        this.aiSummary === null
          ? t('revi.merchant.hint', { n: merchantCount })
          : this.aiSummary,
    })
  }

  private async runAi(buttonEl: HTMLButtonElement): Promise<void> {
    buttonEl.disabled = true
    buttonEl.setText(t('revi.merchant.running'))

    try {
      const outcome = await this.plugin.runAiClassify(
        (done, total) => {
          buttonEl.setText(t('revi.merchant.runningN', { done, total }))
        },
        'unknown',
        this.current() ?? undefined,
      )
      if (outcome === null) {
        new Notice(t('revi.notice.noMerchant'))
        return
      }

      const answered = outcome.suggestions.filter((item) => item.categoryId !== null).length
      const total = outcome.suggestions.length
      const left = total - answered
      const cached = outcome.batches === 0 ? t('revi.merchant.cached') : ''
      // 中文括号自带视觉间隔，英文需要一颗空格才不会贴在一起
      const gap = cached === '' || locale() === 'zh' ? '' : ' '
      this.aiSummary =
        left === 0
          ? t('revi.merchant.allAnswered', { n: total }) + gap + cached
          : t('revi.merchant.partial', { n: answered, left }) + gap + cached
      new Notice(t('revi.merchant.filled', { n: answered }))

      for (const warning of outcome.warnings) new Notice(warning)

      // txn / decision 都是新对象了，必须整页重建
      this.renderedFor = null
      this.render()
    } catch (error) {
      new Notice(
        t('revi.notice.aiClassifyFail', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      )
    } finally {
      buttonEl.disabled = false
      buttonEl.setText(t('revi.merchant.run'))
    }
  }

  /**
   * 一个商户的分组卡片。
   *
   * 组内明细只读：操作一律作用在整组上。想让某一笔走别的分类，
   * 就在下面逐行的列表里改——那是「非 merchant_unknown」的行该做的事。
   */
  private renderMerchantGroup(group: MerchantGroup): HTMLElement {
    const card = createDiv({ cls: 'bz-mgroup' })
    const states = group.txnIds.map((id) => this.decisionByTxnId.get(id)?.state)
    if (states.every((state) => state === 'confirmed')) card.addClass('is-confirmed')

    const head = card.createDiv({ cls: 'bz-mgroup-head' })
    head.createSpan({ cls: 'bz-mgroup-name', text: group.merchant || t('detail.noMerchant') })
    head.createSpan({ cls: 'bz-mgroup-meta', text: t('revi.mgroup.count', { n: group.count }) })
    if (group.uniformCents !== undefined && group.count > 1) {
      head.createSpan({
        cls: 'bz-mgroup-meta',
        text: t('revi.mgroup.uniform', { amount: formatCents(group.uniformCents) }),
      })
    }
    head.createSpan({
      cls: 'bz-mgroup-meta',
      text: t('revi.mgroup.total', { amount: formatCents(group.totalCents) }),
    })

    // 只有一笔时不值得展开，直接把时间写在标题行；
    // 多笔的显示「最近一次性发生在哪天」，不展开也能有个时间锚点
    if (group.count === 1) {
      const txn = this.txns.get(group.txnIds[0]!)
      if (txn !== undefined) {
        head.createSpan({ cls: 'bz-mgroup-when', text: formatShortTime(txn.occurredAt) })
      }
    } else {
      head.createSpan({ cls: 'bz-mgroup-when', text: t('revi.mgroup.last', { date: group.lastAt.slice(5, 10) }) })
    }

    const ops = card.createDiv({ cls: 'bz-mgroup-ops' })

    const select = ops.createEl('select', { cls: 'bz-pill is-cat' })
    this.fillCategoryOptions(select)
    // 组的 categoryId 只在「AI 给了建议」或「用户改过」时才存在，
    // 兜底值 cat_other 不会带上来，所以这里直接用它就行
    select.value = group.subCategoryId ?? group.categoryId ?? ''

    const first = this.decisionByTxnId.get(group.txnIds[0]!)
    if (group.categoryId !== undefined && first?.origin === 'ai') {
      ops.createSpan({ cls: 'bz-ai-tag', text: t('revi.mgroup.aiTag') })
    }

    const remember = ops.createEl('label', { cls: 'bz-remember' })
    const checkbox = remember.createEl('input', { type: 'checkbox' })
    checkbox.checked = true
    remember.createSpan({ text: t('revi.mgroup.remember') })
    // 窄屏放不下整句，只留「记住」——四个字差 48px，正好决定「展开」换不换行
    remember.createSpan({ text: t('revi.mgroup.rememberThis'), cls: 'bz-hide-narrow' })
    remember.setAttribute('title', t('revi.mgroup.rememberTip'))

    // 右下角操作区：「展开 N 笔」与「确认本组」并排，确认紧贴展开右侧。
    // 之前两个按钮各自 margin-left:auto，被 flex 平分到卡片两端，中间空一大片，
    // 用户得横跨半个卡片才能从「展开」摸到「确认」。
    const actions = ops.createDiv({ cls: 'bz-mgroup-actions' })
    if (group.count > 1) this.renderGroupDetail(card, actions, group)
    const confirm = button(actions, { label: t('revi.mgroup.confirm'), size: 'sm' })

    select.addEventListener('change', () => {
      const picked = this.plugin.categoryById(select.value)
      if (!picked) return
      for (const txnId of group.txnIds) {
        const txn = this.txns.get(txnId)
        if (txn === undefined) continue
        if (picked.parentId) {
          txn.categoryId = picked.parentId
          txn.subCategoryId = picked.id
        } else {
          txn.categoryId = picked.id
          delete txn.subCategoryId
        }
        const decision = this.decisionByTxnId.get(txnId)
        if (decision !== undefined) {
          decision.state = 'reviewing'
          // 不能设成 1：绿区门槛是 0.9，设 1 会让这组当场从黄区消失，
          // 用户「刚选完分类就找不到了」。留在黄区，点「确认本组」才落定。
          decision.confidence = USER_PICKED_CONFIDENCE
          // 用户亲手改过就不再是「AI 建议」：不改 origin 的话，
          // 重绘后标签会照着旧值又画出来
          decision.origin = 'user'
        }
      }
      this.persistDecisions()
      this.render()
    })

    confirm.addEventListener('click', () => {
      const picked = this.plugin.categoryById(select.value)
      if (!picked) {
        new Notice(t('revi.notice.pickCategory'))
        return
      }
      for (const txnId of group.txnIds) {
        const decision = this.decisionByTxnId.get(txnId)
        if (decision !== undefined) decision.state = 'confirmed'
      }
      if (checkbox.checked) void this.rememberMerchant(group, picked)
      this.persistDecisions()
      this.render()
    })

    return card
  }

  /**
   * 组内明细：只列时间与金额，帮用户想起「那天在这个商户买了什么」。
   *
   * 默认收起。81 个商户全展开的话，手机上滚十分钟也过不完；
   * 需要回忆线索时点一下展开，DOM 也是那时候才建。
   */
  private renderGroupDetail(card: HTMLElement, actions: HTMLElement, group: MerchantGroup): void {
    const toggle = button(actions, {
      label: t('revi.mgroup.expand', { n: group.count }),
      variant: 'quiet',
      size: 'sm',
    })
    const detail = card.createDiv({ cls: 'bz-mgroup-detail bz-hidden' })

    const rows = group.txnIds
      .map((id) => this.txns.get(id))
      .filter((txn): txn is Txn => txn !== undefined)
      .sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : a.occurredAt > b.occurredAt ? 1 : 0))

    let drawn = false
    toggle.addEventListener('click', () => {
      if (!drawn) {
        for (const txn of rows) {
          const line = detail.createDiv({ cls: 'bz-mgroup-line' })
          line.createSpan({ text: formatShortTime(txn.occurredAt) })
          line.createSpan({
            cls: 'bz-mgroup-line-amount',
            text: formatSigned(txn.amountCents, txn.flowType),
          })
        }
        drawn = true
      }
      const opening = detail.hasClass('bz-hidden')
      detail.toggleClass('bz-hidden', !opening)
      toggle.setText(
        opening
          ? t('revi.mgroup.collapse')
          : t('revi.mgroup.expand', { n: group.count }),
      )
    })
  }

  private async rememberMerchant(
    group: MerchantGroup,
    picked: Pick<Category, 'id' | 'parentId'>,
  ): Promise<void> {
    try {
      await saveMerchantRule(this.plugin.repo, group.merchantKey, picked)
    } catch {
      new Notice(t('revi.notice.ruleFail'))
    }
  }

  private noteText(decision: Decision, txn: Txn): string {
    if (isPendingRefund(decision)) return t('reason.refundUnpaired')
    if (decision.issueGroup === 'wechat_transfer' && decision.action === 'unknown') return t('reason.wechatTransfer')
    if (decision.issueGroup === 'purchase_conflict') return t('reason.purchaseConflict')
    if (decision.issueGroup === 'purchase_review' && decision.action !== 'drop') {
      const previous = decision.purchaseUpdate?.expected
      if (previous !== undefined) {
        const manual = decision.purchaseUpdate?.manual && previous.purchase && txn.purchase
          ? mergeManuallyLinkedPurchase(previous.purchase, txn.purchase) : null
        if (manual) return t('revi.purchase.manualPreview', {
          date: previous.date, amount: formatCents(previous.amountCents),
          nextDate: purchaseDate(manual, txn.occurredAt).slice(0, 10),
          nextAmount: formatCents(purchaseAmount(manual, txn.amountCents)),
        })
        return t('revi.purchase.before', { date: previous.date, amount: formatCents(previous.amountCents) })
      }
      return t(txn.purchase?.orderedAt ? 'reason.purchaseOrder' : 'reason.purchasePayment')
    }
    if (decision.action === 'drop') {
      return dropReasonText(decision.dropReason) || decision.reasonText || t('revi.reason.notInTotals')
    }
    if (decision.action === 'merge') return t('revi.reason.merged')
    if (decision.confidence < 0.75) {
      return t('revi.reason.pendingCat', { n: Math.round(decision.confidence * 100) })
    }
    const category = txn.subCategoryId ?? txn.categoryId
    return category ? '' : t('home.uncategorized')
  }

  private renderRow(decision: Decision, tier: ReviewTier): HTMLElement {
    const txn = this.txns.get(decision.txnId)
    const row = createDiv({ cls: 'bz-txn' })
    if (decision.state === 'confirmed') row.addClass('is-confirmed')

    if (!txn) {
      row.createSpan({ cls: 'bz-txn-merchant', text: t('revi.txn.missing', { id: decision.txnId }) })
      return row
    }

    row.createDiv({ cls: 'bz-txn-time', text: formatShortTime(txn.occurredAt) })

    const merchant = row.createDiv({ cls: 'bz-txn-merchant' })
    merchant.createEl('strong', { text: txn.merchant || t('detail.noMerchant') })

    // 第二行放「从哪来 · 是什么 · 要留意什么」，删掉原来那列窄窄的备注：
    // 备注只有 130px，一长就截断，用户永远看不到结论。
    // 「消费」「支出」这类描述等于没说，别占地方；英文账单的同类描述一并滤掉。
    const desc = (txn.description ?? txn.payMethod ?? '').trim()
    const noisy = NOISY_DESC.has(desc) || NOISY_DESC.has(desc.toLowerCase())
    const subParts = [
      sourceName(txn.sourceRef.source),
      noisy ? '' : desc,
      this.noteText(decision, txn),
    ].filter((part) => part !== '')
    merchant.createSpan({ text: subParts.join(' · ') })

    const previousPurchase = decision.purchaseUpdate?.manual ? decision.purchaseUpdate.expected.purchase : undefined
    const linkedPurchase = previousPurchase && txn.purchase ? mergeManuallyLinkedPurchase(previousPurchase, txn.purchase) : null
    const displayAmount = linkedPurchase ? purchaseAmount(linkedPurchase, txn.amountCents) : txn.amountCents
    const displayFlow = decision.issueGroup === 'wechat_transfer' ? reviewedWechatTransferFlow(txn) : txn.flowType
    const income = displayFlow === 'income' || displayFlow === 'refund'
    const amountEl = row.createDiv({
      cls: `bz-txn-amount${income ? ' is-in' : ''}`,
      text: formatSigned(displayAmount, displayFlow),
    })
    // OCR 认错金额是常态：点金额就能改，不必先入库再去账单页返工
    if (!txn.purchase) {
      amountEl.addClass('is-editable')
      amountEl.setAttribute('title', t('revi.amountTip'))
      amountEl.addEventListener('click', () => {
        new TxnEditModal(this.app, this.plugin, txn, () => this.render()).open()
      })
    }

    const catWrap = row.createDiv({ cls: 'bz-txn-cat' })
    const catSelect = catWrap.createEl('select', { cls: 'bz-pill is-cat' })
    this.fillCategoryOptions(catSelect)
    catSelect.value = txn.subCategoryId ?? txn.categoryId ?? ''
    catSelect.disabled = decision.purchaseUpdate !== undefined || decision.action === 'drop' || (decision.issueGroup === 'wechat_transfer' && decision.action !== 'accept')
    catSelect.setAttribute('aria-label', t('revi.category'))
    catSelect.addEventListener('change', () => {
      const picked = this.plugin.categoryById(catSelect.value)
      if (!picked) return
      if (picked.parentId) {
        txn.categoryId = picked.parentId
        txn.subCategoryId = picked.id
      } else {
        txn.categoryId = picked.id
        delete txn.subCategoryId
      }
      if (decision.issueGroup !== 'wechat_transfer' && decision.issueGroup !== 'purchase_review') decision.state = 'reviewing'
      decision.confidence = 1
      // 逐行的行没有「确认」这个动作，改分类本身就是「我处理完了」的信号，
      // 所以这里仍然推满置信度让它离开黄区；分组卡片另有一套（见 USER_PICKED_CONFIDENCE）
      this.persistDecisions()
      this.render()
    })

    const statusWrap = row.createDiv({ cls: 'bz-txn-status' })
    if (decision.issueGroup === 'purchase_review' && decision.purchaseOptions?.length) {
      const link = statusWrap.createEl('select', { cls: 'bz-pill' })
      link.setAttribute('aria-label', t('revi.purchase.link'))
      const blank = link.createEl('option', { text: t('revi.purchase.link') })
      blank.value = ''
      for (const entry of decision.purchaseOptions) {
        const option = link.createEl('option', { text: `${entry.date} · ${entry.merchant} · ¥${formatCents(entry.amountCents)}` })
        option.value = entry.id
      }
      link.value = decision.purchaseUpdate?.id ?? ''
      link.addEventListener('change', () => {
        selectManuallyLinkedPurchase(decision, link.value)
        this.persistDecisions()
        this.render()
      })
    }
    const select = statusWrap.createEl('select', { cls: 'bz-pill' })
    select.setAttribute('aria-label', t('revi.howto'))
    for (const action of ['accept', 'merge', 'drop', 'unknown'] as const) {
      if (decision.issueGroup === 'refund_unpaired' && action !== 'drop' && action !== 'unknown') continue
      if (decision.issueGroup === 'wechat_transfer' && action === 'merge') continue
      if (decision.issueGroup === 'purchase_review' && action === 'merge') continue
      if (decision.issueGroup === 'purchase_conflict' && action !== 'drop' && action !== 'unknown') continue
      const label = decision.purchaseUpdate && action === 'accept' ? t('revi.purchase.useExisting')
        : action === 'accept' && decision.purchaseOptions?.length ? t('revi.purchase.separate')
        : decision.issueGroup !== 'wechat_transfer' ? actionLabel(action)
        : action === 'accept' ? t(income ? 'revi.transfer.income' : 'revi.transfer.expense')
        : action === 'drop' ? t('revi.transfer.skip') : t('revi.transfer.pending')
      const option = select.createEl('option', { text: label })
      option.value = action
      if (decision.action === action) option.selected = true
    }
    select.addEventListener('change', () => {
      const value = select.value as Decision['action']
      if ((decision.issueGroup === 'purchase_review' || decision.issueGroup === 'purchase_conflict') && value !== 'merge') {
        choosePurchase(decision, value)
        this.persistDecisions()
        this.render()
        return
      }
      if (decision.issueGroup === 'wechat_transfer' && value !== 'merge') {
        chooseWechatTransfer(decision, value)
        this.persistDecisions()
        this.render()
        return
      }
      decision.action = value
      decision.state = 'reviewing'
      decision.locked = true
      // 改了动作就把旧理由清掉，否则「录入」的行还挂着「商户未识别」之类的删除理由
      if (value !== 'drop') {
        delete decision.dropReason
        delete decision.reasonText
      }
      if (value !== 'merge') {
        delete decision.mergeGroupId
        delete decision.candidates
      }
      // 改了动作会让分档变化，整页重排
      this.persistDecisions()
      this.render()
    })

    row.setAttribute('data-tier', tier)
    return row
  }

  /** 分类下拉：一级分组 + 二级选项，构造一次可复用；含自定义分类 */
  private fillCategoryOptions(select: HTMLSelectElement): void {
    const none = select.createEl('option', { text: t('detail.noCategory') })
    none.value = ''
    const categories = this.plugin.allCategories()
    for (const top of categories) {
      if (top.parentId) continue
      const children = categories.filter((category) => category.parentId === top.id)
      if (children.length === 0) {
        const option = select.createEl('option', { text: top.name })
        option.value = top.id
        continue
      }
      const group = select.createEl('optgroup', { attr: { label: top.name } })
      // 一级分类本身也要能选，否则 txn.categoryId 落在一级上时下拉匹配不到、显示空白。
      // 选项文字直接用分类名：加「（不限）」的话，选中之后那一格会显示成
      // 「购物（不限）」，看着像还没选完。
      const topOption = group.createEl('option', { text: top.name })
      topOption.value = top.id
      for (const child of children) {
        const option = group.createEl('option', { text: child.name })
        option.value = child.id
      }
    }
  }

  private renderFooter(page: HTMLElement): void {
    const footer = page.createDiv({ cls: 'bz-footbar' })
    const readyDecisions = this.decisions.filter((decision) => !isPendingRefund(decision))
    const ready = readyDecisions.length > 0 && canSubmit(
      readyDecisions.map((decision) => ({
        tier: tierOf(decision),
        state: decision.state,
      })),
    )

    // 绿区不用点确认也算「将写入」，否则全绿批次 footer 会显示「将写入 0 笔」
    const accepted = this.decisions.filter(
      (decision) =>
        decision.action === 'accept' &&
        (decision.state === 'confirmed' || tierOf(decision) === 'green'),
    ).length
    const waiting = this.waitingCount()

    const note = footer.createDiv({ cls: 'bz-foot-note' })
    note.appendText(
      ready
        ? t('revi.footer.ready', { n: accepted })
        : t('revi.footer.confirmed', { n: accepted }),
    )
    if (!ready) {
      note.createSpan({ text: ' · ' })
      note.createSpan({ text: t('revi.footer.waiting', { n: waiting }), cls: 'bz-muted' })
    }

    const actions = footer.createDiv({ cls: 'bz-foot-actions' })
    if (this.decisions.some(isPendingRefund)) {
      button(actions, {
        label: t('revi.btn.recheckRefunds'),
        onClick: () => void this.recheckRefunds(),
      })
    }
    if (this.decisions.length > 0) {
      button(actions, {
        label: t('revi.btn.abandon'),
        onClick: () => {
          void (async () => {
            const result = this.current()
            if (result === null) return
            const ok = await confirmAction(this.app, {
              title: t('confirm.abandon.title'),
              body: t('confirm.abandon.body', { n: result.decisions.length }),
              confirmLabel: t('confirm.abandon.ok'),
              danger: true,
              icon: 'trash',
            })
            if (!ok) return
            await this.finishBatch(result, 'review')
          })()
        },
      })
    }

    const submit = button(actions, {
      label: t('revi.btn.commit'),
      variant: 'accent',
      disabled: !ready,
      onClick: () => void this.submit(),
    })
    submit.addClass('bz-submit')
  }

  private async recheckRefunds(): Promise<void> {
    const result = this.current()
    if (result === null) return
    try {
      await reconcileImportedRefunds(result.txns, this.decisions, this.plugin.repo)
      await this.plugin.persistImport()
      this.render()
      new Notice(t('revi.notice.refundRecheck', { n: this.decisions.filter(isPendingRefund).length }))
    } catch (error) {
      new Notice(t('revi.notice.commitFail', { reason: error instanceof Error ? error.message : String(error) }))
    }
  }

  private async submit(): Promise<void> {
    // 必须用「当前正在看的那一批」：用户可以切到前面批次再提交，
    // 用 lastImport（最后导入的一批）会把没审的那批移出队列、当前批却不写入。
    const result = this.current()
    if (!result) return

    // 提交前用数据状态重新裁决一次，不能只信按钮当下的 disabled
    const readyDecisions = this.decisions.filter((decision) => !isPendingRefund(decision))
    if (readyDecisions.length === 0) return
    const items = readyDecisions.map((decision) => ({
      tier: tierOf(decision),
      state: decision.state,
    }))
    if (!canSubmit(items)) {
      new Notice(t('revi.notice.unconfirmed'))
      this.render()
      return
    }

    // 绿区不需要人工确认：提交时补成 confirmed，否则 commitDecisions 只写 confirmed
    // 的条目，全绿批次会「提交成功、写入 0 笔」。
    const decisions = readyDecisions.map((decision) =>
      tierOf(decision) === 'green' && decision.state !== 'confirmed'
        ? { ...decision, state: 'confirmed' as const }
        : decision,
    )

    const submitButton = this.contentEl.querySelector('.bz-submit')
    if (submitButton instanceof HTMLButtonElement) submitButton.disabled = true

    try {
      const committed = await commitDecisions(result.txns, decisions, this.plugin.repo)
      if (committed.added > 0) await this.plugin.pairRefundsNow()
      const held = new Set(committed.pendingRefundIds ?? [])
      const pending = this.decisions.filter((d) => held.has(d.txnId) || isPendingRefund(d))
      if (pending.length > 0) {
        const ids = new Set(pending.map((d) => d.txnId))
        result.txns = result.txns.filter((txn) => ids.has(txn.id))
        result.decisions = pending
        for (const d of pending) {
          d.action = 'unknown'
          d.state = 'pending'
          d.issueGroup = 'refund_unpaired'
          d.confidence = 0.5
        }
        await this.plugin.persistImport()
        this.renderedFor = null
        this.render()
        new Notice(t('revi.notice.refundsPending', { n: committed.added, pending: pending.length }))
        void this.plugin.refreshViews()
        return
      }
      new Notice(committed.updatedPurchases
        ? t('revi.purchase.committed', { n: committed.added, updates: committed.updatedPurchases })
        : t('revi.notice.committed', { n: committed.added }))
      await this.finishBatch(result, 'bills')
      // 账单页/分析页可能正开着，数据变了必须重算
      void this.plugin.refreshViews()
    } catch (error) {
      new Notice(
        t('revi.notice.commitFail', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      )
      if (submitButton instanceof HTMLButtonElement) submitButton.disabled = false
    }
  }

  /**
   * 一批的收尾：从待审队列移除、清掉本地渲染状态、切到下一批或账单页。
   *
   * 提交和「放弃本批」走同一条路：队列里的批次必须真正移除，
   * 否则下次打开审核页又冒出已经处理过的数据。
   */
  private async finishBatch(result: ImportResult, next: 'bills' | 'review'): Promise<void> {
    // 这一批没处理的变更随批次一起作废，避免留成永远没人看的孤儿记录
    for (const change of this.changes.filter((item) => item.batchId === result.batch.id)) {
      await this.plugin.repo.updateChange(change.id, { state: 'ignored' })
    }
    this.changes = this.changes.filter((item) => item.batchId !== result.batch.id)

    await this.plugin.removePendingImport(result.batch.id)
    this.renderedFor = null
    this.decisions = []
    this.txns.clear()
    this.decisionByTxnId.clear()

    const left = this.plugin.pendingImports.length
    this.batchIndex = Math.min(this.batchIndex, Math.max(0, left - 1))
    this.render()
    void this.plugin.refreshViews()

    if (next === 'bills' && left === 0) void this.host.go('bills')
  }
}
