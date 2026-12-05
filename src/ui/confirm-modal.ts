/**
 * 二次确认弹窗。
 *
 * Obsidian 插件里 `window.confirm` 会弹出一个系统原生对话框：字体、配色、圆角
 * 全跟宿主主题无关，手机上还可能被 WebView 拦掉。删除账目、清空账本、撤销
 * 批次这类不可逆操作都要问一次，所以这里自己画一个，和插件其他弹窗共用同一
 * 套描边、圆角与按钮。
 *
 * 职责只有「问一句」：它不执行删除，返回 true/false 由调用方自己动手。
 * 这样每个调用点都能按原来的方式 catch 失败、弹 Notice，不会把异常吞进弹窗。
 *
 * 交互约定：
 * - 默认焦点落在「取消」上，误按回车不会删数据；
 * - Enter 永远等于取消，Esc / 点遮罩也等于取消。
 */

import { Modal, type App } from 'obsidian'

import { t } from '../i18n/strings'
import { button, icon, type IconName } from './kit'

export interface ConfirmSpec {
  title: string
  /** 一句话说清楚会发生什么、能不能反悔 */
  body: string
  /** 确认按钮的动词，如「删除」「清空」「撤销」 */
  confirmLabel: string
  /** 不传就是通用的「取消」 */
  cancelLabel?: string
  /** 危险动作用红色主按钮 + 警示图标 */
  danger?: boolean
  icon?: IconName
}

export class ConfirmModal extends Modal {
  private readonly spec: ConfirmSpec
  private settled = false
  private resolveResult: (value: boolean) => void = () => undefined

  readonly result: Promise<boolean>

  constructor(app: App, spec: ConfirmSpec) {
    super(app)
    this.spec = spec
    this.result = new Promise<boolean>((resolve) => {
      this.resolveResult = resolve
    })
  }

  override onOpen(): void {
    this.modalEl.addClass('bz-confirm-modal')
    this.contentEl.addClass('bz-confirm')

    const root = this.contentEl
    root.empty()

    const head = root.createDiv({ cls: 'bz-confirm-head' })
    const badge = head.createDiv({
      cls: `bz-confirm-icon${this.spec.danger === true ? ' is-danger' : ''}`,
    })
    icon(badge, this.spec.icon ?? (this.spec.danger === true ? 'alert' : 'check'))

    head.createEl('h2', { cls: 'bz-confirm-title', text: this.spec.title })
    head.createEl('p', { cls: 'bz-confirm-body', text: this.spec.body })

    const foot = root.createDiv({ cls: 'bz-confirm-foot' })
    const cancel = button(foot, {
      label: this.spec.cancelLabel ?? t('common.cancel'),
      variant: 'default',
      onClick: () => this.finish(false),
    })
    cancel.addClass('bz-confirm-cancel')

    const confirm = button(foot, {
      label: this.spec.confirmLabel,
      variant: this.spec.danger === true ? 'danger' : 'ink',
      onClick: () => this.finish(true),
    })
    confirm.addClass('bz-confirm-ok')

    // 危险操作不给回车捷径：焦点在取消上，手快按回车也不会误删
    this.scope.register([], 'Enter', (event) => {
      event.preventDefault()
      this.finish(false)
      return false
    })
    cancel.focus()
  }

  override onClose(): void {
    this.contentEl.empty()
    // 点遮罩 / Esc 直接关掉时没有走按钮分支，这里补一次「没确认」
    if (!this.settled) {
      this.settled = true
      this.resolveResult(false)
    }
  }

  private finish(ok: boolean): void {
    if (this.settled) return
    this.settled = true
    this.resolveResult(ok)
    this.close()
  }
}

/** 打开确认弹窗并等用户选：确认 true，取消 false */
export function confirmAction(app: App, spec: ConfirmSpec): Promise<boolean> {
  const modal = new ConfirmModal(app, spec)
  modal.open()
  return modal.result
}
