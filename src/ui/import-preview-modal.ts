/**
 * 导入预览：先看一眼「它以为这是什么」，再决定导不导。
 *
 * 通用解析器把美团/京东的账单认成 `generic` 时，列名映射可能整批错位；
 * 以前只能等导完看失败的几百行。现在先给来源、置信度、全部解析行，
 * 认错了可以手选来源再导。
 *
 * 版式对照 prototype/import-preview.html：文件卡、来源行、说明、可滚动
 * 表格与底栏各占一段。表格只留五列，否则十几列横着铺既放不下也读不懂。
 */

import { Modal, type App } from 'obsidian'

import { createDefaultParsers } from '../core/ingest/index'
import type { SourceId } from '../core/model/types'
import { t, type MsgKey } from '../i18n/strings'
import { sourceName } from './format'
import { button, icon, obsidianIcon } from './kit'
import { previewOf, formatBytes, type PreviewFile, type PreviewInfo } from './import-preview-data'
import { trackModal } from './modal-registry'
import {
  buildPreviewTable,
  type PreviewCell,
  type PreviewColumn,
  type PreviewRole,
} from './import-preview-table'

export type { PreviewFile }

/** 用户在预览里做的选择：来源 + 列映射 */
export interface ImportChoice {
  source?: SourceId
  /** 统一字段名 → 表头原文 */
  columns?: Record<string, string>
}

/** 允许手选的四个关键列；其余列走别名表 */
const COLUMN_FIELDS: readonly { key: string; labelKey: MsgKey }[] = [
  { key: '交易时间', labelKey: 'preview.col.time' },
  { key: '金额(元)', labelKey: 'preview.col.amount' },
  { key: '收/支', labelKey: 'preview.col.flow' },
  { key: '交易对方', labelKey: 'preview.col.merchant' },
]

/** 平台专属解析器的表头是固定的，不提供列覆盖 */
const FIXED_PARSERS: ReadonlySet<string> = new Set(['alipay', 'wechat'])

export class ImportPreviewModal extends Modal {
  private readonly files: PreviewFile[]
  private readonly onConfirm: (choices: Map<string, ImportChoice>) => void
  private infos: PreviewInfo[] = []
  private choices = new Map<string, ImportChoice>()

  constructor(
    app: App,
    files: PreviewFile[],
    onConfirm: (choices: Map<string, ImportChoice>) => void,
  ) {
    super(app)
    this.files = files
    this.onConfirm = onConfirm
  }

  /** 卸载登记（见 ui/modal-registry）：插件禁用 / 重载时统一关掉 */
  private untrack: () => void = () => undefined
  /** 预览是异步的：关闭后再 resolve，不能把内容写回已关闭的弹层 */
  private closed = false

  override async onOpen(): Promise<void> {
    this.untrack = trackModal(this)
    this.modalEl.addClass('bz-preview-modal')
    this.contentEl.addClass('bz-entry', 'bz-preview')
    this.renderLoading()

    this.closed = false
    this.infos = await Promise.all(this.files.map((file) => previewOf(file)))
    if (this.closed) return
    this.render()
  }

  override onClose(): void {
    this.closed = true
    this.untrack()
    this.untrack = () => undefined
    this.contentEl.empty()
  }

  private renderLoading(): void {
    this.contentEl.empty()
    this.renderHead(t('preview.loading'))
  }

  private render(): void {
    const root = this.contentEl
    root.empty()
    this.renderHead(t('preview.desc'))

    const body = root.createDiv({ cls: 'bz-preview-body' })
    this.infos.forEach((info, index) => {
      this.renderItem(body, info, this.files[index]?.bytes.length ?? 0, index)
    })

    this.renderFoot(root)
  }

  private renderHead(desc: string): void {
    const head = this.contentEl.createDiv({ cls: 'bz-preview-head' })
    const main = head.createDiv({ cls: 'bz-preview-head-main' })
    main.createEl('h2', { cls: 'bz-preview-title', text: t('preview.title') })
    main.createDiv({ cls: 'bz-preview-desc', text: desc })

    // 平台自带的关闭按钮在移动端是一个浮在弹窗上方的白色大圆，
    // 和这里「标题右侧一枚细叉」的版式对不上；改用内容里自己的按钮。
    const close = head.createEl('button', {
      cls: 'bz-preview-close',
      attr: { type: 'button', 'aria-label': t('common.close') },
    })
    icon(close, 'close')
    close.addEventListener('click', () => this.close())
  }

