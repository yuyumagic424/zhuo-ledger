/**
 * 更新日志弹窗的纯渲染零件。
 *
 * 只拼字符串：不碰 DOM、不 import obsidian——这样能在 Node 下测，
 * 桌面与手机两套标记也共用同一份。
 *
 * 三条语言规矩（与 bz Reader 对齐）：
 *   1. 日志条目有中英两版，按界面语言取；英文缺译文退回中文，不留空白。
 *   2. QQ 频道链接是中文生态，英文界面不渲染。
 *   3. 页脚的 QQ 群与 B 站教程同理，英文只留 GitHub 与「支持作者」。
 */

import type { ChangelogEntry, ChangelogRelease, L10nText } from '../data/changelog'
import { QQ_GROUP_NUMBER } from '../data/links'
import type { FeedbackItem, RoadmapTheme } from '../data/roadmap-filter'
import { isChineseUI, locale, t } from '../i18n/strings'
import { BRAND_ICONS } from './brand-icons'
import { feedbackListHtml, pluginTag } from './changelog-views'

const SECTIONS = [
  { key: 'added', labelKey: 'chgn.sec.added', cls: 'bz-chgn-g-add' },
  { key: 'improved', labelKey: 'chgn.sec.improved', cls: 'bz-chgn-g-imp' },
  { key: 'fixed', labelKey: 'chgn.sec.fixed', cls: 'bz-chgn-g-fix' },
] as const

const CLOSE_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>'

