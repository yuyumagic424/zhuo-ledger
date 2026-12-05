import { beforeEach, describe, expect, it } from 'vitest'

import {
  UPDATE_SOURCES,
  UPDATE_STATE_KEY,
  _resetUpdateForTests,
  _setUpdateHttpForTests,
  _setUpdateStorageForTests,
  checkLatestVersionNow,
  ensureLatestVersion,
  giteeManifestUrl,
  hasUpdate,
  parseUpdateState,
  readUpdateState,
  shouldCheck,
  versionFromManifest,
  writeUpdateState,
} from '../src/license/plugin-update'
import { _resetRemoteSourceForTests } from '../src/license/remote-source'

/* ============================================================
 * 版本检测（tests/plugin-update.test.ts）
 *
 * 三条口径要钉住：
 *   1. 只认本插件清单（id 不对就是拿错了仓库）；
 *   2. 版本按段比——字符串比会把 0.0.10 判得比 0.0.9 旧，升级提示永远不来；
 *   3. 拉不到时把上次的版本号留着（试用码的版本门还等着它），但别写 checkedAt。
 * ============================================================ */

class MemoryStorage {
  private m = new Map<string, string>()
  getItem(k: string): string | null {
    return this.m.has(k) ? (this.m.get(k) as string) : null
  }
  setItem(k: string, v: string): void {
    this.m.set(k, String(v))
  }
}

const MANIFEST = JSON.stringify({ id: 'bz-bill', version: '0.0.2' })

let storage: MemoryStorage

beforeEach(() => {
  storage = new MemoryStorage()
  _resetUpdateForTests()
  _setUpdateStorageForTests(storage)
  _resetRemoteSourceForTests()
})

describe('清单解析', () => {
  it('id 对得上才取版本', () => {
    expect(versionFromManifest(MANIFEST)).toBe('0.0.2')
  })

  it('别家插件的清单当没拿到', () => {
    expect(versionFromManifest(JSON.stringify({ id: 'bz-reader', version: '9.9.9' }))).toBeNull()
  })

  it('坏 JSON / 空正文 → null', () => {
    expect(versionFromManifest('{oops')).toBeNull()
    expect(versionFromManifest(null)).toBeNull()
  })

  it('码云 release JSON 里取清单资产地址', () => {
    const json = JSON.stringify({
      assets: [
        { name: 'main.js', browser_download_url: 'https://x/main.js' },
        { name: 'manifest.json', browser_download_url: 'https://x/manifest.json' },
      ],
    })
    expect(giteeManifestUrl(json)).toBe('https://x/manifest.json')
    expect(giteeManifestUrl('{"assets":[]}')).toBeNull()
  })
})

describe('版本比较', () => {
  it('0.0.10 比 0.0.9 新（字符串比会反）', () => {
    expect(hasUpdate('0.0.9', '0.0.10')).toBe(true)
  })

  it('同版 / 本机更新都不算有更新', () => {
    expect(hasUpdate('0.0.2', '0.0.2')).toBe(false)
    expect(hasUpdate('0.0.2', '0.0.1')).toBe(false)
  })

  it('空版本号一律不提示', () => {
    expect(hasUpdate('', '0.0.2')).toBe(false)
    expect(hasUpdate('0.0.2', '')).toBe(false)
  })
})

describe('24 小时节流', () => {
  const now = 1_700_000_000_000
  const DAY = 24 * 60 * 60 * 1000

  it('从没查过 → 要查', () => {
    expect(shouldCheck({ checkedAt: 0, notified: '', latest: '' }, now)).toBe(true)
  })

  it('不满 24 小时 → 不查', () => {
    expect(shouldCheck({ checkedAt: now - DAY + 1000, notified: '', latest: '' }, now)).toBe(false)
  })

  it('记录时刻在未来（改过系统时间）→ 当成过期重查，不能永久冻住', () => {
    expect(shouldCheck({ checkedAt: now + DAY, notified: '', latest: '' }, now)).toBe(true)
  })
})

describe('落盘', () => {
  it('坏数据回退空状态，不挡住检查', () => {
    expect(parseUpdateState('{oops')).toEqual({ checkedAt: 0, notified: '', latest: '' })
    expect(parseUpdateState(null)).toEqual({ checkedAt: 0, notified: '', latest: '' })
  })

  it('手册检查成功：写回 checkedAt 与 latest', async () => {
    _setUpdateHttpForTests(async () => MANIFEST)
    expect(await checkLatestVersionNow()).toBe('0.0.2')
    const state = readUpdateState()
    expect(state.latest).toBe('0.0.2')
    expect(state.checkedAt).toBeGreaterThan(0)
    expect(storage.getItem(UPDATE_STATE_KEY)).toBeTruthy()
  })

  it('手册检查失败：一个字都不动（试用码的版本门还等着它）', async () => {
    writeUpdateState({ checkedAt: 123, notified: '', latest: '0.0.1' })
    _setUpdateHttpForTests(async () => null)
    _resetRemoteSourceForTests()
    expect(await checkLatestVersionNow()).toBeNull()
    expect(readUpdateState().latest).toBe('0.0.1')
    expect(readUpdateState().checkedAt).toBe(123)
  })
})

describe('自动检查入口', () => {
  it('24 小时内有缓存就直接用，不发请求', async () => {
    writeUpdateState({ checkedAt: Date.now(), notified: '', latest: '0.0.2' })
    let calls = 0
    _setUpdateHttpForTests(async () => {
      calls += 1
      return MANIFEST
    })
    expect(await ensureLatestVersion()).toBe('0.0.2')
    expect(calls).toBe(0)
  })

  it('拉不到时回退上次版本，不把已知版本号抹掉', async () => {
    writeUpdateState({ checkedAt: 1, notified: '', latest: '0.0.2' })
    _setUpdateHttpForTests(async () => null)
    expect(await ensureLatestVersion()).toBe('0.0.2')
    expect(readUpdateState().latest).toBe('0.0.2')
  })

  it('三条源依次试：GitHub 挂就用反代', async () => {
    const seen: string[] = []
    _setUpdateHttpForTests(async (url) => {
      seen.push(url)
      return url.includes('gh-proxy') ? MANIFEST : null
    })
    expect(await ensureLatestVersion()).toBe('0.0.2')
    expect(seen[0]).toBe(UPDATE_SOURCES.githubManifest)
    expect(seen[1]).toBe(UPDATE_SOURCES.proxyManifest)
  })
})
