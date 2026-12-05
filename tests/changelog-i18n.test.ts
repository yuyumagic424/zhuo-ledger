import { describe, expect, it } from 'vitest'

import { entryLinksHtml, footerLinksHtml, pickText } from '../src/ui/changelog-html'
import { setLocale } from '../src/i18n/strings'

/* ============================================================
 * 更新日志弹窗的语言口径（tests/changelog-i18n.test.ts）
 *
 * 三条与 bz Reader 对齐的硬规矩：
 *   1. 日志条目有中英两版，按界面语言取；英文缺译文时退回中文，不显示空白。
 *   2. QQ 频道是中文生态，英文界面不渲染那条链接。
 *   3. 页脚的 QQ 群与 B 站教程同理——英文界面只留 GitHub 与「支持作者」。
 * ============================================================ */

const entry = {
  domain: { zh: '导入账单', en: 'Import' },
  text: { zh: '一次可以选多个文件。', en: 'Pick several files at once.' },
}

describe('日志条目按界面语言取文案', () => {
  it('简中取中文', () => {
    setLocale('zh')
    expect(pickText(entry.text)).toBe('一次可以选多个文件。')
    expect(pickText(entry.domain)).toBe('导入账单')
  })

  it('英文取英文', () => {
    setLocale('en')
    expect(pickText(entry.text)).toBe('Pick several files at once.')
    setLocale('zh')
  })

  it('英文缺译文时退回中文，不显示空白', () => {
    setLocale('en')
    expect(pickText({ zh: '只有中文', en: '' })).toBe('只有中文')
    setLocale('zh')
  })
})

describe('条目尾部的 QQ 频道链接', () => {
  it('简中渲染', () => {
    setLocale('zh')
    const html = entryLinksHtml({ ...entry, qq: 'https://pd.qq.com/s/abc' })
    expect(html).toContain('pd.qq.com')
  })

  it('英文不渲染（中文生态入口）', () => {
    setLocale('en')
    const html = entryLinksHtml({ ...entry, qq: 'https://pd.qq.com/s/abc' })
    expect(html).not.toContain('pd.qq.com')
    setLocale('zh')
  })

  it('没有外链时整段不出现', () => {
    setLocale('zh')
    expect(entryLinksHtml(entry)).toBe('')
  })
})

describe('页脚入口', () => {
  it('简中：GitHub + QQ + 视频 + 支持作者', () => {
    setLocale('zh')
    const html = footerLinksHtml(12)
    expect(html).toContain('data-act="repo"')
    expect(html).toContain('data-act="qq"')
    expect(html).toContain('data-act="video"')
    expect(html).toContain('data-act="donate"')
  })

  it('英文：只留 GitHub 与支持作者', () => {
    setLocale('en')
    const html = footerLinksHtml(12)
    expect(html).toContain('data-act="repo"')
    expect(html).toContain('data-act="donate"')
    expect(html).not.toContain('data-act="qq"')
    expect(html).not.toContain('data-act="video"')
    setLocale('zh')
  })

  it('支持作者那颗带人数徽标', () => {
    setLocale('zh')
    expect(footerLinksHtml(12)).toContain('+12')
  })
})
