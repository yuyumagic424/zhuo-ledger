import { describe, expect, it } from 'vitest'

import {
  feedbackItemHtml,
  feedbackListHtml,
  feedbackStateOf,
  pluginTag,
  type FeedbackItem,
} from '../src/ui/changelog-views'
import { toolbarHtml, viewsHtml } from '../src/ui/changelog-html'

/* ============================================================
 * 更新日志三视图里的反馈卡（tests/changelog-views.test.ts）
 *
 * 2026-11-30 用户要求「功能建议和问题反馈应该像 Reader 显示一样的内容」：
 * 三个插件的条目同屏显示，卡片自己标归属；状态五态、作者回复、来源、
 * 提交 / 完成日期都要露出来。这里钉住卡片的可见内容与降级行为。
 * ============================================================ */

const base: FeedbackItem = {
  plugin: 'bz-reader',
  title: 'PDF 划线重进后高亮错位',
  desc: '退出重进后偶发错位。',
  reply: '已改为两种端点都正确折算。',
  source: 'qq-friend',
  state: 'doing',
  submittedAt: '2026-11-30 13:56',
  commitId: '9488a77d',
}

describe('归属标签', () => {
  it('三个插件的 plugin 值翻成卡片上的名字', () => {
    expect(pluginTag({ plugin: 'bz-reader' })).toBe('bz reader')
    expect(pluginTag({ plugin: 'reader' })).toBe('bz reader')
    expect(pluginTag({ plugin: 'bz-bill' })).toBe('bz bill')
    expect(pluginTag({ plugin: 'bill' })).toBe('bz bill')
  })

  it('bz 本体带功能域', () => {
    expect(pluginTag({ plugin: 'bz', domain: '剪藏本' })).toBe('bz · 剪藏本')
    expect(pluginTag({ plugin: 'bz' })).toBe('bz')
  })

  it('不认识 / 缺失的归属不硬造一个名字', () => {
    expect(pluginTag({})).toBe('')
    expect(pluginTag({ plugin: 'nope' })).toBe('')
  })
})

describe('状态推导', () => {
  it('显式 state 优先', () => {
    expect(feedbackStateOf({ state: 'rejected' })).toBe('rejected')
    expect(feedbackStateOf({ state: 'invalid' })).toBe('invalid')
    expect(feedbackStateOf({ state: 'done' })).toBe('done')
    expect(feedbackStateOf({ state: 'doing' })).toBe('doing')
    expect(feedbackStateOf({ state: 'accepted' })).toBe('accepted')
  })

  it('老数据按日期推', () => {
    expect(feedbackStateOf({ rejectedAt: '2026-11-01' })).toBe('rejected')
    expect(feedbackStateOf({ doneAt: '2026-11-01' })).toBe('done')
    expect(feedbackStateOf({})).toBe('accepted')
  })
})

describe('卡片内容', () => {
  it('标题、描述、作者回复、来源、日期、状态都在', () => {
    const html = feedbackItemHtml(base)
    expect(html).toContain('PDF 划线重进后高亮错位')
    expect(html).toContain('退出重进后偶发错位。')
    expect(html).toContain('已改为两种端点都正确折算。')
    expect(html).toContain('QQ 好友')
    expect(html).toContain('2026.11.30')
    expect(html).toContain('进行中')
    expect(html).toContain('bz reader')
  })

  it('没有描述 / 回复时不留空行', () => {
    const html = feedbackItemHtml({ title: '只有标题' })
    expect(html).not.toContain('bzs-chgn-fbdesc')
    expect(html).not.toContain('bzs-chgn-fbreply')
  })

  it('文本一律转义，远端数据不能当 HTML 用', () => {
    const html = feedbackItemHtml({ title: '<img src=x onerror=alert(1)>' })
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img')
  })

  it('完成态带发布版本', () => {
    const html = feedbackItemHtml({ title: '改好了', state: 'done', releaseVersion: '1.5.3' })
    expect(html).toContain('1.5.3')
    expect(html).toContain('已完成')
  })

  it('空列表给一句话，不画一张空卡片', () => {
    expect(feedbackListHtml([])).toContain('bzs-chgn-fbempty')
    expect(feedbackListHtml([base])).toContain('bzs-chgn-fbit')
  })
})

/* 上架前全流程真机：点「问题反馈」按钮后正文不换页。
 * 三个 key 必须同时成立——按钮、正文、CSS 里写的是同一套，任一处跑偏都点不动。
 * 期望值写死，不从实现对端反推，否则两边一起改错时测试照样绿。 */
describe('三视图按钮与正文的 key', () => {
  const data = { reward: 0, patrons: 0, roadmapCount: 0, featureCount: 0, bugCount: 0 }
  const EXPECTED = ['bug', 'feature', 'roadmap']

  it('按钮 key 写死为 bug/feature/roadmap', () => {
    const toolbar = toolbarHtml(data)
    const buttons = [...toolbar.matchAll(/data-view-btn="([^"]+)"/g)].map((m) => m[1])
    expect(buttons.sort()).toEqual(EXPECTED)
  })

  it('正文 page key 写死为 bug/feature/roadmap', () => {
    const views = viewsHtml({ themes: [], feature: [], bug: [] })
    const pages = [...views.matchAll(/data-view-page="([^"]+)"/g)].map((m) => m[1])
    expect(pages.sort()).toEqual(EXPECTED)
  })
})
