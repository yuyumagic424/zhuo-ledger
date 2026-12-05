/**
 * 授权状态（纯核心）。
 *
 * 分两层，别混：
 *   · **验签**在 `verify.ts`，离线，回答「这枚码是真的吗」；
 *   · **授权**在这里，回答「现在算不算付费版」——要看过期、停用名单、
 *     试用版本门，其中停用名单必须联网核对一次。
 *
 * 三条硬口径（2026-11-28 与 Reader / Review 对齐）：
 *   1. **只存码，不存结论**：localStorage 里只留码原文与激活时刻，payload
 *      每次从码里现解。否则手改一个 exp 就等于永久激活。
 *   2. **启动必须真验签**：同步判定骗得过改文件，骗不过一次 ECDSA 验签。
 *   3. **首次激活强制联网**：离线验签只说明码没被改，不能说明没被封。
 *      拉不到名单一律拒（fail: offline），不给任何缓存 / 内置兜底。
 *
 * 功能限制用能力位 `can(cap)`：2026-12-01 定了四项（见下方 `Capability`）。
 * 表已定稿，**但调用点还没接**——落地时要逐个入口去接，别以为改完这张表
 * 就生效了。
 */

import { locale, t } from '../i18n/strings'
import { compareVersions } from '../core/version'
import {
  checkRevoked,
  builtinRevokedHit,
  clearRevoked,
  markRevoked,
  revokedCode,
  revokedLastFailure,
} from './revoked'
import { isTrialCode, parseLicense, verifyLicense, type LicensePayload } from './verify'
import { trustedNow } from './trusted-clock'

/** 插件版本（试用码要求最新版）；未设置时不做版本门 */
let pluginVersion = ''
let latestVersion = ''

/** 宿主启动时注入；`latestVersion` 来自更新检查，没有就留空 */
export function setEntitlementVersions(current: string, latest = ''): void {
  pluginVersion = current.trim()
  latestVersion = latest.trim()
}

/** 已授权的状态 */
export interface LicenseState {
  /** 已验签的码原文；空串 = 没激活 */
  code: string
  /** 从码里现解的 payload，**不落盘** */
  payload: LicensePayload | null
  /** 激活成功的时刻（0 = 没激活过） */
  activatedAt: number
}

const EMPTY: LicenseState = { code: '', payload: null, activatedAt: 0 }

/** 启动验签结论。同步判定只看它；pending = 还没验，按未解锁处理 */
let verifyState: 'pending' | 'ok' | 'failed' = 'pending'

/** 激活失败的原因：给界面挑话术，不给用户看「invalid」这种词 */
export type ActivateFail = 'format' | 'invalid' | 'offline' | 'revoked' | 'expired'

export type ActivateResult =
  | { ok: true; state: LicenseState; message: string }
  | { ok: false; fail: ActivateFail; message: string }

/** 给 bz 探针读的「现在为什么不是付费版」 */
export type TierReason = 'ok' | 'none' | 'expired' | 'revoked' | 'invalid' | 'unknown'

export interface LicenseFacts {
  paid: boolean
  reason: TierReason
  /** 收藏 / 激活的时刻，0 = 没有 */
  activatedAt: number
}

/** 本地存储键。带版本号：将来换结构时老状态自动作废 */
export const LICENSE_STATE_KEY = 'bz-bill:license:v1'

export interface LicenseStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/**
 * 正式存储后端（2026-11-28）：指向 data.json，与 Reader / Review 同口径。
 *
 * localStorage 只是兜底：清缓存、换机、同步时不至于丢码。宿主启动时注入，
 * 传 null 退回只写 localStorage（纯函数测试用）。
 */
export interface LicenseBackend {
  read(): unknown
  write(raw: { code: string; activatedAt: number }): void
}

let backend: LicenseBackend | null = null

/** 换后端 = 换了一份授权来源：验签结论不能跟着串过去 */
export function setLicenseBackend(b: LicenseBackend | null): void {
  backend = b
  cached = null
  verifyState = 'pending'
}

let storageOverride: LicenseStorage | null = null

