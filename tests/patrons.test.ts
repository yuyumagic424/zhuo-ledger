import { beforeEach, describe, expect, it } from 'vitest'

import {
  PATRON_CACHE_KEY,
  _resetPatronsForTests,
  _setPatronsHttpForTests,
  _setPatronsStorageForTests,
  currentPatrons,
  onPatronsChange,
  parsePatrons,
  patronsFetchedAt,
  patronsStatus,
  refreshPatrons,
} from '../src/data/patrons'
import { _resetRemoteSourceForTests } from '../src/license/remote-source'

/* ============================================================
 * 在线支持者名单（tests/patrons.test.ts）
 *
 * 名单不内置：三个插件共用 bz 主仓 docs/patrons.json，本机缓存 24 小时。
 * 这一份测「远端内容不可信」那一面：格式坏、条目坏、三条源都挂、缓存是
 * 半截——任何一种都不能让弹窗崩、不能显示假数据、更不能把好缓存覆盖掉。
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

const DOC = {
  patrons: [
    { name: '阿甲', amount: 12, date: '2026-11-20' },
    { name: '阿乙', amount: 'patron', date: '2026-11-25', message: '一直在用，好用' },
  ],
}

let storage: MemoryStorage

beforeEach(() => {
  storage = new MemoryStorage()
  _resetPatronsForTests()
  _setPatronsStorageForTests(storage)
  _resetRemoteSourceForTests()
})

describe('解析远端内容', () => {
  it('按日期倒序；赞助人那一路保留', () => {
    const list = parsePatrons(JSON.stringify(DOC))
    expect(list?.map((p) => p.name)).toEqual(['阿乙', '阿甲'])
    expect(list?.[0]?.amount).toBe('patron')
  })

  it('缺 patrons 数组 → 不可用', () => {
    expect(parsePatrons('{"foo":[]}')).toBeNull()
  })

  it('空数组合法：真的还没有人', () => {
    expect(parsePatrons('{"patrons":[]}')).toEqual([])
  })

  it('单条坏只丢那一条', () => {
    const list = parsePatrons(
      JSON.stringify({
        patrons: [
          { name: '好的', amount: 5, date: '2026-11-20' },
          { name: '', amount: 5, date: '2026-11-20' },
          { name: '金额是字符串', amount: '5', date: '2026-11-20' },
          { name: '日期是假的', amount: 5, date: '2026-02-30' },
        ],
      }),
    )
    expect(list?.map((p) => p.name)).toEqual(['好的'])
  })

  it('每条都坏 → 不可用，别把名单清空', () => {
    expect(parsePatrons(JSON.stringify({ patrons: [{ name: '' }] }))).toBeNull()
  })

  it('控制字符被抹成空格，不留看不见的乱码', () => {
    const list = parsePatrons(
      JSON.stringify({ patrons: [{ name: '阿\u0000甲', amount: 1, date: '2026-11-20' }] }),
    )
    expect(list?.[0]?.name).toBe('阿 甲')
  })
})

describe('缓存口径', () => {
  it('拿到合法内容才写缓存：24 小时内不再发请求', async () => {
    let calls = 0
    _setPatronsHttpForTests(async () => {
      calls += 1
      return JSON.stringify(DOC)
    })

    expect(await refreshPatrons()).toBe(true)
    expect(calls).toBe(1)
    expect(patronsStatus()).toBe('ready')
    expect(patronsFetchedAt()).toBeGreaterThan(0)

    /* 换一次会话：应直接吃缓存 */
    _resetPatronsForTests()
    _setPatronsStorageForTests(storage)
    _resetRemoteSourceForTests()
    _setPatronsHttpForTests(async () => {
      calls += 1
      return JSON.stringify(DOC)
    })
    expect(await refreshPatrons()).toBe(false)
    expect(calls).toBe(1)
    expect(currentPatrons()).toHaveLength(2)
  })

  it('没拉到就不写时间戳：下次启动还会再试', async () => {
    _setPatronsHttpForTests(async () => null)
    expect(await refreshPatrons()).toBe(false)
    expect(patronsStatus()).toBe('failed')
    expect(storage.getItem(PATRON_CACHE_KEY)).toBeNull()

    _resetPatronsForTests()
    _setPatronsStorageForTests(storage)
    _resetRemoteSourceForTests()
    let calls = 0
    _setPatronsHttpForTests(async () => {
      calls += 1
      return JSON.stringify(DOC)
    })
    expect(await refreshPatrons()).toBe(true)
    expect(calls).toBe(1)
  })

  it('远端坏数据不覆盖已有好缓存', async () => {
    _setPatronsHttpForTests(async () => JSON.stringify(DOC))
    expect(await refreshPatrons()).toBe(true)

    _setPatronsHttpForTests(async () => '{"patrons":"oops"}')
    _resetRemoteSourceForTests()
    expect(await refreshPatrons({ force: true })).toBe(false)
    expect(currentPatrons()).toHaveLength(2)
  })

  it('名单变了会通知订阅者；退订后不再收', async () => {
    _setPatronsHttpForTests(async () => JSON.stringify(DOC))
    const seen: number[] = []
    const off = onPatronsChange((list) => seen.push(list.length))

    await refreshPatrons()
    expect(seen).toEqual([2])

    off()
    _resetRemoteSourceForTests()
    await refreshPatrons({ force: true })
    expect(seen).toEqual([2])
  })
})
