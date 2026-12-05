/**
 * 账户对账：填一次「某天结束时这个账户有多少钱」。
 *
 * 之后插件按账本流水推算当前余额。和银行 App 对不上，就是中间漏了账；
 * 这个弹窗只设基准，不改任何一笔账。
 */

import { Modal, Notice } from 'obsidian'

import { centsToYuan, parseAmountToCents } from '../core/normalize/money'
import type { Account } from '../core/model/types'
import { accountDisplayName } from '../i18n/labels'
import { t } from '../i18n/strings'
import type BzBillPlugin from '../main'
import { button } from './kit'

export class AccountBalanceModal extends Modal {
  private readonly plugin: BzBillPlugin
  private readonly account: Account
  private readonly onSaved: () => void

  constructor(
    app: BzBillPlugin['app'],
    plugin: BzBillPlugin,
    account: Account,
    onSaved: () => void,
  ) {
    super(app)
    this.plugin = plugin
    this.account = account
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

    root.createDiv({
      cls: 'bz-entry-title',
      text: t('balance.title', { name: accountDisplayName(this.account) }),
    })
    root.createDiv({
      cls: 'bz-set-note',
      text: t('balance.desc'),
    })

    const form = root.createDiv({ cls: 'bz-form bz-detail-form' })
    const field = (label: string, full = false): HTMLElement => {
      const wrap = form.createDiv({ cls: 'bz-field' })
      if (full) wrap.setCssProps({ gridColumn: '1 / -1' })
      wrap.createDiv({ cls: 'bz-field-head' }).createSpan({ cls: 'bz-field-label', text: label })
      return wrap
    }

    const dateInput = field(t('balance.field.date')).createEl('input', {
      cls: 'bz-input',
      type: 'date',
      value: this.account.balanceAsOf ?? new Date().toISOString().slice(0, 10),
    })

    const amountInput = field(t('balance.field.amount'), true).createEl('input', {
      cls: 'bz-input',
      type: 'text',
      value:
        this.account.openingBalanceCents === undefined
          ? ''
          : centsToYuan(this.account.openingBalanceCents),
    })
    amountInput.inputMode = 'decimal'

    const errors = root.createDiv({ cls: 'bz-form-errors bz-hidden' })
    const foot = root.createDiv({ cls: 'bz-entry-foot' })
    const btns = foot.createDiv({ cls: 'bz-entry-btns' })
    button(btns, { label: t('common.cancel'), onClick: () => this.close() })

    const save = button(btns, {
      label: t('balance.btn.set'),
      variant: 'accent',
      onClick: () => {
        const amountCents = parseAmountToCents(amountInput.value)
        if (amountCents === null) {
          errors.empty()
          errors.removeClass('bz-hidden')
          errors.createDiv({ cls: 'bz-form-error', text: t('balance.err.amount') })
          return
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput.value)) {
          errors.empty()
          errors.removeClass('bz-hidden')
          errors.createDiv({ cls: 'bz-form-error', text: t('balance.err.date') })
          return
        }

        save.disabled = true
        void (async () => {
          try {
            await this.plugin.repo.putAccount({
              ...this.account,
              openingBalanceCents: amountCents,
              balanceAsOf: dateInput.value,
            })
            new Notice(t('balance.notice.set'))
            this.close()
            this.onSaved()
          } catch (error) {
            errors.empty()
            errors.removeClass('bz-hidden')
            errors.createDiv({
              cls: 'bz-form-error',
              text: error instanceof Error ? error.message : String(error),
            })
            save.disabled = false
          }
        })()
      },
    })
  }
}
