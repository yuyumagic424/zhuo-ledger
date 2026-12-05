/* ============================================================
 * bz bill · 在线更新日志（src/data/changelog.ts）
 *
 * 日志不内置在包里：它和 bz / bz Reader 共用 bz 主仓 `docs/bzr-data.json`
 * 这一份公开数据，各取各的字段（bz 读 `changelog`、Reader 读
 * `reviewChangelog`、本插件读 `billChangelog`）。改文案只改那个文件、推一次。
 *
 * 三条源按优先级 GitHub → 反代 → 码云，与另外两个插件同一套。
 * 单请求 15 秒封顶；URL 带 `?t=` 绕 CDN 缓存。
 *
 * 缓存口径（作者 2026-11-29 定）：**只有拿到合法内容才写 24 小时时间戳**。
 * 没拉到（断网 / 三条源都不通 / 主仓还没有 billChangelog 这个字段）就什么都
 * 不写，下次启动接着试——否则一次断网会让日志空一整天。
 *
 * 解析端对远端内容一律不信任：整份不是对象、`billChangelog` 不是数组 →
 * 这份内容不可用；单条版本坏 → 丢那一条。
 * ============================================================ */
import { requestUrl } from 'obsidian'

import {
  TIMEOUT_JSON_MS,
  fetchFirstValid,
  proxyUrl,
  withBust,
} from '../license/remote-source'

/* ── 类型 ─────────────────────────────────────────────────── */

export interface L10nText {
  zh: string
  en: string
}

/** 一条日志：domain 是左侧那枚域名小标签，text 是一句话 */
export interface ChangelogEntry {
  domain: L10nText
  text: L10nText
  /** 对应的 GitHub issue；有值时正文尾部挂一个 #N 链接 */
  issue?: number
  /** 对应的 QQ 频道帖子；有值时挂「QQ 频道 ↗」 */
  qq?: string
}

/** 一个版本的日志块 */
export interface ChangelogRelease {
  version: string
  /** YYYY-MM-DD；弹窗里格式化成 2026.11.04 */
  date?: string
  added?: ChangelogEntry[]
  improved?: ChangelogEntry[]
  fixed?: ChangelogEntry[]
}

/* ── 地址 ─────────────────────────────────────────────────── */

/** 数据文件放 bz 主仓，和 patrons.json 同一个仓、同三条源 */
const GITHUB_RAW = 'https://raw.githubusercontent.com/yeshimei/bz/master/docs/bzr-data.json'
const GITEE_RAW = 'https://gitee.com/ntbl/bz/raw/master/docs/bzr-data.json'

/** 三条源，顺序即优先级 */
export const CHANGELOG_URLS: readonly string[] = [GITHUB_RAW, proxyUrl(GITHUB_RAW), GITEE_RAW]

const URL_BY_SOURCE = {
  github: GITHUB_RAW,
  proxy: proxyUrl(GITHUB_RAW),
  gitee: GITEE_RAW,
} as const

/** 本机缓存键。带版本号：将来换结构时老缓存自动作废 */
export const CHANGELOG_CACHE_KEY = 'bz-bill:changelog:v1'

/** 拉到合法内容的缓存时长：24 小时 */
export const CHANGELOG_CACHE_TTL_MS = 24 * 60 * 60 * 1000

/** 同一会话里失败后的重试间隔：别让反复开弹窗把三条源当接口刷 */
export const CHANGELOG_REFRESH_GAP_MS = 60 * 1000

const CACHE_VERSION = 1
const FETCH_TIMEOUT_MS = TIMEOUT_JSON_MS
const MAX_RELEASES = 200
const MAX_ENTRIES = 200
const MAX_TEXT = 400

/** 允许渲染成链接的域名（精确匹配 host，防 github.com.evil.com 这种） */
const SAFE_HOSTS = new Set(['github.com', 'www.github.com', 'qm.qq.com', 'pd.qq.com'])

/** 合法地址原样返回；不合法（协议 / host 不在白名单）返回 null */
export function safeLinkUrl(raw: string): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    return SAFE_HOSTS.has(u.hostname.toLowerCase()) ? u.toString() : null
  } catch {
    return null
  }
}

/* ── 解析 ─────────────────────────────────────────────────── */

/* 控制字符 \u0000-\u001f 与 \u007f：正则字面量里写控制字符会触发 no-control-regex，
   这里用 String.fromCharCode 拼出等价字符类。 */
const CONTROL_CHARS_RE = new RegExp(
  `[${Array.from({ length: 0x20 }, (_, i) => String.fromCharCode(i)).join('')}${String.fromCharCode(0x7f)}]`,
  'g',
)

