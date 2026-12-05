/**
 * 在线封禁（纯核心）。
 *
 * 远端 `docs/revoked.json` 是公开文件，**必须验签**：代理 / 机场塞一份假名单
 * 就能把所有付费用户打回基础版，那比盗版更糟。所以：
 *   · 只认本地公钥验过的名单；
 *   · 拉不到 / 验签不过 / 比本地见过的还旧 —— 一律 `unknown`（放行）；
 *   · 命中就记下来，只降级不清码（用户还能看到自己的码与申诉入口）。
 *
 * 状态只存三样：被判死的码、见过的最大名单版本、上次成功核对时刻。
 * 名单内容本身不落盘：每次启动重拉。
 *
 * 网络通道由 `src/platform/license-http.ts` 注入；core 不碰 obsidian。
 */

import { b64urlToBytes, parseLicense, verifySignedBytes } from './verify'
import { BUILTIN_REVOKED_IDS, BUILTIN_REVOKED_UPDATED_AT } from './revoked-builtin'
import { TIMEOUT_JSON_MS, proxyUrl } from './remote-source'

/**
 * 三条下载通道，顺序即优先级：GitHub raw 主源 → GitHub 反代 → 码云 raw。
 *
 * 与另外两个插件（bz Reader / bz Review）同一套。国内直连 GitHub raw 常
 * 失败，只有两源时一次启动能卡十几秒；反代补上中间那一段。
 */
const GITHUB_RAW = 'https://raw.githubusercontent.com/yeshimei/bz-bill/master/docs/revoked.json'
const GITEE_RAW = 'https://gitee.com/ntbl/bz-bill/raw/master/docs/revoked.json'

export const REVOKED_URLS: readonly string[] = [GITHUB_RAW, proxyUrl(GITHUB_RAW), GITEE_RAW]

/** 本地状态键。带版本号：将来换结构时老状态自动作废 */
export const REVOKED_STATE_KEY = 'bz-bill:revoked:v1'

/**
 * 自动核对的间隔：只在启动时查一次，**24 小时内不重复**。
 *
 * 反复启停 Obsidian、切库、插件重载都不该把三条 CDN 当接口刷。用户想立刻
 * 生效就点设置页那枚「核对」——那条路 force，不走这个间隔。
 */
export const REVOKED_CHECK_GAP_MS = 24 * 60 * 60 * 1000

/** 激活时等名单的上限。激活是用户主动等待，可以比后台宽 */
export const REVOKED_ACTIVATE_TIMEOUT_MS = TIMEOUT_JSON_MS

/** 后台拉取的超时。拉不到不打扰任何人 */
const FETCH_TIMEOUT_MS = TIMEOUT_JSON_MS

/** 老码摘要长度（sha256 十六进制前 16 位 = 64 bit，够防撞） */
const HASH_LEN = 16

/** 名单结构。`sig` 覆盖固定拼接串，不签 JSON 原文（换行与键序都会漂） */
export interface RevokedDoc {
  v: 1
  updatedAt: number
  ids: string[]
  hashes: string[]
  sig: string
  /** 签名覆盖的原文数组（2026-11-28，与 Reader / Review 同口径） */
  signIds?: string[]
  signHashes?: string[]
}

/** 拉一条 URL 的文本；对象 = 明确失败原因；null = 没拿到 */
export type RevokedHttp = (
  url: string,
  timeoutMs: number,
) => Promise<string | RevokedHttpError | null>

/** clear = 名单拉到了且没有这枚码；hit = 命中；unknown = 没拉到 / 验签不过 / 旧名单；skipped = 24 小时内已经查过 */
export type RevokedVerdict = 'clear' | 'hit' | 'unknown' | 'skipped'

/** 拉取失败的结构化原因：offline = 本机没网；source = 源回了但不可用 / 超时 */
export type RevokedFail = 'offline' | 'source'

export interface RevokedHttpError {
  error: RevokedFail
}

/** 上次核对失败的原因（内存态，设置页用）；核对成功即清零 */
let lastFailure: RevokedFail | null = null

