/**
 * 审核阶段改一笔：金额、日期、时间、商户。
 *
 * 截图识别和解析都可能把金额/商户认错，而审核页原来只能改分类。
 * 这里改完直接更新内存里的 txn（还没入库），提交时就是修正后的值。
 */

import { Modal } from 'obsidian'

import { buildTxnPatch } from '../core/entry/edit'
import type { Txn } from '../core/model/types'
import { t } from '../i18n/strings'
import type BzBillPlugin from '../main'
import { button } from './kit'

export class TxnEditModal extends Modal {
  private readonly plugin: BzBillPlugin
  private readonly txn: Txn
  private readonly onSaved: () => void

  constructor(app: BzBillPlugin['app'], plugin: BzBillPlugin, txn: Txn, onSaved: () => void) {
    super(app)
    this.plugin = plugin
    this.txn = txn
    this.onSaved = onSaved
  }

  override onOpen(): void {
    this.modalEl.addClass('bz-detail-modal')
    this.contentEl.addClass('bz-entry', 'bz-detail')
    this.render()
  }

  private render(): void {
    const root = this.contentEl
    root.empty()

    root.createDiv({ cls: 'bz-entry-title', text: t('txn.title') })
    root.createDiv({
      cls: 'bz-set-note',
      text: t('txn.desc'),
    })

    const form = root.createDiv({ cls: 'bz-form bz-detail-form' })
    const field = (label: string, full = false): HTMLElement => {
      const wrap = form.createDiv({ cls: 'bz-field' })
      if (full) wrap.setCssProps({ gridColumn: '1 / -1' })
      wrap.createDiv({ cls: 'bz-field-head' }).createSpan({ cls: 'bz-field-label', text: label })
      return wrap
    }

    const amountInput = field(t('detail.field.amount')).createEl('input', {
      cls: 'bz-input',
      type: 'text',
      value: (this.txn.amountCents / 100).toFixed(2),
    })
    amountInput.inputMode = 'decimal'

    const dateInput = field(t('detail.field.date')).createEl('input', {
      cls: 'bz-input',
      type: 'date',
      value: this.txn.occurredAt.slice(0, 10),
    })

    const timeInput = field(t('detail.field.time')).createEl('input', {
      cls: 'bz-input',
      type: 'time',
      value: this.txn.occurredAt.slice(11, 16),
    })

    const merchantInput = field(t('detail.field.merchant'), true).createEl('input', {
      cls: 'bz-input',
      type: 'text',
      value: this.txn.merchant,
    })

    const errors = root.createDiv({ cls: 'bz-form-errors bz-hidden' })
    const foot = root.createDiv({ cls: 'bz-entry-foot' })
    const btns = foot.createDiv({ cls: 'bz-entry-btns' })

    button(btns, { label: t('common.cancel'), onClick: () => this.close() })

    const save = button(btns, {
      label: t('detail.btn.save'),
      variant: 'accent',
      onClick: () => {
        const result = buildTxnPatch(this.txn, {
          amount: amountInput.value.trim(),
          date: dateInput.value.trim(),
          time: timeInput.value.trim(),
          merchant: merchantInput.value.trim(),
        })

        if (!result.ok) {
          errors.empty()
          errors.removeClass('bz-hidden')
          for (const error of result.errors) errors.createDiv({ cls: 'bz-form-error', text: error })
          return
        }

        Object.assign(this.txn, result.patch)
        save.disabled = true
        this.close()
        this.onSaved()
      },
    })
  }
}
