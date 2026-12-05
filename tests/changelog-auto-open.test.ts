import { describe, expect, it } from 'vitest'

import { shouldAutoOpenChangelog } from '../src/ui/update-bar'

/* ============================================================
 * 升级后自动弹一次更新日志（tests/changelog-auto-open.test.ts）
 *
 * 与 Reader 同一口径：**每个版本只自动弹一次**，记在 data.json 的
 * changelogSeenVersion（每台设备一份，不随库同步）。
 * 没记过（新装 / 老库升级上来）也算要弹——用户第一次装就该看到这版改了什么。
 * ============================================================ */

describe('要不要自动打开更新日志', () => {
  it('版本变了就弹', () => {
    expect(shouldAutoOpenChangelog('0.0.3', '0.0.2')).toBe(true)
  })

  it('同一版只弹一次', () => {
    expect(shouldAutoOpenChangelog('0.0.3', '0.0.3')).toBe(false)
  })

  it('没记过就弹（新装 / 老库首次升级）', () => {
    expect(shouldAutoOpenChangelog('0.0.3', '')).toBe(true)
  })

  it('拿不到本机版本号时不弹（半截状态别吓人）', () => {
    expect(shouldAutoOpenChangelog('', '0.0.2')).toBe(false)
    expect(shouldAutoOpenChangelog('   ', '')).toBe(false)
  })

  it('首尾空格不算版本变化', () => {
    expect(shouldAutoOpenChangelog(' 0.0.3 ', '0.0.3')).toBe(false)
  })
})