  private renderItem(
    parent: HTMLElement,
    info: PreviewInfo,
    bytes: number,
    index: number,
  ): void {
    const item = parent.createDiv({ cls: 'bz-preview-item' })

    const file = item.createDiv({ cls: 'bz-preview-file' })
    file.createDiv({ cls: 'bz-preview-ext', text: extensionOf(info.fileName) })
    const fileMain = file.createDiv({ cls: 'bz-preview-file-main' })
    fileMain.createDiv({
      cls: 'bz-preview-name',
      text: info.fileName,
      attr: { title: info.fileName },
    })
    const meta = fileMain.createDiv({ cls: 'bz-preview-meta' })
    meta.createSpan({ text: formatBytes(bytes) })
    meta.createEl('i')
    meta.createSpan({ text: t('preview.rowsMeta', { n: info.rows.length }) })
    meta.createEl('i')
    meta.createSpan({
      text: info.guessed === null ? t('preview.unknown') : previewSourceName(info.guessed),
    })

    this.renderSource(item, info, index)
    if (info.guessed === 'generic') {
      this.renderWarnNote(item, t('preview.genericNote'))
    }
    this.renderNote(item, info)
    this.renderMapping(item, info)
    this.renderTable(item, info)

    if (info.rows.length > 0 && info.failed > 0) {
      this.renderWarnNote(item, t('preview.failedRows', { n: info.failed }))
    }
  }

  private renderSource(parent: HTMLElement, info: PreviewInfo, index: number): void {
    const row = parent.createDiv({ cls: 'bz-preview-source' })
    const selectId = `bz-preview-source-${index}`
    row.createEl('label', {
      cls: 'bz-preview-source-label',
      text: t('preview.sourceLabel'),
      attr: { for: selectId },
    })

    const wrap = row.createDiv({ cls: 'bz-preview-select-wrap' })
    const select = wrap.createEl('select', { cls: 'bz-preview-select', attr: { id: selectId } })
    const auto = select.createEl('option', {
      text:
        info.guessed === null
          ? t('preview.auto')
          : t('preview.autoGuessed', { source: previewSourceName(info.guessed) }),
    })
    auto.value = ''
    for (const parser of createDefaultParsers()) {
      const option = select.createEl('option', { text: previewSourceName(parser.id) })
      option.value = parser.id
    }
    select.value = this.choices.get(info.fileName)?.source ?? ''

    const conf = row.createDiv({ cls: 'bz-preview-conf' })
    this.renderConfidence(conf, info)

    select.addEventListener('change', () => {
      const value = select.value as SourceId | ''
      this.setChoice(info.fileName, { source: value === '' ? undefined : value })
      this.renderConfidence(conf, info)
    })
  }

  private renderConfidence(conf: HTMLElement, info: PreviewInfo): void {
    conf.empty()
    const chosen = this.choices.get(info.fileName)?.source
    if (chosen !== undefined) {
      conf.createSpan({ cls: 'bz-preview-manual', text: t('preview.manualBadge') })
      return
    }
    if (info.guessed === null) {
      conf.createSpan({ cls: 'bz-preview-unmatched', text: t('preview.unknown') })
      return
    }

    const percent = Math.round(info.confidence * 100)
    conf.createSpan({ cls: 'bz-preview-conf-label', text: t('preview.confidence') })
    const meter = conf.createSpan({ cls: 'bz-preview-meter' })
    meter.createEl('i').style.width = `${percent}%`
    conf.createEl('b', { text: `${percent}%` })
  }

  private renderNote(parent: HTMLElement, info: PreviewInfo): void {
    if (info.note === '') return
    const note = parent.createDiv({ cls: 'bz-preview-note' })
    if (info.guessed === null || info.rows.length === 0) note.addClass('is-warn')
    const icon = note.createSpan({ cls: 'bz-preview-note-icon' })
    obsidianIcon(icon, info.guessed === null ? 'alert-triangle' : 'info')
    note.createSpan({ cls: 'bz-preview-note-text', text: info.note })
  }

  private renderWarnNote(parent: HTMLElement, text: string): void {
    const note = parent.createDiv({ cls: 'bz-preview-note is-warn' })
    const icon = note.createSpan({ cls: 'bz-preview-note-icon' })
    obsidianIcon(icon, 'alert-triangle')
    note.createSpan({ cls: 'bz-preview-note-text', text })
  }

  private renderMapping(parent: HTMLElement, info: PreviewInfo): void {
    if (FIXED_PARSERS.has(info.guessed ?? '') || info.headers.length <= 1) return

    const map = parent.createDiv({ cls: 'bz-preview-map' })
    const head = map.createDiv({ cls: 'bz-preview-map-head' })
    head.createSpan({ cls: 'bz-preview-map-title', text: t('preview.mapTitle') })
    head.createSpan({ cls: 'bz-preview-map-hint', text: t('preview.mapHint') })

    const grid = map.createDiv({ cls: 'bz-preview-map-grid' })
    for (const field of COLUMN_FIELDS) {
      const wrap = grid.createDiv({ cls: 'bz-preview-col' })
      wrap.createSpan({ cls: 'bz-preview-col-label', text: t(field.labelKey) })
      const select = wrap.createEl('select', {
        cls: 'bz-preview-col-select',
        attr: { 'aria-label': t(field.labelKey) },
      })
      const auto = select.createEl('option', { text: t('preview.autoShort') })
      auto.value = ''
      for (const header of info.headers) {
        if (header === '') continue
        const option = select.createEl('option', { text: header })
        option.value = header
      }
      select.value = this.choices.get(info.fileName)?.columns?.[field.key] ?? ''
      select.addEventListener('change', () => {
        this.setColumn(info.fileName, field.key, select.value)
      })
    }
  }

