import { beforeEach, describe, expect, it } from 'vitest'
import {
  LICENSE_STATE_KEY,
  _resetEntitlementForTests,
  _setEntitlementStorageForTests,
  clearLicense,
  currentLicenseCode,
  isPaid,
  licenseFacts,
  revalidateLicense,
} from '../src/license/entitlement'
import { _resetRevokedForTests, markRevoked, revokedCode } from '../src/license/revoked'

/* 2026-11-28：以前启动直接信 localStorage 里那份 payload，手改一个
   `{exp:0}` 就能永久激活。现在只认码原文、启动必须重新验签——这条
   用例钉住那个绕过。 */

class MemoryStorage {
  private m = new Map<string, string>()
  getItem(k: string): string | null {
    return this.m.has(k) ? (this.m.get(k) as string) : null
  }
  setItem(k: string, v: string): void {
    this.m.set(k, String(v))
  }
}

let storage: MemoryStorage

beforeEach(() => {
  storage = new MemoryStorage()
  _resetEntitlementForTests()
  _resetRevokedForTests()
  _setEntitlementStorageForTests(storage)
})

describe('启动重验 · 不信任落盘结论', () => {
  it('手改落盘 payload 不能凭空变成付费版', async () => {
    storage.setItem(
      LICENSE_STATE_KEY,
      JSON.stringify({
        code: 'BZB2.bm90LWEtY29kZQ.c2ln',
        payload: { v: 2, id: 'BZB-2026-0001', plan: 'lifetime', exp: 0 },
        activatedAt: 1,
      }),
    )
    _setEntitlementStorageForTests(storage)
    expect(isPaid()).toBe(false)
    await revalidateLicense()
    expect(isPaid()).toBe(false)
    expect(licenseFacts().reason).not.toBe('ok')
  })

  it('启动验签清掉解不开的码', async () => {
    storage.setItem(
      LICENSE_STATE_KEY,
      JSON.stringify({ code: 'BZB2.bm90LWEtY29kZQ.c2ln', activatedAt: 1 }),
    )
    _setEntitlementStorageForTests(storage)
    await revalidateLicense()
    expect(currentLicenseCode()).toBe('')
    expect(isPaid()).toBe(false)
  })

  it('没码时启动重验不报错，也不解锁', async () => {
    await revalidateLicense()
    expect(isPaid()).toBe(false)
    expect(licenseFacts().reason).toBe('none')
  })
})

describe('注销激活（clearLicense）', () => {
  /* 2026-11-30 与 Reader 对齐：换码 / 退货 / 换人时没有注销入口，用户只能去
     手改 data.json。这里钉住「清干净」：码、本地存储、停用标记三样都不留。 */

  it('有码时注销返回 true，码与落盘都被清掉', () => {
    storage.setItem(
      LICENSE_STATE_KEY,
      JSON.stringify({ code: 'BZB2.bm90LWEtY29kZQ.c2ln', activatedAt: 1 }),
    )
    _setEntitlementStorageForTests(storage)
    expect(currentLicenseCode()).not.toBe('')

    expect(clearLicense()).toBe(true)
    expect(currentLicenseCode()).toBe('')
    /* 落盘可以整条删掉、也可以留一条空码的记录；不许留下能读出已激活的状态 */
    const raw = storage.getItem(LICENSE_STATE_KEY)
    expect(raw === null || (JSON.parse(raw) as { code?: string }).code === '').toBe(true)
    expect(isPaid()).toBe(false)
  })

  it('本来就没码时返回 false，不写脏数据', () => {
    expect(clearLicense()).toBe(false)
    expect(storage.getItem(LICENSE_STATE_KEY)).toBeNull()
  })

  it('注销时连停用标记一起清：同一枚已解封的码贴回来不该被本地拦下', () => {
    storage.setItem(
      LICENSE_STATE_KEY,
      JSON.stringify({ code: 'BZB2.bm90LWEtY29kZQ.c2ln', activatedAt: 1 }),
    )
    _setEntitlementStorageForTests(storage)
    markRevoked('BZB2.bm90LWEtY29kZQ.c2ln', Date.now())
    expect(revokedCode()).toBe('BZB2.bm90LWEtY29kZQ.c2ln')

    clearLicense()
    expect(revokedCode()).toBe('')
  })
})