export function revokedLastFailure(): RevokedFail | null {
  return lastFailure
}

/** 本机是否明确处于断网状态（拿不到浏览器 API 就当没断） */
function offlineNow(): boolean {
  try {
    return typeof navigator !== 'undefined' && navigator.onLine === false
  } catch {
    return false
  }
}

/**
 * 把请求异常归成「本机没网」或「源不可达」。
 *
 * 只认明确的断网错误码；其余一律算源的问题——宁可让用户看「源不可达」，
 * 也不要在有网时冤枉他的网络。宿主下载层（platform/license-http）也用它。
 */
export function revokedFailureOf(error: unknown): RevokedFail {
  const msg = error instanceof Error ? `${error.name} ${error.message}` : String(error)
  if (
    /ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE|ERR_PROXY_CONNECTION_FAILED/i.test(
      msg,
    )
  ) {
    return 'offline'
  }
  return offlineNow() ? 'offline' : 'source'
}

interface State {
  /** 已被判死的码原文；空 = 没有 */
  code: string
  /** 见过的最大名单版本（updatedAt） */
  at: number
  /** 上次成功拉到名单的时刻（0 = 从没成功过）：24 小时节流用它 */
  checkedAt: number
  /** 这枚码被判死的时刻（0 = 没判死过） */
  deadAt: number
}

const EMPTY: State = { code: '', at: 0, checkedAt: 0, deadAt: 0 }

/** 本地存储的最小接口；浏览器里就是 localStorage，测试注入内存实现 */
export interface LicenseStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

let storageOverride: LicenseStorage | null = null

function store(): LicenseStorage | null {
  if (storageOverride) return storageOverride
  try {
    return typeof window.localStorage === 'undefined' ? null : window.localStorage
  } catch {
    /* 隐私模式：拿不到就算了 */
    return null
  }
}

let cached: State | null = null
let inflight: Promise<RevokedVerdict> | null = null

/**
 * 正式存储后端（2026-11-28）：指向 data.json，与授权状态同口径。
 *
 * 只清 localStorage 不该让「已判死」这件事消失：换机、清缓存、同步时
 * 至少还有一份正式数据。宿主启动时注入；纯函数测试传 null 退回 localStorage。
 */
export interface RevokedBackend {
  read(): unknown
  write(raw: { code: string; at: number; checkedAt: number; deadAt: number }): void
}

let backend: RevokedBackend | null = null

export function setRevokedBackend(b: RevokedBackend | null): void {
  backend = b
  cached = null
}

/* ── 本地状态 ─────────────────────────────────────────────── */

function stateOf(o: Partial<State> | null | undefined): State {
  return {
    code: typeof o?.code === 'string' ? o.code : '',
    at: typeof o?.at === 'number' && Number.isFinite(o.at) && o.at > 0 ? o.at : 0,
    checkedAt:
      typeof o?.checkedAt === 'number' && Number.isFinite(o.checkedAt) && o.checkedAt > 0
        ? o.checkedAt
        : 0,
    deadAt:
      typeof o?.deadAt === 'number' && Number.isFinite(o.deadAt) && o.deadAt > 0 ? o.deadAt : 0,
  }
}

function readState(): State {
  /* 先读 data.json：它是真相，localStorage 只是换机 / 清缓存后的兜底 */
  try {
    const raw = backend?.read()
    /* 对象即真相（哪怕是全零：那表示已清空，不能让旧 localStorage 复活） */
    if (raw && typeof raw === 'object') return stateOf(raw)
  } catch {
    /* 读文件失败：退回 localStorage */
  }
  try {
    const raw = store()?.getItem(REVOKED_STATE_KEY)
    if (!raw) return EMPTY
    return stateOf(JSON.parse(raw) as Partial<State> | null)
  } catch {
    return EMPTY
  }
}

