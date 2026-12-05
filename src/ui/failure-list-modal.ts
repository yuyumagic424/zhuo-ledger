/**
 * 失败行查看：解析不了的行不能只给一个数字。
 *
 * 「第 3、7、9 行没看懂」对用户毫无帮助——他需要看到那几行原文，
 * 才知道是金额格式、编码、还是合并单元格的问题，也才能手动补一笔。
 */

import { Modal, Notice } from 'obsidian'

import type { ImportBatch, RawRecord } from '../core/model/types'
import { t } from '../i18n/strings'
import type BzBillPlugin from '../main'
import { button } from './kit'

export class FailureListModal extends Modal {
  private readonly plugin: BzBillPlugin
  private readonly batch: ImportBatch
  private readonly failedRows: number[]

  constructor(app: BzBillPlugin['app'], plugin: BzBillPlugin, batch: ImportBatch, failedRows: number[]) {
    super(app)
    this.plugin = plugin
    this.batch = batch
    this.failedRows = failedRows
  }

  override async onOpen(): Promise<void> {
    this.modalEl.addClass('bz-detail-modal')
    this.contentEl.addClass('bz-entry', 'bz-detail')
    await this.render()
  }

  private async render(): Promise<void> {
    const root = this.contentEl
    root.empty()

    root.createDiv({ cls: 'bz-entry-title', text: t('fail.title', { n: this.failedRows.length }) })
    root.createDiv({
      cls: 'bz-set-note',
      text: t('fail.desc'),
    })

    const records = await this.plugin.repo.getRawRecords(this.batch.id)
    const byRow = new Map<number, RawRecord>()
    for (const record of records) byRow.set(record.rowNo, record)

    if (records.length === 0) {
      root.createDiv({
        cls: 'bz-set-note',
        text: t('fail.rawGone'),
      })
    }

    const list = root.createDiv({ cls: 'bz-fail-list' })
    const rows = this.failedRows.slice(0, 200)
    for (const rowNo of rows) {
      const record = byRow.get(rowNo)
      const item = list.createDiv({ cls: 'bz-fail-row' })
      item.createSpan({ cls: 'bz-fail-no', text: t('fail.row', { n: rowNo }) })
      item.createSpan({
        cls: 'bz-fail-text',
        text: record?.rawText ?? t('fail.noRaw'),
      })
      if (record !== undefined) {
        const copy = item.createEl('button', {
          cls: 'bz-btn bz-btn-sm bz-btn-quiet',
          text: t('chat.copy'),
        })
        copy.type = 'button'
        copy.addEventListener('click', () => {
          void navigator.clipboard.writeText(record.rawText).then(
            () => new Notice(t('fail.copied')),
            () => new Notice(t('fail.copyFail')),
          )
        })
      }
    }

    if (this.failedRows.length > rows.length) {
      root.createDiv({
        cls: 'bz-muted',
        text: t('fail.limit', { shown: rows.length, total: this.failedRows.length }),
      })
    }

    const foot = root.createDiv({ cls: 'bz-entry-foot' })
    const btns = foot.createDiv({ cls: 'bz-entry-btns' })
    button(btns, {
      label: t('fail.manual'),
      variant: 'ink',
      onClick: () => {
        this.close()
        this.plugin.openEntryModal('manual')
      },
    })
    button(btns, { label: t('common.close'), onClick: () => this.close() })
  }
}
