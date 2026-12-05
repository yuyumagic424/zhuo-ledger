/**
 * 支持作者弹窗 —— 跟更新日志弹窗同一族，不再是一张米黄信笺。
 *
 * 2026-11-30 用户定：底色跟随面板皮肤（--sp-panel），字用系统无衬线，强调色
 * 用本插件的橙；结构与 Reader 的 support-dialog 一致（眉标 / 一句实话 /
 * 赞赏码 / 成为赞助人 · 给个 Star / 倒排留名名单 / 页脚）。
 *
 * 与 Reader 同一口径（同日）：微信赞赏码是中文生态，只在简体中文界面出现；
 * 英文界面只有「支持作者 · 给个 Star」两个出口，赞助走国际店。
 *
 * 关闭钮只留自绘的那一颗：宿主 Modal 自带右上角 ×，两颗叠在一起像出了 bug，
 * 这里隐藏原生的（样式见 styles.css 的 .modal.bz-rw-modal .modal-close-button）。
 */

import { Modal, type App } from 'obsidian'

import { REPO_URL, formatRewardDate, openExternalUrl, purchaseUrl } from '../data/links'
import {
  currentPatrons,
  onPatronsChange,
  patronsStatus,
  refreshPatrons,
  type Patron,
  type PatronsStatus,
} from '../data/patrons'
import { isChineseUI, t } from '../i18n/strings'
import rewardCodeUrl from './assets/reward-code.png'
import { trackModal } from './modal-registry'
import { setHtml } from './dom'
import { hideNativeClose } from './native-close'

function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderList(names: readonly Patron[], status: PatronsStatus): HTMLElement {
  if (names.length > 0) {
    const ol = createEl('ol')
    ol.className = 'bz-rw-names'
    const listHtml = names
      .map((it, i) => {
        const no = String(names.length - i).padStart(2, '0')
        const msg = it.message ? `<p class="bz-rw-msg">${escapeHtml(it.message)}</p>` : ''
        const amt =
          typeof it.amount === 'number'
            ? `<span class="bz-rw-amt"><i>¥</i>${it.amount}</span>`
            : `<span class="bz-rw-amt bz-rw-amt-text">${escapeHtml(t('support.amountPatron'))}</span>`
        return `<li>
          <div class="bz-rw-no">${no}</div>
          <div>
            <div class="bz-rw-who-row">
              <div class="bz-rw-who">${escapeHtml(it.name)}</div>
              <div class="bz-rw-meta">${amt}<span class="bz-rw-when">${escapeHtml(formatRewardDate(it.date))}</span></div>
            </div>
            ${msg}
          </div>
        </li>`
      })
      .join('')
    setHtml(ol, listHtml)
    return ol
  }

  const note = createDiv()
  note.className = 'bz-rw-empty'
  setHtml(note, '<div class="bz-rw-mark"></div>')
  const p = createEl('p')
  p.textContent =
    status === 'loading'
      ? t('support.loading')
      : status === 'failed'
        ? t('support.loadFailed')
        : t('support.empty')
  note.appendChild(p)
  if (status === 'failed') {
    const retry = createEl('button')
    retry.type = 'button'
    retry.className = 'bz-rw-retry'
    retry.dataset.role = 'rwretry'
    retry.textContent = t('support.retry')
    note.appendChild(retry)
  }
  return note
}

export class SupportModal extends Modal {
  private off: () => void = () => undefined
  private listEl: HTMLElement | null = null
  private countEl: HTMLElement | null = null

  constructor(app: App) {
    super(app)
  }

  /** 卸载登记（见 ui/modal-registry）：插件禁用 / 重载时统一关掉 */
  private untrack: () => void = () => undefined
  private unhideNativeClose: () => void = () => undefined