function writeState(s: State): void {
  try {
    backend?.write({
      code: s.code,
      at: s.at,
      checkedAt: s.checkedAt,
      deadAt: s.deadAt,
    })
  } catch {
    /* 宿主写内存失败不该拦住判定 */
  }
  try {
    store()?.setItem(REVOKED_STATE_KEY, JSON.stringify(s))
  } catch {
    /* 写不进去不算错误：本次会话内存里还有 */
  }
}

function st(): State {
  if (!cached) cached = readState()
  return cached
}

function stateWith(patch: Partial<State>): State {
  return { ...st(), ...patch }
}

/** 统一落盘：内存与存储一步不落 */
function commitState(next: State): void {
  cached = next
  writeState(next)
}

/** 当前已被判死的码（同步，给 entitlement 的每帧判定用） */
export function revokedCode(): string {
  return st().code
}

/** 见过的最大名单版本（0 = 从没拉到过） */
export function revokedSeenAt(): number {
  return st().at
}

/** 上次成功核对名单的时刻（0 = 从没成功过） */
export function revokedCheckedAt(): number {
  return st().checkedAt
}

/** 这枚码被判死的时刻（0 = 没判死过） */
export function revokedDeadAt(): number {
  return st().deadAt
}

/** 记下这枚码已停用。`at` 只往大里走，别被旧名单顶回去 */
export function markRevoked(code: string, at: number): void {
  const now = st()
  commitState({
    code,
    at: Math.max(now.at, at),
    checkedAt: now.checkedAt,
    deadAt: Date.now(),
  })
}

/** 解封 / 换码时清掉 */
export function clearRevoked(): void {
  commitState(stateWith({ code: '', deadAt: 0 }))
}

/* ── 名单 ─────────────────────────────────────────────────── */

/**
 * 签名串。固定五段，两个仓库共用同一格式（私钥不同，名单不可互换）。
 *
 * 大小写也在这里抹平：作者手写名单时可能写小写，解析端会转成大写，
 * 两端各转一次才是同一个串——否则「名单写小写、签名照小写签」，
 * 验签时用大写重算就永远过不去。
 */
export function revokedSignText(
  doc: Pick<RevokedDoc, 'v' | 'updatedAt' | 'ids' | 'hashes' | 'signIds' | 'signHashes'>,
): string {
  /* 验签用原文数组：过滤只用于匹配（2026-11-28） */
  const ids = (doc.signIds ?? doc.ids).map((x) => x.trim().toUpperCase()).sort()
  const hashes = (doc.signHashes ?? doc.hashes).map((x) => x.trim().toLowerCase()).sort()
  return ['bzr-revoked', String(doc.v), String(doc.updatedAt), ids.join(','), hashes.join(',')].join(
    '\n',
  )
}

/** 码号形态：`BZB-2026-0001`（自己）或 `BZR-AF-2026-0176`（赞助人码） */
const ID_RE = /^(BZB|BZR|REV)-[A-Z0-9][A-Z0-9-]{2,39}$/
const HASH_RE = /^[0-9a-f]{16,64}$/

/**
 * 远端文本 → 名单。`null` = 整份不可用。
 *
 * 单条坏（码号格式不对 / 摘要不是十六进制）只丢那一条，不整份作废；
 * 空数组合法（真的没人被封）。`sig` 缺了整份不可用——没签名的名单
 * 一分钱都不值。
 */
