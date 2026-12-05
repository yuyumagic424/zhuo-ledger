/**
 * 解锁弹层：基础版 / 高级版功能对照表。
 *
 * 版式照 bz Reader 的 `overlayUnlock`：表头两行（列名 + 副标）、高级版整列
 * 淡底、勾分色、底部合计、页脚购买条钉底、被拦下的那一行整圈细框高亮。
 *
 * 出现的时机全是「用户刚想干一件事被拦下」——点截图录入、点截图记一笔、
 * 点商户规则第 51 条。所以表里那一行必须自己会说话，不再写「你点的是 X，
 * 这是高级版」——那句话占掉整屏最贵的空间，信息量等于「看下面那张表」。
 *
 * 面板里**不写价格**：价格会变、渠道会变，写进插件里就成了每次调价都要发版。
 * 只在商店页标价，这里只负责把人送过去。
 */

import { Modal, type App } from 'obsidian'

import { openExternalUrl, purchaseUrl } from '../data/links'
import { t, type MsgKey } from '../i18n/strings'
import { isPaid } from '../license/entitlement'
import { PLAN_GROUPS, PLAN_NOTES, PLAN_TABLE, planTotals, type PlanCell } from '../license/plan'
import { button } from './kit'

/** 行名 / 组名的 i18n 键由数据里的 key 拼出来，这里是唯一需要 cast 的地方 */
function msg(key: string): string {
  return t(key as MsgKey)
}

function checkIcon(): SVGSVGElement {
  const svg = createSvg('svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  const path = createSvg('path')
  path.setAttribute('d', 'M5 12.5 10 17.5 19 7')
  svg.appendChild(path)
  return svg
}

function cell(parent: HTMLElement, column: 'free' | 'pro', value: PlanCell): HTMLElement {
  const cls = column === 'pro' ? 'bz-plan-c is-pro' : 'bz-plan-c'
  const el = parent.createDiv({ cls })
  if (value === 'yes') {
    el.addClass('is-yes')
    el.appendChild(checkIcon())
  } else if (value === 'part') {
    el.addClass('is-part')
    el.setText(t('plan.part'))
  } else {
    el.addClass('is-no')
  }
  return el
}

export class UnlockModal extends Modal {
  /** 要高亮的那一行（用户刚被拦下的功能） */
  private readonly cap: string | undefined

  constructor(app: App, cap?: string) {
    super(app)
    this.cap = cap
  }

  override onOpen(): void {
    this.modalEl.addClass('bz-unlock-modal')
    this.contentEl.addClass('bz-unlock')

    const paid = isPaid()
    const root = this.contentEl
    root.empty()

    const head = root.createDiv({ cls: 'bz-unlock-head' })
    head.createDiv({ cls: 'bz-unlock-title', text: t('plan.title') })
    head.createDiv({ cls: 'bz-unlock-sub', text: paid ? t('plan.activated') : t('plan.sub') })

    const body = root.createDiv({ cls: 'bz-unlock-body' })
    const plan = body.createDiv({ cls: 'bz-plan' })

    // 表头：左「功能」灰小字，右侧两列名 + 副标
    const headRow = plan.createDiv({ cls: 'bz-plan-row is-head' })
    headRow.createDiv({ cls: 'bz-plan-name', text: t('plan.col.feature') })
    const baseHead = headRow.createDiv({ cls: 'bz-plan-c' })
    baseHead.createDiv({ cls: 'bz-plan-col', text: t('plan.col.base') })
    baseHead.createDiv({ cls: 'bz-plan-col-sub', text: t('plan.col.base.sub') })
    const proHead = headRow.createDiv({ cls: 'bz-plan-c is-pro' })
    proHead.createDiv({ cls: 'bz-plan-col', text: t('plan.col.pro') })
    proHead.createDiv({ cls: 'bz-plan-col-sub', text: t('plan.col.pro.sub') })

    const byKey = new Map(PLAN_TABLE.map((row) => [row.key, row]))

    for (const group of PLAN_GROUPS) {
      const groupRow = plan.createDiv({ cls: 'bz-plan-row is-group' })
      groupRow.createDiv({ cls: 'bz-plan-name', text: msg(`plan.group.${group.key}`) })
      // 组行也留两个空格子：高级版那列的淡底是逐格铺的，缺格会把整列切断
      groupRow.createDiv({ cls: 'bz-plan-c' })
      groupRow.createDiv({ cls: 'bz-plan-c is-pro' })

      for (const key of group.rows) {
        const row = byKey.get(key)
        if (row === undefined) continue
        const hot = this.cap !== undefined && row.key === this.cap
        const rowEl = plan.createDiv({ cls: `bz-plan-row${hot ? ' is-cap' : ''}` })

        const name = rowEl.createDiv({ cls: 'bz-plan-name' })
        name.createSpan({ text: msg(`plan.row.${row.key}`) })
        if (PLAN_NOTES.has(row.key)) {
          name.createEl('em', { text: msg(`plan.row.${row.key}.note`) })
        }

        cell(rowEl, 'free', row.free)
        cell(rowEl, 'pro', row.pro)
      }
    }

    // 合计与表同源：加一行就跟着变，不另写一份数字
    const totals = planTotals()
    const totalRow = plan.createDiv({ cls: 'bz-plan-row is-total' })
    totalRow.createDiv({ cls: 'bz-plan-name', text: t('plan.total') })
    const freeTotal = totalRow.createDiv({ cls: 'bz-plan-c' })
    freeTotal.createEl('b', { text: String(totals.free) })
    freeTotal.createEl('em', { text: t('plan.unit') })
    const proTotal = totalRow.createDiv({ cls: 'bz-plan-c is-pro' })
    proTotal.createEl('b', { text: String(totals.pro) })
    proTotal.createEl('em', { text: t('plan.unit') })

    // 页脚：已激活的人只剩一个出口，不再向他推销一次
    const foot = root.createDiv({ cls: 'bz-unlock-foot' })
    if (paid) {
      foot.addClass('is-paid')
      button(foot, {
        label: t('common.ok'),
        variant: 'default',
        onClick: () => this.close(),
      })
      return
    }

    foot.createDiv({ cls: 'bz-unlock-note', text: t('plan.foot') })
    button(foot, {
      label: t('plan.buy'),
      variant: 'ink',
      onClick: () => {
        openExternalUrl(purchaseUrl())
        this.close()
      },
    })
  }

  override onClose(): void {
    this.contentEl.empty()
  }
}

/** 打开对照表；`cap` 传刚被拦下的那一行，弹层会把它标出来 */
export function openUnlock(app: App, cap?: string): void {
  new UnlockModal(app, cap).open()
}
