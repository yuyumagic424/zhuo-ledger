import { createSign, generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  REVOKED_STATE_KEY,
  _resetRevokedForTests,
  _setRevokedHttpForTests,
  _setStorageForTests,
  builtinRevokedHit,
  checkRevoked,
  markRevoked,
  revokedCheckedAt,
  revokedCode,
  revokedLastFailure,
  revokedSeenAt,
  setRevokedBackend,
} from '../src/license/revoked'
import {
  BUILTIN_REVOKED_HASHES,
  BUILTIN_REVOKED_IDS,
  BUILTIN_REVOKED_UPDATED_AT,
} from '../src/license/revoked-builtin'
import {
  LICENSE_STATE_KEY,
  _resetEntitlementForTests,
  _setEntitlementStorageForTests,
  isPaid,
  licenseFacts,
  revalidateLicense,
} from '../src/license/entitlement'
import { setVerifyPublicKeysForTest } from '../src/license/verify'

/* ============================================================
 * 内置名单（tests/revoked-builtin.test.ts）
 *
 * 断网 / 清 localStorage / 屏蔽两个域名时，包里的常量仍然把已封的码
 * 判成停用。第一组是**发布守卫**：改了 docs/revoked.json 却忘了跑
 * `npm run gen:revoked`，这里必须红。
 * ============================================================ */

const here = dirname(fileURLToPath(import.meta.url))
const listPath = join(here, '..', 'docs', 'revoked.json')

const b64url = (buf: Buffer): string =>
  Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const PUB_B64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
setVerifyPublicKeysForTest(PUB_B64, null)

function issue(payload: object): string {
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8')
  const signer = createSign('sha256')
  signer.update(bytes)
  const sig = signer.sign({ key: privateKey, dsaEncoding: 'ieee-p1363' })
  return `BZB2.${b64url(bytes)}.${b64url(sig)}`
}

/** 按生产端同样的格式签一份名单（空名单也算合法） */
function signedList(ids: string[] = [], updatedAt = 1_800_000_000_000): string {
  const text = [
    'bzr-revoked',
    '1',
    String(updatedAt),
    ids.map((x) => x.trim().toUpperCase()).sort().join(','),
    '',
  ].join('\n')
  const signer = createSign('sha256')
  signer.update(Buffer.from(text, 'utf8'))
  const sig = signer.sign({ key: privateKey, dsaEncoding: 'ieee-p1363' })
  return JSON.stringify({ v: 1, updatedAt, ids, hashes: [], sig: b64url(sig) })
}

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
  _resetRevokedForTests()
  _setStorageForTests(storage)
  _resetEntitlementForTests()
  _setEntitlementStorageForTests(storage)
})

describe('发布守卫：内置名单必须与 docs/revoked.json 同步', () => {
  it('版本号一致（改了名单忘了跑 gen:revoked 就在这里红）', () => {
    const doc = JSON.parse(readFileSync(listPath, 'utf8')) as { updatedAt: number }
    expect(BUILTIN_REVOKED_UPDATED_AT).toBe(doc.updatedAt)
  })

  it('名单里的码号一个都不能漏', () => {
    const doc = JSON.parse(readFileSync(listPath, 'utf8')) as { ids: string[] }
    for (const id of doc.ids) {
      expect(BUILTIN_REVOKED_IDS).toContain(id.trim().toUpperCase())
    }
  })

  it('名单里的老码摘要一个都不能漏', () => {
    const doc = JSON.parse(readFileSync(listPath, 'utf8')) as { hashes: string[] }
    for (const h of doc.hashes) {
      expect(BUILTIN_REVOKED_HASHES).toContain(h.trim().toLowerCase())
    }
  })
})

describe('内置名单的基本行为', () => {
  it('不在名单里的码不误杀', () => {
    expect(builtinRevokedHit(issue({ v: 2, id: 'BZB-9999-9999', plan: 'lifetime' }))).toBe(false)
  })

  it('解不开的码不当成命中', () => {
    expect(builtinRevokedHit('not-a-code')).toBe(false)
    expect(builtinRevokedHit('')).toBe(false)
  })
})

describe.runIf(BUILTIN_REVOKED_IDS.length > 0)('内置命中与解封闸门', () => {
  const targetId = BUILTIN_REVOKED_IDS[0] ?? ''
  const CODE = issue({ v: 2, id: targetId, plan: 'lifetime' })

  it('设备没见过线上名单时，内置名单命中', () => {
    expect(revokedSeenAt()).toBe(0)
    expect(builtinRevokedHit(CODE)).toBe(true)
  })

  it('设备见过更新的线上名单后，内置名单让位（解封能恢复）', () => {
    storage.setItem(
      REVOKED_STATE_KEY,
      JSON.stringify({ code: '', at: BUILTIN_REVOKED_UPDATED_AT, checkedAt: 1 }),
    )
    _resetRevokedForTests()
    expect(builtinRevokedHit(CODE)).toBe(false)
  })

  it('内置命中 → entitlement 判停用、掉回基础版', async () => {
    storage.setItem(LICENSE_STATE_KEY, JSON.stringify({ code: CODE, activatedAt: 1 }))
    _setEntitlementStorageForTests(storage)
    await revalidateLicense()
    expect(isPaid()).toBe(false)
    expect(licenseFacts().reason).toBe('revoked')
  })
})

/* ------------------------------------------------------------
 * 失败原因分得清（2026-11-28）：设置页要告诉用户「你的网络不通」
 * 还是「下载源暂时不可达」——这两句的下一步完全不同。
 * ---------------------------------------------------------- */
describe('核对失败原因', () => {
  it('两个源都明确断网 → offline', async () => {
    _setRevokedHttpForTests(async () => ({ error: 'offline' }))
    expect(await checkRevoked('BZB2.e30.c2ln', 10)).toBe('unknown')
    expect(revokedLastFailure()).toBe('offline')
  })

  it('源超时 / 返回坏数据 → source', async () => {
    _setRevokedHttpForTests(async () => ({ error: 'source' }))
    expect(await checkRevoked('BZB2.e30.c2ln', 10)).toBe('unknown')
    expect(revokedLastFailure()).toBe('source')
  })

  it('成功后清掉上次的失败原因', async () => {
    _setRevokedHttpForTests(async () => ({ error: 'offline' }))
    await checkRevoked('BZB2.e30.c2ln', 10)
    expect(revokedLastFailure()).toBe('offline')

    _setRevokedHttpForTests(async () => signedList())
    await checkRevoked('BZB2.e30.c2ln', 10)
    expect(revokedLastFailure()).toBeNull()
    expect(revokedCheckedAt()).toBeGreaterThan(0)
  })
})

/* ------------------------------------------------------------
 * 数据文件双写（2026-11-28）：只清 localStorage 不该让「已判死」
 * 这件事消失。正式数据里留一份，换机 / 清缓存后照样降级。
 * ---------------------------------------------------------- */
describe('停用标记双写', () => {
  it('只清 localStorage 也保留停用标记', () => {
    const data: { revoked: unknown } = { revoked: null }
    setRevokedBackend({
      read: () => data.revoked,
      write: (raw) => {
        data.revoked = raw
      },
    })
    markRevoked('BZB2.stale.mark.c2ln', 1_800_000_000_000)
    expect(data.revoked).toMatchObject({ code: 'BZB2.stale.mark.c2ln' })

    storage = new MemoryStorage()
    _setStorageForTests(storage)
    _resetRevokedForTests()
    expect(revokedCode()).toBe('BZB2.stale.mark.c2ln')

    setRevokedBackend(null)
  })
})
