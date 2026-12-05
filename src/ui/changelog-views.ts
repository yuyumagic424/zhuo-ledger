/**
 * 更新日志三视图的纯渲染零件（反馈卡 / 归属标签）。
 *
 * 只拼字符串，不碰 DOM、不 import obsidian：这样能在 Node 下测，
 * 桌面与手机两套标记也共用同一份卡片。
 *
 * 2026-11-30 与 Reader 对齐：三个插件的条目同屏显示（作者只维护一份
 * bzr-data.json），卡片自己标归属；以前只留 bill 自己的条目，账单还没有
 * 反馈时整页永远是空的。
 */

import { t } from '../i18n/strings'

export interface FeedbackItem {
  plugin?: string
  domain?: string
  title?: string
  desc?: string
  reply?: string
  source?: string
  href?: string
  state?: string
  submittedAt?: string
  doneAt?: string
  rejectedAt?: string
  releaseVersion?: string
  commitId?: string
  commitRepo?: string
}

export type FeedbackState = 'accepted' | 'doing' | 'done' | 'rejected' | 'invalid'

function esc(text: unknown): string {
  const raw =
    typeof text === 'string'
      ? text
      : typeof text === 'number' || typeof text === 'boolean'
        ? String(text)
        : ''
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** `2026-11-30 13:56` → `2026.11.30`；认不出就原样给回来，不猜 */
function fmtDate(raw?: string): string {
  const text = String(raw ?? '').trim()
  const date = text.slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.replace(/-/g, '.') : text
}

/**
 * 归属标签：只认已知的三个插件名，远端值先过白名单。
 *
 * `bz`（本体）还要带上功能域，读起来才是「bz · 剪藏本」而不是一个光秃秃的 bz。
 */
export function pluginTag(item: FeedbackItem): string {
  const plugin = typeof item.plugin === 'string' ? item.plugin.trim() : ''
  if (plugin === 'bz-reader' || plugin === 'reader') return 'bz reader'
  if (plugin === 'bz-bill' || plugin === 'bill') return 'bz bill'
  if (plugin === 'bz') {
    const domain = typeof item.domain === 'string' ? item.domain.trim() : ''
    return domain === '' ? 'bz' : `bz · ${domain}`
  }
  return ''
}

/** 五态推导：显式 state 优先，老数据 / 手写夹具按日期推 */
export function feedbackStateOf(item: FeedbackItem): FeedbackState {
  const state = item.state
  if (
    state === 'accepted' ||
    state === 'doing' ||
    state === 'done' ||
    state === 'rejected' ||
    state === 'invalid'
  ) {
    return state
  }
  if (item.rejectedAt) return 'rejected'
  if (item.doneAt) return 'done'
  return 'accepted'
}

function stateLabel(state: FeedbackState): string {
  const key =
    state === 'rejected'
      ? 'chgn.fb.rejected'
      : state === 'done'
        ? 'chgn.fb.done'
        : state === 'doing'
          ? 'chgn.fb.doing'
          : state === 'invalid'
            ? 'chgn.fb.invalid'
            : 'chgn.fb.accepted'
  return t(key)
}

function sourceLabel(source: string): string {
  switch (source) {
    case 'github-issue':
      return t('chgn.src.github')
    case 'qq-group':
      return t('chgn.src.qqGroup')
    case 'qq-channel':
      return t('chgn.src.qqChannel')
    case 'qq-friend':
      return t('chgn.src.qqFriend')
    case 'bili-comment':
      return t('chgn.src.biliComment')
    case 'bili-dm':
      return t('chgn.src.biliDm')
    default:
      return source
  }
}

/** 只认 https 的外链：远端数据不能把用户送到 javascript: 之类的地方 */
function safeHref(raw?: string): string {
  const href = String(raw ?? '').trim()
  if (!/^https:\/\/[^\s]+$/i.test(href)) return ''
  return href
}

/** 只给已知的三个仓库生成 commit 链接，别的仓库名一律当纯文本 */
const COMMIT_REPOS = new Set(['bz', 'bz-reader', 'bz-review', 'bz-bill'])

function commitHref(item: FeedbackItem): string {
  const id = typeof item.commitId === 'string' ? item.commitId.trim() : ''
  const repo = typeof item.commitRepo === 'string' ? item.commitRepo.trim() : ''
  if (id === '' || !COMMIT_REPOS.has(repo)) return ''
  if (!/^[0-9a-f]{7,40}$/i.test(id)) return ''
  return `https://github.com/yeshimei/${repo}/commit/${id}`
}

/** 一条反馈：状态点 + 归属 + 标题 / 描述 / 作者回复 + 来源·日期·状态 */
export function feedbackItemHtml(item: FeedbackItem): string {
  const state = feedbackStateOf(item)
  const title = typeof item.title === 'string' ? item.title : ''
  const desc = typeof item.desc === 'string' ? item.desc.trim() : ''
  const reply = typeof item.reply === 'string' ? item.reply.trim() : ''
  const tag = pluginTag(item)
  const submitted = fmtDate(item.submittedAt)
  const ended = item.rejectedAt || item.doneAt
  const endedLabel = item.rejectedAt ? t('chgn.fb.rejectedAt') : t('chgn.fb.doneAt')
  const dates =
    submitted === ''
      ? ''
      : ended
        ? `${t('chgn.fb.submitted')} ${esc(submitted)} → ${esc(endedLabel)} ${esc(fmtDate(ended))}`
        : `${t('chgn.fb.submitted')} ${esc(submitted)}`

  const source = typeof item.source === 'string' ? item.source.trim() : ''
  const href = safeHref(item.href)
  const sourceHtml =
    source === ''
      ? ''
      : href !== ''
        ? `<a class="bzs-chgn-fbsrc ${esc(source)}" href="${esc(href)}" target="_blank" rel="noopener">${esc(sourceLabel(source))}</a>`
        : `<span class="bzs-chgn-fbsrc ${esc(source)}">${esc(sourceLabel(source))}</span>`

  const release =
    state === 'done' && typeof item.releaseVersion === 'string' && item.releaseVersion.trim() !== ''
      ? `<span class="bzs-chgn-fbrelease">${esc(t('chgn.fb.release'))} ${esc(item.releaseVersion.trim())}</span>`
      : ''

  const commitUrl = commitHref(item)
  const commit =
    commitUrl !== ''
      ? `<a class="bzs-chgn-fbcommit" href="${esc(commitUrl)}" target="_blank" rel="noopener">${esc(item.commitId ?? '')} ↗</a>`
      : ''

  return (
    `<div class="bzs-chgn-fbit ${state}">` +
    '<div class="bzs-chgn-fbhd">' +
    `<i class="bzs-chgn-fbdot ${state}"></i>` +
    (tag === '' ? '' : `<span class="bzs-chgn-fbplugin">${esc(tag)}</span>`) +
    `<div class="bzs-chgn-fbtitle">${esc(title)}</div>` +
    '</div>' +
    (desc === '' ? '' : `<div class="bzs-chgn-fbdesc">${esc(desc)}</div>`) +
    (reply === '' ? '' : `<div class="bzs-chgn-fbreply">${esc(t('chgn.fb.reply'))} ${esc(reply)}</div>`) +
    '<div class="bzs-chgn-fbmeta">' +
    sourceHtml +
    release +
    commit +
    (dates === '' ? '' : `<span>${dates}</span>`) +
    `<span class="bzs-chgn-fbstate ${state}">${esc(stateLabel(state))}</span>` +
    '</div></div>'
  )
}

/** 一整桶反馈；一条都没有时给一句话，不画一张空卡片 */
export function feedbackListHtml(items: readonly FeedbackItem[]): string {
  if (items.length === 0) return `<div class="bzs-chgn-fbempty">${esc(t('chgn.fb.empty'))}</div>`
  return items.map(feedbackItemHtml).join('')
}
