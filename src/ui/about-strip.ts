import { openExternalUrl } from '../data/links'
import { t } from '../i18n/strings'
import type BzBillPlugin from '../main'
import { BRAND_ICONS } from './brand-icons'
import { setHtml } from './dom'

const PROJECT_REPOSITORY = 'https://github.com/yuyumagic424/zhuo-ledger'

/** Show the installed version and an explicit link to this project's repository. */
export function renderAboutBar(page: HTMLElement, plugin: BzBillPlugin): void {
  const bar = page.createDiv({ cls: 'bz-about-strip' })
  bar.createSpan({ cls: 'bz-about-title', text: t('about.bar') })
  bar.createSpan({ cls: 'bz-about-ver', text: `v${plugin.manifest.version}` })
  bar.createDiv({ cls: 'bz-about-sp' })

  const button = bar.createEl('button', { cls: 'bz-about-link' })
  button.type = 'button'
  setHtml(button.createSpan({ cls: 'bz-about-icon' }), BRAND_ICONS.github)
  button.createSpan({ text: 'GitHub' })
  button.addEventListener('click', () => openExternalUrl(PROJECT_REPOSITORY))
}