  private renderTable(parent: HTMLElement, info: PreviewInfo): void {
    if (info.rows.length === 0) {
      this.renderWarnNote(parent, t('preview.noRows'))
      return
    }

    const table = buildPreviewTable(info.rows, info.guessed)
    if (table.columns.length === 0) {
      this.renderWarnNote(parent, t('preview.noRows'))
      return
    }

    const block = parent.createDiv({ cls: 'bz-preview-tableblock' })
    const cap = block.createDiv({ cls: 'bz-preview-cap' })
    const left = cap.createDiv({ cls: 'bz-preview-cap-left' })
    left.createSpan({
      cls: 'bz-preview-cap-strong',
      text: t('preview.rowsAll', { n: table.rows.length }),
    })
    if (info.guessed !== null) {
      left.createSpan({
        cls: 'bz-preview-cap-rule',
        text:
          info.guessed === 'generic'
            ? ` · ${t('preview.genericRule')}`
            : ` · ${t('preview.rule', { source: previewSourceName(info.guessed) })}`,
      })
    }
    cap.createSpan({ cls: 'bz-preview-cap-scroll', text: t('preview.rowsScroll') })

    const scroll = block.createDiv({ cls: 'bz-preview-scroll' })
    const el = scroll.createEl('table', { cls: 'bz-preview-table' })
    el.setAttribute('aria-label', t('preview.title'))

    const headRow = el.createEl('thead').createEl('tr')
    for (const column of table.columns) {
      const th = headRow.createEl('th', { text: column.label })
      th.addClass(roleClass(column.role))
    }

    const tbody = el.createEl('tbody')
    const fragment = createFragment()
    for (const row of table.rows) {
      const tr = createEl('tr')
      row.forEach((cell, cellIndex) => {
        tr.appendChild(tableCell(cell, table.columns[cellIndex]))
      })
      fragment.appendChild(tr)
    }
    tbody.appendChild(fragment)
  }

  private renderFoot(root: HTMLElement): void {
    const foot = root.createDiv({ cls: 'bz-preview-foot' })
    foot.createDiv({ cls: 'bz-preview-foot-hint', text: t('preview.footHint') })
    const actions = foot.createDiv({ cls: 'bz-preview-actions' })
    button(actions, {
      label: t('common.cancel'),
      onClick: () => this.close(),
    })
    button(actions, {
      label: t('preview.confirm', { n: this.files.length }),
      variant: 'accent',
      onClick: () => {
        this.close()
        this.onConfirm(this.choices)
      },
    })
  }

  private setChoice(fileName: string, patch: Partial<ImportChoice>): void {
    const next: ImportChoice = { ...(this.choices.get(fileName) ?? {}), ...patch }
    const columns = next.columns
    const empty =
      next.source === undefined && (columns === undefined || Object.keys(columns).length === 0)
    if (empty) this.choices.delete(fileName)
    else this.choices.set(fileName, next)
  }

  private setColumn(fileName: string, field: string, value: string): void {
    const columns = { ...(this.choices.get(fileName)?.columns ?? {}) }
    if (value === '') delete columns[field]
    else columns[field] = value
    this.setChoice(fileName, {
      columns: Object.keys(columns).length > 0 ? columns : undefined,
    })
  }
}

/** 预览里的来源名按原型写全称：文件名旁只写「支付宝」看不出是账单规则 */
function previewSourceName(id: SourceId): string {
  if (id === 'alipay') return t('preview.alipayName')
  if (id === 'wechat') return t('preview.wechatName')
  if (id === 'generic') return t('preview.genericName')
  return sourceName(id)
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  const ext = dot >= 0 ? name.slice(dot + 1) : ''
  return (ext === '' ? 'file' : ext).toUpperCase().slice(0, 4)
}

function roleClass(role: PreviewRole): string {
  return `is-${role}`
}

function tableCell(cell: PreviewCell, column: PreviewColumn | undefined): HTMLTableCellElement {
  const td = createEl('td')
  if (column !== undefined) {
    td.classList.add(roleClass(column.role))
  }
  if (cell.tone === 'in' || cell.tone === 'even') {
    td.classList.add(`is-${cell.tone}`)
  }
  if (cell.title !== undefined && cell.title !== '') {
    td.setAttribute('title', cell.title)
  }

  if (cell.tag === true) {
    const tag = createSpan()
    tag.className = `bz-preview-kind is-${cell.tone}`
    tag.appendChild(createEl('i'))
    tag.appendChild(document.createTextNode(cell.text === '' ? '—' : cell.text))
    td.appendChild(tag)
  } else {
    td.textContent = cell.text === '' ? '—' : cell.text
  }

  if (cell.sub !== undefined) {
    const sub = createEl('small')
    sub.className = 'bz-preview-amount-sub'
    sub.textContent = cell.sub
    td.appendChild(sub)
  }

  return td
}