export function esc(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function escAttr(text: string): string {
  return esc(text).replace(/'/g, '&#39;')
}

/**
 * 一条双语文本 → 当前界面语言的那一版。
 *
 * 英文缺失时退回中文：远端数据是人工维护的，漏翻一条不该让整行变空。
 */
export function pickText(value: L10nText | undefined): string {
  if (value === undefined) return ''
  const chosen = locale() === 'zh' ? value.zh : value.en
  return chosen !== undefined && chosen.trim() !== '' ? chosen : value.zh
}

/** `2026-11-29` → `2026.11.29`；认不出就原样给回来 */
function fmtDate(date?: string): string {
  return esc(String(date ?? '').replace(/-/g, '.'))
}

/** 一个版本有多少条改动 */
export function entryCount(release: ChangelogRelease): number {
  return SECTIONS.reduce((sum, section) => sum + (release[section.key]?.length ?? 0), 0)
}

/** 条目尾部的外链：#issue 与 QQ 频道（后者仅中文生态） */
export function entryLinksHtml(entry: ChangelogEntry): string {
  const parts: string[] = []
  if (entry.issue !== undefined) {
    parts.push(
      `<a class="bz-chgn-lnk" href="https://github.com/yeshimei/bz-bill/issues/${entry.issue}" ` +
        `target="_blank" rel="noopener">#${entry.issue}</a>`,
    )
  }
  if (entry.qq !== undefined && entry.qq !== '' && isChineseUI()) {
    parts.push(
      `<a class="bz-chgn-lnk" href="${esc(entry.qq)}" target="_blank" rel="noopener">${esc(
        t('chgn.qqChannel'),
      )} ↗</a>`,
    )
  }
  return parts.length === 0 ? '' : `<span class="bz-chgn-links">${parts.join('')}</span>`
}

function rowsHtml(list: readonly ChangelogEntry[] | undefined): string {
  return (list ?? [])
    .map(
      (entry) =>
        '<div class="bz-chgn-row">' +
        `<span class="bz-chgn-k">${esc(pickText(entry.domain))}</span>` +
        `<span class="bz-chgn-t">${esc(pickText(entry.text))}${entryLinksHtml(entry)}</span>` +
        '</div>',
    )
    .join('')
}

/** 三段正文；一版全是空时给一句话 */
export function groupsHtml(release: ChangelogRelease): string {
  const out = SECTIONS.map((section) => {
    const list = release[section.key] ?? []
    if (list.length === 0) return ''
    return (
      '<section class="bz-chgn-grp">' +
      `<div class="bz-chgn-grp-hd"><i class="${section.cls}"></i>${esc(t(section.labelKey))}` +
      `<span class="bz-chgn-grp-cnt">${list.length}</span></div>` +
      rowsHtml(list) +
      '</section>'
    )
  }).join('')
  return out === '' ? `<div class="bz-chgn-empty">${esc(t('chgn.empty.release'))}</div>` : out
}

/** 正文头部：本次/历史 + 版本号 + 改动统计 */
export function headHtml(release: ChangelogRelease, isNewest: boolean): string {
  const total = entryCount(release)
  const parts = SECTIONS.filter((section) => (release[section.key]?.length ?? 0) > 0).map(
    (section) => `${t(section.labelKey)} ${release[section.key]?.length ?? 0}`,
  )
  const meta = [
    t(total === 1 ? 'chgn.meta.totalOne' : 'chgn.meta.total', { n: total }),
    ...parts,
  ].join('<span class="bz-chgn-sep"></span>')
  return (
    `<div class="bz-chgn-eyebrow">${esc(
      t(isNewest ? 'chgn.eyebrow.newest' : 'chgn.eyebrow.history'),
    )}</div>` +
    `<h1 class="bz-chgn-ver">v${esc(release.version)}<small>${fmtDate(release.date)}</small></h1>` +
    `<div class="bz-chgn-meta">${meta}</div>`
  )
}

/** 左栏版本时间轴 */
export function railHtml(list: readonly ChangelogRelease[], active: number): string {
  const items = list
    .map((release, index) => {
      const count = entryCount(release)
      return (
        `<button class="bz-chgn-v${index === active ? ' on' : ''}" type="button" data-i="${index}"` +
        `${index === active ? ' aria-current="true"' : ''}>` +
        `<span class="v">v${esc(release.version)}</span>` +
        `<span class="d">${fmtDate(release.date)}</span>` +
        `<span class="n">${esc(
          t(count === 1 ? 'chgn.rail.entriesOne' : 'chgn.rail.entries', { n: count }),
        )}</span>` +
        '</button>'
      )
    })
    .join('')
  return (
    `<div class="bz-chgn-rail-hd"><b>${esc(t('chgn.rail.title'))}</b>` +
    `<span>${esc(
      t(
        list.length === 1 ? 'chgn.rail.countOne' : 'chgn.rail.count',
        { n: list.length },
      ),
    )}</span></div>` +
    `<div class="bz-chgn-rail-list">${items}</div>`
  )
}

/** 手机端整篇文档流 */
export function mobileHtml(list: readonly ChangelogRelease[]): string {
  return list
    .map((release, index) => {
      const blocks = SECTIONS.map((section) => {
        const items = release[section.key] ?? []
        if (items.length === 0) return ''
        return (
          '<div class="bz-chgn-mblk">' +
          `<div class="bz-chgn-mblk-t"><i class="${section.cls}"></i>${esc(t(section.labelKey))}` +
          `<span class="bz-chgn-mcnt">${items.length}</span></div>` +
          items
            .map(
              (entry) =>
                '<div class="bz-chgn-mit">' +
                `<span class="bz-chgn-mdom">${esc(pickText(entry.domain))}</span>` +
                `<span class="bz-chgn-mtxt">${esc(pickText(entry.text))}${entryLinksHtml(entry)}</span>` +
                '</div>',
            )
            .join('') +
          '</div>'
        )
      }).join('')
      return (
        '<section class="bz-chgn-mrel">' +
        '<div class="bz-chgn-mrel-hd">' +
        `<span class="bz-chgn-mver">v${esc(release.version)}</span>` +
        (index === 0 ? `<span class="bz-chgn-mcur">${esc(t('chgn.current'))}</span>` : '') +
        `<span class="bz-chgn-mdate">${fmtDate(release.date)}</span>` +
        '</div>' +
        blocks +
        '</section>'
      )
    })
    .join('')
}

/* Reader 同款统计卡与三视图入口（数字随版本定稿，点击行为见各按钮 data） */
const STAT_HEART =
  '<svg class="bzs-chgn-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z"/></svg>'
const STAT_STAR =
  '<svg class="bzs-chgn-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2-5.5-2.9-5.5 2.9 1-6.2L3 9.6l6.2-.9L12 3Z"/></svg>'
const STAT_SHIELD =
  '<svg class="bzs-chgn-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6Z"/><path d="m9 12 2 2 4-4"/></svg>'
const TOOL_ICON =
  '<svg class="bzs-chgn-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" aria-hidden="true"><path d="M4 5h16M4 12h16M4 19h10"/><circle cx="18" cy="19" r="2"/></svg>'

export interface ToolbarData {
  reward: number
  patrons: number
  roadmapCount: number
  featureCount: number
  bugCount: number
}

/** 顶部工具条：左边三张统计卡，右边三个视图入口 */
export function toolbarHtml(data: ToolbarData): string {
  const chev = '<i class="bzs-chgn-mini-chev" aria-hidden="true">›</i>'
  const stat = (cls: string, key: string, icon: string, value: number, label: string): string =>
    `<button class="bzs-chgn-mini-stat ${cls}" type="button" data-stat="${key}">${icon}<b>${value}</b><span>${esc(
      label,
    )}</span>${chev}</button>`
  const tool = (key: string, label: string, count: number): string =>
    `<button class="bzs-chgn-toolbtn bzs-chgn-rm-${key}" type="button" data-view-btn="${key}">${TOOL_ICON}<b>${esc(
      label,
    )}</b><span class="bzs-chgn-tooln">${count}</span></button>`
  return (
    '<div class="bzs-chgn-topbar"><div class="bzs-chgn-toolbar">' +
    '<div class="bzs-chgn-mini" data-stats>' +
    stat('reward', 'reward', STAT_HEART, data.reward, t('chgn.stat.reward')) +
    stat('sponsor', 'pro', STAT_STAR, data.patrons, t('chgn.stat.pro')) +
    stat('sponsor', 'patrons', STAT_SHIELD, data.patrons, t('chgn.stat.patrons')) +
    '</div>' +
    '<div class="bzs-chgn-tools" data-tools>' +
    tool('roadmap', t('chgn.tool.roadmap'), data.roadmapCount) +
    tool('feature', t('chgn.tool.feature'), data.featureCount) +
    tool('bug', t('chgn.tool.bug'), data.bugCount) +
    '</div></div></div>'
  )
}

export interface ViewsData {
  themes: RoadmapTheme[]
  feature: FeedbackItem[]
  bug: FeedbackItem[]
}

/**
 * 三视图：路线图 / 功能建议 / 问题反馈。
 *
 * 三个插件的条目一起显示（数据只有一份，作者也只维护这一份），卡片上标
 * 归属——与 Reader 2026-11-19 的口径一致。
 */
export function viewsHtml(data: ViewsData): string {
  const roadmap =
    data.themes.length > 0
      ? data.themes
          .map((theme) => {
            const rows = theme.items
              .map((item) => {
                const state =
                  item.state === 'done'
                    ? t('chgn.rm.done')
                    : item.state === 'doing'
                      ? t('chgn.rm.doing')
                      : t('chgn.rm.plan')
                const dot = `<i class="bzs-chgn-dot ${escAttr(item.state)}"></i>`
                const tag = pluginTag(item)
                const meta =
                  '<div class="bzs-chgn-rmmeta">' +
                  (tag === '' ? '' : `<span>${esc(tag)}</span>`) +
                  `<span>${esc(state)}</span></div>`
                return (
                  '<div class="bzs-chgn-rmitem"><div class="bzs-chgn-rmhd">' +
                  dot +
                  `<div class="bzs-chgn-rmtitle">${esc(item.title)}</div></div>` +
                  meta +
                  '</div>'
                )
              })
              .join('')
            return (
              '<section class="bzs-chgn-rmtheme">' +
              `<div class="bzs-chgn-rmthemehd"><i class="bzs-chgn-bar" style="background:${escAttr(
                theme.color,
              )}"></i>` +
              `<b>${esc(theme.theme)}</b></div>` +
              `<div class="bzs-chgn-rmitems">${rows}</div></section>`
            )
          })
          .join('')
      : `<div class="bzs-chgn-rmempty">${esc(t('chgn.rm.empty'))}</div>`

  return (
    '<div class="bzs-chgn-views" data-views>' +
    `<div class="bzs-chgn-view" data-view-page="roadmap"><div class="bzs-chgn-rmlist">${roadmap}</div></div>` +
    `<div class="bzs-chgn-view" data-view-page="feature"><div class="bzs-chgn-fblist">${feedbackListHtml(
      data.feature,
    )}</div></div>` +
    `<div class="bzs-chgn-view" data-view-page="bug"><div class="bzs-chgn-fblist">${feedbackListHtml(
      data.bug,
    )}</div></div>` +
    '</div>'
  )
}

/** 页脚：GitHub 常在；QQ 与 B 站只在中文生态出现 */
export function footerLinksHtml(patrons: number): string {
  const repo =
    `<button class="bz-chg-link" type="button" data-act="repo" title="${escAttr(
      t('chgn.footer.repo'),
    )}">${BRAND_ICONS.github}</button>`
  const qq = isChineseUI()
    ? `<button class="bz-chg-link" type="button" data-act="qq" title="${escAttr(
        t('chgn.footer.qq', { num: QQ_GROUP_NUMBER }),
      )}">${BRAND_ICONS.qq}</button>`
    : ''
  const video = isChineseUI()
    ? `<button class="bz-chg-link" type="button" data-act="video" title="${escAttr(
        t('chgn.footer.video'),
      )}">${BRAND_ICONS.bili}</button>`
    : ''
  const donate =
    `<button class="bz-chg-link donate" type="button" data-act="donate" title="${escAttr(
      t('chgn.footer.support'),
    )}">${BRAND_ICONS.heart}<span>${esc(t('chgn.footer.support'))}</span>` +
    `<span class="bz-chg-count">+${patrons}</span></button>`
  return repo + qq + video + donate
}

/** 关闭钮的读屏文案 */
export function closeLabel(): string {
  return esc(t('chgn.close'))
}

export { CLOSE_SVG }