export function parseRevoked(raw: unknown): RevokedDoc | null {
  let doc: unknown = raw
  if (typeof raw === 'string') {
    try {
      doc = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null
  const o = doc as Record<string, unknown>
  if (o.v !== 1) return null
  if (typeof o.updatedAt !== 'number' || !Number.isFinite(o.updatedAt) || o.updatedAt <= 0) {
    return null
  }
  if (!Array.isArray(o.ids) || !Array.isArray(o.hashes)) return null
  if (typeof o.sig !== 'string' || !o.sig) return null

  const signIds: string[] = []
  for (const x of o.ids) {
    if (typeof x === 'string') signIds.push(x.trim().toUpperCase())
  }
  const ids: string[] = []
  for (const id of signIds) {
    if (!ID_RE.test(id) || ids.includes(id)) continue
    ids.push(id)
  }
  const signHashes: string[] = []
  for (const x of o.hashes) {
    if (typeof x === 'string') signHashes.push(x.trim().toLowerCase())
  }
  const hashes: string[] = []
  for (const h of signHashes) {
    if (!HASH_RE.test(h) || hashes.includes(h)) continue
    hashes.push(h)
  }
  return { v: 1, updatedAt: o.updatedAt, ids, hashes, sig: o.sig, signIds, signHashes }
}

/** 验签。任何异常都算「不过」，不能把「验不了」当成「验过了」 */
export async function verifyRevoked(doc: RevokedDoc): Promise<boolean> {
  try {
    const bytes = new TextEncoder().encode(revokedSignText(doc))
    return await verifySignedBytes(bytes, b64urlToBytes(doc.sig))
  } catch {
    return false
  }
}

/** 码原文的 sha256 前 16 位：老码没有码号，只能按摘要封 */
export async function codeHash(code: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code.trim()))
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, HASH_LEN)
}

/** 这枚码在不在名单里。新码按码号比（大小写不敏感）；老码退回摘要 */
export async function revokedHit(code: string, doc: RevokedDoc): Promise<boolean> {
  const payload = parseLicense(code)?.payload
  const id = typeof payload?.id === 'string' ? payload.id.trim().toUpperCase() : ''
  if (id) return doc.ids.includes(id)
  if (doc.hashes.length === 0) return false
  return doc.hashes.includes(await codeHash(code))
}

/**
 * 内置名单命中（离线兜底，与 Reader / Review 同口径）。
 *
 * 断网、清 localStorage、屏蔽两个域名都绕不过它；设备联网拿到不早于
 * `BUILTIN_REVOKED_UPDATED_AT` 的线上名单后自动让位（解封出口）。
 */
export function builtinRevokedHit(code: string): boolean {
  if (!BUILTIN_REVOKED_UPDATED_AT) return false
  if (revokedSeenAt() >= BUILTIN_REVOKED_UPDATED_AT) return false
  const payload = parseLicense(code)?.payload
  const id = typeof payload?.id === 'string' ? payload.id.trim().toUpperCase() : ''
  if (!id) return false
  return BUILTIN_REVOKED_IDS.includes(id)
}

/* ── 拉取 ─────────────────────────────────────────────────── */