function clean(s: string, max = MAX_TEXT): string {
  return s.replace(CONTROL_CHARS_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

function isIsoDate(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s)
}

function l10n(raw: unknown): L10nText | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (typeof o.zh !== 'string' || typeof o.en !== 'string') return null
  const zh = clean(o.zh)
  const en = clean(o.en)
  return zh && en ? { zh, en } : null
}

function entry(raw: unknown): ChangelogEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const domain = l10n(o.domain)
  const text = l10n(o.text)
  if (!domain || !text) return null
  const out: ChangelogEntry = { domain, text }
  if (
    typeof o.issue === 'number' &&
    Number.isInteger(o.issue) &&
    o.issue > 0 &&
    o.issue < 1_000_000
  ) {
    out.issue = o.issue
  }
  /* QQ 频道帖子：过白名单才留（渲染层还会再过一次，这里先挡住乱填的域名） */
  const qq = typeof o.qq === 'string' ? safeLinkUrl(o.qq) : null
  if (qq) out.qq = qq
  return out
}

function release(raw: unknown): ChangelogRelease | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (typeof o.version !== 'string' || !clean(o.version, 20)) return null
  const out: ChangelogRelease = { version: clean(o.version, 20) }
  if (typeof o.date === 'string' && isIsoDate(o.date)) out.date = o.date
  for (const key of ['added', 'improved', 'fixed'] as const) {
    const list = o[key]
    if (!Array.isArray(list)) continue
    const items: ChangelogEntry[] = []
    for (const it of list) {
      if (items.length >= MAX_ENTRIES) break
      const v = entry(it)
      if (v) items.push(v)
    }
    if (items.length) out[key] = items
  }
  if (!out.added && !out.improved && !out.fixed) return null
  return out
}

/**
 * 整份 bzr-data.json → 本插件的日志；`null` = 这份内容不可用。
 *
 * **没有 `billChangelog` 字段就是不可用**，不是「空日志」：主仓还没加这个
 * 字段时，宁可一条都不缓存、下次启动再试，也不要写一条「空日志」进缓存
 * 让用户干等 24 小时。显式写成 `"billChangelog": []` 才算「真的还没有内容」。
 */
