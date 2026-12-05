import { beforeEach, describe, expect, it } from 'vitest'

import {
  SOURCE_ORDER,
  _resetRemoteSourceForTests,
  _setProbeHttpForTests,
  fetchFirstValid,
  healthyOrder,
  probeSources,
  proxyUrl,
  withBust,
} from '../src/license/remote-source'

/* ============================================================
 * 三源取数（tests/remote-source.test.ts）
 *
 * 三条源平等：同一套探活、同一套超时、同一套降级，只有优先级不同。
 * 这里测的是「谁先试、失败了怎么退、探活结果怎么用」，真实网络走真机。
 * ============================================================ */

const MANIFEST = JSON.stringify({ id: 'bz-reader', version: '1.0.0' })

beforeEach(() => {
  _resetRemoteSourceForTests()
})

describe('地址拼装', () => {
  it('反代就是给 GitHub 地址加前缀', () => {
    expect(proxyUrl('https://raw.githubusercontent.com/a/b')).toBe(
      'https://gh-proxy.com/https://raw.githubusercontent.com/a/b',
    )
  })

  it('破缓存参数不破坏已有查询串', () => {
    expect(withBust('https://a/b')).toMatch(/\?t=\d+$/)
    expect(withBust('https://a/b?x=1')).toMatch(/&t=\d+$/)
  })
})

describe('优先级与降级', () => {
  it('GitHub 能拿就不碰后面的源', async () => {
    const seen: string[] = []
    const got = await fetchFirstValid(
      async (id) => {
        seen.push(id)
        return id === 'github' ? 'ok' : null
      },
      () => true,
    )
    expect(got).toEqual({ text: 'ok', source: 'github' })
    expect(seen).toEqual(['github'])
  })

  it('GitHub 拿不到换反代，并把 GitHub 标坏', async () => {
    const seen: string[] = []
    const got = await fetchFirstValid(
      async (id) => {
        seen.push(id)
        return id === 'proxy' ? 'ok' : null
      },
      () => true,
    )
    expect(got?.source).toBe('proxy')
    expect(seen).toEqual(['github', 'proxy'])
    expect(healthyOrder()).toEqual(['proxy', 'gitee'])
  })

  it('内容不合法只换源，不把那条源标坏', async () => {
    const got = await fetchFirstValid(
      async (id) => (id === 'gitee' ? 'ok' : 'not-this-file'),
      (text) => text === 'ok',
    )
    expect(got?.source).toBe('gitee')
    /* 前两条源这次没给出合法内容，但通道是通的，下次还要先试它们 */
    expect(healthyOrder()).toEqual([...SOURCE_ORDER])
  })

  it('三条都拿不到 → null', async () => {
    expect(await fetchFirstValid(async () => null, () => true)).toBeNull()
  })
})

describe('探活', () => {
  it('并发探三条；不通的那条被跳过', async () => {
    const hit: string[] = []
    _setProbeHttpForTests(async (url) => {
      hit.push(url)
      return url.includes('gitee') ? null : MANIFEST
    })
    await probeSources()
    expect(hit).toHaveLength(3)
    expect(healthyOrder()).toEqual(['github', 'proxy'])
  })

  it('反代回来的不是清单（HTML 错误页）也算不通', async () => {
    _setProbeHttpForTests(async (url) => (url.includes('gh-proxy') ? '<html>oops</html>' : MANIFEST))
    await probeSources()
    expect(healthyOrder()).toEqual(['github', 'gitee'])
  })

  it('三条都不通：退回完整顺序，不能让功能彻底不出声', async () => {
    _setProbeHttpForTests(async () => null)
    await probeSources()
    expect(healthyOrder()).toEqual([...SOURCE_ORDER])
  })

  it('十分钟内不重复探', async () => {
    let n = 0
    _setProbeHttpForTests(async () => {
      n += 1
      return MANIFEST
    })
    await probeSources()
    expect(n).toBe(3)
    await probeSources()
    expect(n).toBe(3)
  })

  it('探活说通的源，会清掉之前的坏标记', async () => {
    await fetchFirstValid(async (id) => (id === 'github' ? null : 'ok'), () => true)
    expect(healthyOrder()).not.toContain('github')
    _setProbeHttpForTests(async () => MANIFEST)
    await probeSources()
    expect(healthyOrder()).toEqual([...SOURCE_ORDER])
  })
})