/** `?t=` 破缓存：两个域名各自会缓存一份，旧名单会把已封的码救活 */
function bust(url: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`
}

/**
 * 默认通道：没有网络实现。
 *
 * core 不 import obsidian，真正的 `requestUrl` 在
 * `src/platform/license-http.ts` 里注入；没注入时一律当作「拉不到」，
 * 激活因此会被拒——这比「没联网也放行」安全。
 */
let http: RevokedHttp = async () => null

/**
 * 三条源并发，**第一份可信的名单到了就用**，不等其余源。
 *
 * 2026-12-01 改：真机上 GitHub raw 连不上、requestUrl 拖满 15s，而码云
 * 0.7s 就回；等齐三条让每次激活都卡十几秒。现在先回者胜，但「可信」卡
 * 三道，速度换来的不是放行尺度：
 *   · 验签不过 → 当没拉到（代理 / 公共 WiFi 塞假名单）；
 *   · 比内置名单版本还旧 → 当没拉到（拿旧名单把已封的码放出来）；
 *   · 其余源的失败照常归类，供设置页区分「没网」和「源不可达」。
 */
async function pull(timeoutMs: number): Promise<RevokedDoc | null> {
  return new Promise((resolve) => {
    let settled = false
    let remaining = REVOKED_URLS.length
    let sawOffline = false
    let sawSource = false

    const finish = (doc: RevokedDoc | null): void => {
      if (settled) return
      settled = true
      lastFailure = doc ? null : sawOffline && !sawSource ? 'offline' : 'source'
      resolve(doc)
    }

    for (const url of REVOKED_URLS) {
      void http(bust(url), timeoutMs)
        .catch((error: unknown) => ({ error: revokedFailureOf(error) }))
        .then(async (result) => {
          if (settled) return
          if (typeof result === 'string') {
            const doc = parseRevoked(result)
            if (
              doc &&
              (await verifyRevoked(doc)) &&
              doc.updatedAt >= Math.max(BUILTIN_REVOKED_UPDATED_AT, revokedSeenAt())
            ) {
              finish(doc)
              return
            }
            sawSource = true
          } else if (result?.error === 'offline') {
            sawOffline = true
          } else {
            sawSource = true
          }
          remaining -= 1
          if (remaining === 0) finish(null)
        })
    }
  })
}

/* ── 对外 ─────────────────────────────────────────────────── */

/**
 * 拉一次名单并判定这枚码。**激活入口用它，不节流**。
 *
 * unknown 的语义是「这次没结论」，不是「这枚码有问题」：网络挂了、三条源
 * 都没回、验签不过、拿到的比本地见过的还旧——全都归这里。调用方按「必须
 * 联网」处理，但不要在界面上说「码无效」。
 */
export async function checkRevoked(
  code: string,
  timeoutMs = REVOKED_ACTIVATE_TIMEOUT_MS,
): Promise<RevokedVerdict> {
  const clean = code.trim()
  if (!clean) return 'unknown'

  const doc = await pull(timeoutMs)
  if (!doc) return 'unknown'

  const seen = revokedSeenAt()
  /* 旧名单：拿一份几天前的合法名单回来就能让已封的码复活，直接丢掉 */
  if (doc.updatedAt < seen) {
    lastFailure = 'source'
    return 'unknown'
  }

  /* 拉到可用的名单 = 这次核对成功：版本号与「上次核对时间」一起更新。
     24 小时节流只看 checkedAt，所以失败（网络/验签/旧名单）不会把下一次
     自动核对推迟一天。 */
  commitState(stateWith({ at: Math.max(seen, doc.updatedAt), checkedAt: Date.now() }))

  if (await revokedHit(clean, doc)) {
    markRevoked(clean, doc.updatedAt)
    return 'hit'
  }
  /* 名单里已经没有它了（作者解封）：本地标记要跟着清，否则解封也回不来 */
  if (revokedCode() === clean) clearRevoked()
  return 'clear'
}

/**
 * 自动核对（启动时调一次）。**24 小时内不重复**：成功拉到过名单就把
 * checkedAt 写下来，插件反复加载、切库、重载都不会再打 CDN。
 *
 * `force` 给设置页那枚「核对」按钮用：用户主动要最新结果，跳过 24 小时。
 * 返回值里的 `skipped` = 这 24 小时内已经查过，不是失败。
 */
export async function refreshRevoked(
  code: string,
  opts: { force?: boolean } = {},
): Promise<RevokedVerdict> {
  if (inflight) return inflight
  const clean = code.trim()
  if (!clean) return 'unknown'

  const now = Date.now()
  if (!opts.force && now - revokedCheckedAt() < REVOKED_CHECK_GAP_MS) return 'skipped'

  inflight = (async () => {
    try {
      return await checkRevoked(clean, FETCH_TIMEOUT_MS)
    } finally {
      inflight = null
    }
  })()
  return inflight
}

/* ── 测试 ─────────────────────────────────────────────────── */

/** 清空会话状态（**不动**持久化存储：持久化用例要用它） */
export function _resetRevokedForTests(): void {
  cached = null
  inflight = null
  http = async () => null
  lastFailure = null
}

/** 换掉 HTTP 通道（传 null 恢复「没有网络」） */
export function _setRevokedHttpForTests(fn: RevokedHttp | null): void {
  http = fn ?? (async () => null)
}

/** 换掉存储（传 null 用 localStorage） */
export function _setStorageForTests(s: LicenseStorage | null): void {
  storageOverride = s
  cached = null
}

/** 生产入口：由 platform 层注入 requestUrl 实现 */
export function setRevokedHttp(fn: RevokedHttp | null): void {
  http = fn ?? (async () => null)
}