export function parseBillChangelog(raw: unknown): ChangelogRelease[] | null {
  let doc: unknown = raw
  if (typeof raw === 'string') {
    try {
      doc = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null
  const list = (doc as { billChangelog?: unknown }).billChangelog
  if (!Array.isArray(list)) return null

  const out: ChangelogRelease[] = []
  for (const it of list) {
    if (out.length >= MAX_RELEASES) break
    const v = release(it)
    if (v) out.push(v)
  }
  /* 有条目却全坏 = 格式不对，不是空日志 */
  if (list.length > 0 && out.length === 0) return null
  return out
}

/** 取与 version 完全相等的那个日志块；找不到 → null */
export function pickReleaseFor(
  releases: readonly ChangelogRelease[],
  version: string,
): ChangelogRelease | null {
  const target = String(version || '')
    .replace(/^v/i, '')
    .trim()
  if (!target) return null
  return (
    releases.find(
      (r) =>
        String(r?.version || '')
          .replace(/^v/i, '')
          .trim() === target,
    ) || null
  )
}

/** 这一版有多少条改动（三段求和） */
export function releaseEntryCount(r: ChangelogRelease): number {
  return (r.added?.length || 0) + (r.improved?.length || 0) + (r.fixed?.length || 0)
}

/* ── 存储 ─────────────────────────────────────────────────── */

export interface ChangelogStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

let storageOverride: ChangelogStorage | null = null

function store(): ChangelogStorage | null {
  if (storageOverride) return storageOverride
  try {
    return typeof window.localStorage === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

/* ── 内存 / 缓存 / 拉取 ──────────────────────────────────── */

export type ChangelogStatus = 'idle' | 'loading' | 'ready' | 'failed'

const EMPTY: readonly ChangelogRelease[] = Object.freeze([])

let memory: { list: ChangelogRelease[]; at: number } | null = null
let cacheRead = false
let status: ChangelogStatus = 'idle'
let lastAttempt = 0
let inflight: Promise<boolean> | null = null
const listeners = new Set<(list: readonly ChangelogRelease[]) => void>()

export type ChangelogHttp = (url: string, timeoutMs: number) => Promise<string | null>

async function requestText(url: string, timeoutMs: number): Promise<string | null> {
  let timer: number | null = null
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = window.setTimeout(() => resolve(null), timeoutMs)
    })
    const req = requestUrl({ url, method: 'GET', throw: false }).then((resp) =>
      resp && resp.status >= 200 && resp.status < 300 ? resp.text : null,
    )
    return await Promise.race([req, timeout])
  } catch {
    return null
  } finally {
    if (timer !== null) window.clearTimeout(timer)
  }
}

let http: ChangelogHttp = requestText

interface CacheDoc {
  v: number
  at: number
  list: ChangelogRelease[]
}

function readCache(): { list: ChangelogRelease[]; at: number } | null {
  try {
    const raw = store()?.getItem(CHANGELOG_CACHE_KEY)
    if (!raw) return null
    const doc = JSON.parse(raw) as Partial<CacheDoc> | null
    if (!doc || doc.v !== CACHE_VERSION || !Array.isArray(doc.list)) return null
    const at = typeof doc.at === 'number' && Number.isFinite(doc.at) ? doc.at : 0
    const list: ChangelogRelease[] = []
    for (const it of doc.list) {
      const v = release(it)
      if (v) list.push(v)
    }
    if (doc.list.length > 0 && list.length === 0) return null
    return { list, at }
  } catch {
    return null
  }
}

function writeCache(v: { list: ChangelogRelease[]; at: number }): void {
  try {
    store()?.setItem(
      CHANGELOG_CACHE_KEY,
      JSON.stringify({ v: CACHE_VERSION, at: v.at, list: v.list } satisfies CacheDoc),
    )
  } catch {
    /* 隐私模式 / 配额满：内存里还有，写不进去不算错 */
  }
}

function ensureLoaded(): void {
  if (cacheRead) return
  cacheRead = true
  const c = readCache()
  if (c) {
    memory = c
    status = 'ready'
  }
}

function notify(): void {
  const list = memory ? memory.list : EMPTY
  for (const fn of [...listeners]) {
    try {
      fn(list)
    } catch {
      /* 一个订阅者抛错不挡其余 */
    }
  }
}

/** 当前日志（同步）；没拿到过就是空数组 */
export function currentChangelog(): readonly ChangelogRelease[] {
  ensureLoaded()
  return memory ? memory.list : EMPTY
}

/** 这份日志的拉取时间（0 = 从没成功过） */
export function changelogFetchedAt(): number {
  ensureLoaded()
  return memory ? memory.at : 0
}

/** 给 UI 判断「空态该写什么」：加载中 / 没拉到 / 真的还没有 */
export function changelogStatus(): ChangelogStatus {
  ensureLoaded()
  return status
}

/** 订阅日志变化；返回退订函数。弹窗关掉时要退，否则一直挂着 */
export function onChangelogChange(fn: (list: readonly ChangelogRelease[]) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** 按优先级取第一份能解析的日志；三条都不行 → null */
async function fetchChangelog(): Promise<ChangelogRelease[] | null> {
  const got = await fetchFirstValid(
    (source, ms) => http(withBust(URL_BY_SOURCE[source]), ms),
    (text) => parseBillChangelog(text) !== null,
    { timeoutMs: FETCH_TIMEOUT_MS },
  )
  return got ? parseBillChangelog(got.text) : null
}

/**
 * 拉一次。`force` 给「手动重试」与「打开弹窗时刷一下」用。
 *
 * 返回值 = 这次有没有拿到**新内容**；false 不代表日志不可用（可能是节流，
 * 也可能旧数据还在）。UI 只该用它决定「要不要换成失败文案」，不该清列表。
 */
export async function refreshChangelog(opts: { force?: boolean } = {}): Promise<boolean> {
  ensureLoaded()
  if (inflight) return inflight

  const now = Date.now()
  if (!opts.force) {
    const at = memory?.at ?? 0
    /* 24 小时内拿到过合法内容：直接用，不发请求（`now - at < 0` = 时间戳
       在未来，当成过期重拉） */
    if (at > 0 && now - at >= 0 && now - at < CHANGELOG_CACHE_TTL_MS) return false
    if (now - lastAttempt < CHANGELOG_REFRESH_GAP_MS) return false
  }
  lastAttempt = now
  if (!memory) status = 'loading'

  inflight = (async () => {
    try {
      const list = await fetchChangelog()
      if (!list) {
        if (!memory) {
          status = 'failed'
          notify()
        }
        return false
      }
      memory = { list, at: Date.now() }
      status = 'ready'
      writeCache(memory)
      notify()
      return true
    } catch {
      if (!memory) {
        status = 'failed'
        notify()
      }
      return false
    } finally {
      inflight = null
    }
  })()

  return inflight
}

/* ── 测试 ─────────────────────────────────────────────────── */

/** 清空会话状态（**不动**存储：缓存恢复的用例要用它） */
export function _resetChangelogForTests(): void {
  memory = null
  cacheRead = false
  status = 'idle'
  lastAttempt = 0
  inflight = null
  listeners.clear()
  http = requestText
}

/** 换掉 HTTP 通道（传 null 恢复生产实现） */
export function _setChangelogHttpForTests(fn: ChangelogHttp | null): void {
  http = fn || requestText
}

/** 换存储（传 null 用 localStorage） */
export function _setChangelogStorageForTests(s: ChangelogStorage | null): void {
  storageOverride = s
}