  override onOpen(): void {
    this.untrack = trackModal(this)
    this.modalEl.addClass('bz-rw-modal')
    this.modalEl.addClass('bz-overlay-popup')
    /* 移动端全屏：宿主给弹层内联了 maxWidth，CSS 压不过；在下一帧补一次内联覆盖 */
    if (window.innerWidth <= 768) {
      window.setTimeout(() => this.modalEl.setCssProps({ maxWidth: '100vw' }), 0)
    }
    /* 宿主自带的 × 和自绘的 × 并排像关不掉。用 observer 持续清理，
       不管是 onOpen 前就存在、还是之后异步插入的原生按钮都只留一颗。 */
    this.unhideNativeClose = hideNativeClose(this.modalEl)
    /* 面板皮肤作用域：--sp-* 只挂在 .bz-sp-* 上，不进来就取不到，
       整张纸会退回样式里那些硬编码兜底色。 */
    this.modalEl.addClass('bz-sp-skin')

    const zh = isChineseUI()
    const root = createDiv()
    root.className = 'bz-rw'

    const close = createEl('button')
    close.className = 'bz-rw-close'
    close.type = 'button'
    close.setAttribute('aria-label', t('support.close'))
    setHtml(close,
      '<svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" ' +
      'stroke-width="1.3" stroke-linecap="round"><path d="M1 1l11 11M12 1L1 12"/></svg>',
    )
    close.addEventListener('click', () => this.close())
    root.appendChild(close)

    const head = createDiv()
    head.className = 'bz-rw-head'
    setHtml(head,
      `<div class="bz-rw-kicker">${escapeHtml(t('support.title'))}</div>` +
      `<p class="bz-rw-lead">${escapeHtml(t('support.lead'))}</p>`,
    )
    root.appendChild(head)

    const code = createDiv()
    code.className = 'bz-rw-code'
    /* 赞赏码与扫码说明是中文生态：英文界面整块不出现，只留两个出口 */
    if (zh) {
      const box = createDiv()
      box.className = 'bz-rw-code-box'
      const img = createEl('img')
      img.src = rewardCodeUrl
      img.alt = t('support.codeAlt')
      box.appendChild(img)
      code.appendChild(box)
      const ways = createEl('p')
      ways.className = 'bz-rw-ways'
      ways.textContent = t('support.ways')
      code.appendChild(ways)
    }

    const exits = createEl('p')
    exits.className = 'bz-rw-exits'
    const sponsor = createEl('button')
    sponsor.type = 'button'
    sponsor.className = 'bz-rw-sponsor-link'
    /* 中文是「成为赞助人」；非中文合并成「支持作者」（与 Reader 一致），
       按钮文案用 support.title，八种语言都有正式翻译。 */
    sponsor.textContent = zh ? t('support.sponsor') : t('support.title')
    sponsor.addEventListener('click', () => openExternalUrl(purchaseUrl()))
    const sep = createSpan()
    sep.className = 'bz-rw-exit-sep'
    sep.textContent = '·'
    const star = createEl('button')
    star.type = 'button'
    star.className = 'bz-rw-sponsor-link'
    star.textContent = t('support.star')
    star.addEventListener('click', () => openExternalUrl(REPO_URL))
    exits.append(sponsor, sep, star)
    code.appendChild(exits)
    root.appendChild(code)

    const list = createDiv()
    list.className = 'bz-rw-list'
    list.dataset.role = 'rwlist'
    const listHead = createDiv()
    listHead.className = 'bz-rw-list-hd'
    listHead.createSpan({ text: t('support.list') })
    this.countEl = listHead.createSpan({ cls: 'bz-rw-list-count', text: String(currentPatrons().length) })
    list.appendChild(listHead)
    this.listEl = createDiv({ cls: 'bz-rw-list-scroll' })
    list.appendChild(this.listEl)
    this.listEl.appendChild(renderList(currentPatrons(), patronsStatus()))
    root.appendChild(list)

    const foot = createDiv()
    foot.className = 'bz-rw-foot'
    foot.createSpan({ cls: 'bz-rw-foot-note', text: t('support.note') })
    const done = createEl('button')
    done.type = 'button'
    done.className = 'bz-rw-done'
    done.textContent = t('support.done')
    done.addEventListener('click', () => this.close())
    foot.appendChild(done)
    root.appendChild(foot)

    this.contentEl.appendChild(root)

    const paint = (): void => {
      if (this.countEl !== null) this.countEl.textContent = String(currentPatrons().length)
      if (this.listEl === null) return
      this.listEl.replaceChildren(renderList(currentPatrons(), patronsStatus()))
    }
    root.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('[data-role="rwretry"]')) {
        void refreshPatrons({ force: true }).then(paint)
      }
    })
    this.off = onPatronsChange(paint)
    void refreshPatrons().then(paint)
  }

  override onClose(): void {
    this.unhideNativeClose()
    this.unhideNativeClose = () => undefined
    this.untrack()
    this.untrack = () => undefined
    this.off()
    this.off = () => undefined
    this.listEl = null
    this.contentEl.empty()
  }
}