function store(): LicenseStorage | null {
  if (storageOverride) return storageOverride
  try {
    return typeof window.localStorage === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

let cached: LicenseState | null = null

/**
 * 读状态。**只信码原文**：payload 从码里现解，不读落盘的那份。
 *
 * 这是 2026-11-28 修的绕过：以前把 payload 一起存下来、启动直接信它，
 * 手改一个 `{exp:0}` 就能永久激活，连签名都不用伪造。
 */
function readState(): LicenseState {
  /* 先读 data.json：它是真相，localStorage 只是换机 / 清缓存后的兜底 */
  try {
    const raw = backend?.read()
    if (raw && typeof raw === 'object') {
      const o = raw as { code?: unknown; activatedAt?: unknown }
      const code = typeof o.code === 'string' ? o.code.trim() : ''
      if (code) {
        return {
          code,
          payload: parseLicense(code)?.payload ?? null,
          activatedAt:
            typeof o.activatedAt === 'number' && Number.isFinite(o.activatedAt)
              ? o.activatedAt
              : 0,
        }
      }
    }
  } catch {
    /* 读文件失败：退回 localStorage */
  }
  try {
    const raw = store()?.getItem(LICENSE_STATE_KEY)
    if (!raw) return EMPTY
    const o = JSON.parse(raw) as { code?: unknown; activatedAt?: unknown } | null
    const code = typeof o?.code === 'string' ? o.code.trim() : ''
    if (!code) return EMPTY
    return {
      code,
      payload: parseLicense(code)?.payload ?? null,
      activatedAt:
        typeof o?.activatedAt === 'number' && Number.isFinite(o.activatedAt) ? o.activatedAt : 0,
    }
  } catch {
    return EMPTY
  }
}

function commit(next: LicenseState): LicenseState {
  cached = next
  try {
    backend?.write({ code: next.code, activatedAt: next.activatedAt })
  } catch {
    /* 宿主写内存失败不该拦住翻页 */
  }
  try {
    /* 镜像只落码与时刻；结论每次重算 */
    store()?.setItem(
      LICENSE_STATE_KEY,
      JSON.stringify({ code: next.code, activatedAt: next.activatedAt }),
    )
  } catch {
    /* 写不进去：本次会话内存里还有 */
  }
  return next
}

/** 当前状态（同步；给界面每帧判断用） */
export function getLicenseState(): LicenseState {
  if (!cached) cached = readState()
  return cached
}

/** 当前激活的码原文（没激活是空串） */
export function currentLicenseCode(): string {
  return getLicenseState().code
}

/** 码是否已过期 */
function expired(payload: LicensePayload | null, now = Date.now()): boolean {
  const exp = payload?.exp ?? 0
  return exp > 0 && now > exp
}

/**
 * 试用码的版本门。
 *
 * 只有试用码受约束：它本来就只发给「愿意帮忙试新版」的人，版本对不上就
 * 说明用户还停在旧版。买断 / 赞助人码永远不受影响。
 *
 * 拿不到最新版号时返回 'unknown'，**同样不放行**——与 Reader / Review
 * 同口径。版本号按段比而不是按字符串比：`0.0.10` 会被字符串判成比
 * `0.0.9` 旧，那样升到新版的人反而进不来。
 */
function trialGate(): 'none' | 'outdated' | 'unknown' {
  if (!latestVersion || !pluginVersion) return 'unknown'
  return compareVersions(latestVersion, pluginVersion) > 0 ? 'outdated' : 'none'
}

/** 这枚码现在算不算付费版 */
export function isPaid(now = trustedNow()): boolean {
  if (verifyState !== 'ok') return false
  const state = getLicenseState()
  if (!state.payload) return false
  if (expired(state.payload, now)) return false
  /* 名单命中的码只降级不清码：用户还能在设置页看到自己的码与申诉入口 */
  const dead = revokedCode().trim()
  if (dead && dead === state.code.trim()) return false
  if (builtinRevokedHit(state.code)) return false
  if (isTrialCode(state.payload) && trialGate() !== 'none') return false
  return true
}

/** 榜单行上的一行字：基础版 / 高级版 / 赞助人 / 到期日 */
export function licenseTierText(now = trustedNow()): string {
  const state = getLicenseState()
  const dead = revokedCode().trim()
  if (state.code && (dead === state.code.trim() || builtinRevokedHit(state.code))) {
    return t('lic.tier.revoked')
  }
  if (!state.payload) return t('lic.tier.free')
  if (expired(state.payload, now)) {
    return isTrialCode(state.payload) ? t('lic.tier.trialExpired') : t('lic.tier.free')
  }
  if (isTrialCode(state.payload)) {
    const gate = trialGate()
    if (gate === 'outdated') {
      return t('lic.tier.trialOutdated', { now: pluginVersion, latest: latestVersion })
    }
    if (gate === 'unknown') return t('lic.tier.trialNeedLatest')
  }
  if (!isPaid(now)) return t('lic.tier.free')

  const name = typeof state.payload.name === 'string' ? state.payload.name.trim() : ''
  const suffix =
    name === '' ? '' : locale() === 'zh' ? t('lic.who', { name }) : ` ${t('lic.who', { name })}`
  if (state.payload.patron === true) return `${t('lic.tier.patron')}${suffix}`

  const exp = state.payload.exp ?? 0
  const tier = exp > 0 ? t('lic.tier.until', { date: dateText(exp) }) : t('lic.tier.paid')
  return `${tier}${suffix}`
}

function dateText(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 给探针看的事实：为什么现在不是付费版，要分得出来 */
export function licenseFacts(now = trustedNow()): LicenseFacts {
  const state = getLicenseState()
  const activatedAt = state.activatedAt
  if (!state.code) return { paid: false, reason: 'none', activatedAt }

  const dead = revokedCode().trim()
  if (dead === state.code.trim() || builtinRevokedHit(state.code)) {
    return { paid: false, reason: 'revoked', activatedAt }
  }
  if (verifyState !== 'ok' || !state.payload) return { paid: false, reason: 'invalid', activatedAt }
  if (expired(state.payload, now)) return { paid: false, reason: 'expired', activatedAt }
  if (isTrialCode(state.payload)) {
    const gate = trialGate()
    if (gate === 'outdated') return { paid: false, reason: 'invalid', activatedAt }
    if (gate === 'unknown') return { paid: false, reason: 'unknown', activatedAt }
  }
  return { paid: true, reason: 'ok', activatedAt }
}

// ============================================================
// 能力位
// ============================================================

/**
 * 高级版才有的功能。
 *
 * 2026-12-01 定稿：分成四件事，不再一件事拆成三个开关。
 *
 *   ai           AI 认商户、AI 复核整批、账本问答
 *                —— 三者共用一套 Key 与端点，拆开只会让用户困惑
 *                「买了为什么还有一项不能用」
 *   screenshot   截图记一笔
 *   analysisDeep 八个分析维度 + 订阅完整清单 + 扣款日历 + 10 类异常
 *   shareCard    图表图片与分享卡
 *
 * 删掉的三个：`export` / `report`（CSV / JSON / Markdown 与月报不收费，
 * 账本本来就是明文 JSONL，锁导出等于拿用户自己的数据当人质）、
 * `batchRecategorise`（纯本地省力操作，锁它只显得抠）、
 * `invoice`（没有实现，将来真做发票再立）。
 *
 * 规则配额不在这里：它是「条数超没超」，判据在规则文件，不在授权状态。
 */
export type Capability = 'ai' | 'screenshot' | 'analysisDeep' | 'shareCard'

/** 需要高级版的能力集合 */
const PRO_ONLY: ReadonlySet<Capability> = new Set<Capability>([
  'ai',
  'screenshot',
  'analysisDeep',
  'shareCard',
])

/**
 * 这个功能现在能不能用。
 *
 * `paid` 只在测试里显式传：运行期一律取当前授权状态，别让调用点自己判断
 * 「我是不是高级版」——那就又散开了。
 */
export function can(cap: Capability, paid = isPaid()): boolean {
  if (!PRO_ONLY.has(cap)) return true
  return paid
}

// ============================================================
// 启动重验
// ============================================================

/**
 * 启动时真验一遍码（2026-11-28 与 Reader / Review 对齐）。
 *
 * 为什么非要有：`isPaid()` 是同步的，只能读已解析的 payload；如果不
 * 重新验签，改 localStorage 里那份 payload 就能伪造授权。
 *
 * 失败处理与 Reader 同口径：
 *   invalid / format / no-pubkey → 码是假的，清掉；
 *   expired                     → 签名是真的，保留码只降级；
 *   env-error                   → 码不动，但也不放行（verifyState = failed）。
 */
export async function revalidateLicense(): Promise<void> {
  const code = currentLicenseCode()
  if (!code) {
    verifyState = 'ok'
    return
  }
  const res = await verifyLicense(code, trustedNow())
  if (res.ok) {
    verifyState = 'ok'
    return
  }
  if (res.reason === 'expired') {
    verifyState = 'ok'
    return
  }
  if (res.reason === 'invalid' || res.reason === 'format' || res.reason === 'no-pubkey') {
    verifyState = 'failed'
    commit(EMPTY)
    return
  }
  verifyState = 'failed'
}

// ============================================================
// 激活
// ============================================================

/**
 * 激活一枚码。
 *
 * 顺序与 Reader / Review 完全一致：
 *   本地判死 → 验签（可信时间）→ 联网核名单 → 试用版本门 → 落状态。
 * 任何一步失败都不写存储——半吊子的状态比没状态更难排查。
 */
export async function activateLicense(code: string): Promise<ActivateResult> {
  const clean = code.trim()
  if (!clean) return { ok: false, fail: 'format', message: t('lic.noCode') }

  /* 本地已判死的码：断网也贴不回来，不必再等一次网络 */
  if (revokedCode().trim() === clean) {
    return { ok: false, fail: 'revoked', message: t('lic.err.revoked') }
  }

  /* 激活也走可信时间：先把系统时间调回到期日之前再贴码，高水位会拦住 */
  const checked = await verifyLicense(clean, trustedNow())
  if (!checked.ok) {
    const fail: ActivateFail =
      checked.reason === 'expired'
        ? 'expired'
        : checked.reason === 'format' || checked.reason === 'empty'
          ? 'format'
          : 'invalid'
    return { ok: false, fail, message: checked.message }
  }

  const verdict = await checkRevoked(clean)
  if (verdict === 'hit') {
    return { ok: false, fail: 'revoked', message: t('lic.err.revoked') }
  }
  if (verdict === 'unknown') {
    return {
      ok: false,
      fail: 'offline',
      message:
        revokedLastFailure() === 'offline' ? t('lic.err.offline') : t('lic.err.source'),
    }
  }

  if (isTrialCode(checked.payload) && trialGate() !== 'none') {
    return {
      ok: false,
      fail: 'invalid',
      message:
        trialGate() === 'outdated'
          ? t('lic.outdated', { now: pluginVersion, latest: latestVersion })
          : t('lic.needLatest'),
    }
  }

  verifyState = 'ok'
  const state = commit({
    code: clean,
    payload: checked.payload ?? null,
    activatedAt: Date.now(),
  })
  return { ok: true, state, message: checked.message }
}

/**
 * 启动时核对：先真验签，再查停用名单。
 *
 * 名单命中 → `revoked` 模块会记下来，`isPaid()` 立刻变 false；解封后
 * 名单里没了也会跟着清。拉不到不动任何状态：没结论不等于已被封。
 */
export async function refreshLicense(): Promise<void> {
  await revalidateLicense()
  const code = currentLicenseCode()
  if (!code) return
  await checkRevoked(code)
}

/* ── 注销 ─────────────────────────────────────────────────── */

/**
 * 清掉激活码（退回基础版）。返回清之前有没有码。
 *
 * 2026-11-30 与 Reader 对齐：没有注销入口时，换码 / 退货 / 转手只能去手改
 * data.json——改错了还会留下半套状态。这里一次清干净三样：
 *   · 码原文（data.json + localStorage 镜像一起清）；
 *   · 验签结论（回 pending，下次启动重新验，不会因为「刚清过」被当成已验）；
 *   · 停用标记（换码后把同一枚已解封的码贴回来，不该在联网前就被本地拦下）。
 *
 * 没码时什么都不写：返回 false，让调用方能区分「真降级」与「本来就是基础版」。
 */
export function clearLicense(): boolean {
  const had = getLicenseState().code !== ''
  if (!had) return false
  commit(EMPTY)
  /* 码没了，就没有「这枚码被停用」这回事了；名单版本号不动（那是公会数据） */
  clearRevoked()
  return true
}

/* ── 测试 ─────────────────────────────────────────────────── */

export function _resetEntitlementForTests(): void {
  cached = null
  verifyState = 'pending'
  pluginVersion = ''
  latestVersion = ''
}

export function _setEntitlementStorageForTests(s: LicenseStorage | null): void {
  storageOverride = s
  cached = null
  verifyState = 'pending'
}

/** 把当前码直接标成已封（模拟名单命中，不联网） */
export function revokeCurrentLicenseForTest(): void {
  const code = currentLicenseCode()
  if (!code) return
  markRevoked(code, Date.now())
}
