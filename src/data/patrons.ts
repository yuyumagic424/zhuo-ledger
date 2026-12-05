/* ============================================================
 * bz bill · 在线支持者名单（src/data/patrons.ts）
 *
 * 名单**不内置在插件里**：三个插件（bz / bz Reader / bz bill）共用
 * bz 主仓 `docs/patrons.json` 这一份公开数据，改名单只改那个文件、推一次，
 * 不用再发几版。
 *
 * 数据从三条源取，按优先级 GitHub → 反代 → 码云：
 *   · GitHub raw —— 主源，海外快；
 *   · GitHub 反代 —— 国内直连 GitHub 不通时的兜底；
 *   · 码云 raw   —— 国内直连。**没有跨域头**，所以只能走 Obsidian 的
 *                   requestUrl，不能用 window.fetch。
 * 单请求 15 秒封顶；URL 带 `?t=` 绕 CDN 缓存（GitHub 5 分钟、码云 60 秒）。
 *
 * 三层兜底，顺序是「先能看见，再求新」：
 *   1. 内存（本会话已拉到过）；
 *   2. 本机缓存（localStorage，**24 小时**算过期；过期也先显示，后台再校验）；
 *   3. 都没有 → 空态 + 重试。
 * 拉到坏数据时**不覆盖**已有好数据：远端坏了就让它坏着，别把名单清空。
 * 只有**拿到合法内容**才写缓存与时间戳——拉不到就不写，下次启动会再试。
 *
 * 解析端对远端内容一律不信任：顶层不是对象/缺 patrons 数组 → 整份不可用；
 * 单条字段不对 → 丢那一条。昵称与留言是别人写的字，渲染层负责转义。
 * ============================================================ */
import { requestUrl } from 'obsidian'

import {
  TIMEOUT_JSON_MS,
  fetchFirstValid,
  proxyUrl,
  withBust,
} from '../license/remote-source'

export interface Patron {
  /** 昵称（赞赏时填的，原样显示） */
  name: string
  /**
   * 金额位。
   *  - 数字：微信赞赏码收到的金额（元，按实际收到的记，3.14 就是 3.14）；
   *  - `'patron'`：不在赞赏码这条路（赞助商店买了东西），显示「赞助人」。
   */
  amount: number | 'patron'
  /** `YYYY-MM-DD` */
  date: string
  /** 留言，可以没有 */
  message?: string
}

/** 注 HTTP 通道：返回正文；null = 这条通道失败（超时 / 非 2xx / 网络错） */
export type PatronHttp = (url: string, timeoutMs: number) => Promise<string | null>

const GITHUB_RAW = 'https://raw.githubusercontent.com/yeshimei/bz/master/docs/patrons.json'
const GITEE_RAW = 'https://gitee.com/ntbl/bz/raw/master/docs/patrons.json'

/** 三条源，顺序即优先级 */
export const PATRON_URLS: readonly string[] = [GITHUB_RAW, proxyUrl(GITHUB_RAW), GITEE_RAW]

/** 按源取地址（fetchFirstValid 用） */
const URL_BY_SOURCE = {
  github: GITHUB_RAW,
  proxy: proxyUrl(GITHUB_RAW),
  gitee: GITEE_RAW,
} as const

/** 本机缓存键。带版本号：将来换结构时老缓存自动作废，不用写迁移 */
export const PATRON_CACHE_KEY = 'bz-bill:patrons:v1'

/** 拉到合法内容的缓存时长：24 小时 */
export const PATRON_CACHE_TTL_MS = 24 * 60 * 60 * 1000

/** 同一会话里失败后的重试间隔：别让反复打开弹窗把三条源当接口刷 */
export const PATRON_REFRESH_GAP_MS = 60 * 1000

const CACHE_VERSION = 1
const FETCH_TIMEOUT_MS = TIMEOUT_JSON_MS
const MAX_PATRONS = 500
const MAX_NAME = 40
const MAX_MESSAGE = 120
const MAX_AMOUNT = 99999

/** idle = 从没拉过；loading = 正在拉；ready = 有数据（含合法的空名单）；failed = 拉了但没拿到 */
export type PatronsStatus = 'idle' | 'loading' | 'ready' | 'failed'

const EMPTY: readonly Patron[] = Object.freeze([])

let memory: { list: Patron[]; at: number } | null = null
let cacheRead = false
let status: PatronsStatus = 'idle'
let lastAttempt = 0
let inflight: Promise<boolean> | null = null
const listeners = new Set<(list: readonly Patron[]) => void>()

/** 生产通道：requestUrl（移动端可用、免 CORS）。race 兜超时，迟到的结果弃用 */
async function requestText(url: string, timeoutMs: number): Promise<string | null> {
  let timer: number | null = null
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = window.setTimeout(() => resolve(null), timeoutMs)
    })
    const req = requestUrl({ url, method: 'GET', throw: false }).then((resp) => {
      if (!resp || resp.status < 200 || resp.status >= 300) return null
      return resp.text
    })
    return await Promise.race([req, timeout])
  } catch {
    return null
  } finally {
    if (timer !== null) window.clearTimeout(timer)
  }
}

let http: PatronHttp = requestText

/* ── 存储 ─────────────────────────────────────────────────── */

/** 只需要这两个方法的窄接口，便于测试注入内存实现 */
export interface PatronStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

let storageOverride: PatronStorage | null = null

function store(): PatronStorage | null {
  if (storageOverride) return storageOverride
  try {
    return typeof window.localStorage === 'undefined' ? null : window.localStorage
  } catch {
    /* 隐私模式：拿不到就算了 */
    return null
  }
}

/* ── 解析 ─────────────────────────────────────────────────── */

function cleanText(v: string): string {
  /* 控制字符逐字符换成空格：写成正则会被 lint 的 no-control-regex 拦下，
     而这里要处理的正是「远端 JSON 里可能夹着看不见的控制字符」。 */
  let out = ''
  for (const ch of v) {
    const code = ch.codePointAt(0) ?? 0
    out += code < 0x20 || code === 0x7f ? ' ' : ch
  }
  return out.replace(/\s+/g, ' ').trim()
}

/** `YYYY-MM-DD`，且是真实存在的日子（2026-13-01、2026-02-30 都不算） */
function isIsoDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return false
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (y < 2000 || y > 2100) return false
  const dt = new Date(Date.UTC(y, mo - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
}

/**
 * 一条远端记录 → 一条名单记录；任何字段不对就丢这一条。
 *
 * 昵称超长**整条丢**而不是截断：名字被切一半比不显示更失礼。留言超长截断
 * 无所谓——它本来就可能是一长句，截在 120 字仍然读得通。
 */
export function normalizePatron(raw: unknown): Patron | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>

  if (typeof o.name !== 'string') return null
  const rawName = o.name.trim()
  if (!rawName || rawName.length > MAX_NAME) return null
  const name = cleanText(rawName)
  if (!name) return null

  let amount: number | 'patron'
  if (typeof o.amount === 'number') {
    if (!Number.isFinite(o.amount) || o.amount <= 0 || o.amount > MAX_AMOUNT) return null
    amount = Math.round(o.amount * 100) / 100
  } else if (typeof o.amount === 'string' && o.amount.trim().toLowerCase() === 'patron') {
    amount = 'patron'
  } else {
    /* 字符串数字（"12"）故意不收：手改 JSON 时最容易把数字写成字符串，
       收下它会显示成「赞助人」那一路还是 ¥？两种都错，宁可丢这条。 */
    return null
  }

  const date = typeof o.date === 'string' ? o.date.trim() : ''
  if (!isIsoDate(date)) return null

  let message: string | undefined
  if (typeof o.message === 'string') {
    const m = cleanText(o.message).slice(0, MAX_MESSAGE)
    if (m) message = m
  }

  const out: Patron = { name, amount, date }
  if (message) out.message = message
  return out
}

/** 时间倒序；同日保持文件里的先后（新记的排在文件前面，所以显示时也新在前） */
function sortPatrons(list: Patron[]): Patron[] {
  return list.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
}

/**
 * 整份远端 JSON → 名单；`null` = 这份内容不可用（换下一个源 / 保留旧数据）。
 *
 * 空数组合法（真的还没有人）；「每条都坏」视为格式不对，不是空名单——
 * 否则一次手滑就能把所有用户的支持者名单清空。
 */
export function parsePatrons(raw: unknown): Patron[] | null {
  let doc: unknown = raw
  if (typeof raw === 'string') {
    try {
      doc = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null
  const list = (doc as { patrons?: unknown }).patrons
  if (!Array.isArray(list)) return null

  const out: Patron[] = []
  for (const item of list) {
    if (out.length >= MAX_PATRONS) break
    const p = normalizePatron(item)
    if (p) out.push(p)
  }
  if (list.length > 0 && out.length === 0) return null
  return sortPatrons(out)
}

/* ── 缓存 ─────────────────────────────────────────────────── */

interface CacheDoc {
  v: number
  at: number
  list: Patron[]
}

function readCache(): { list: Patron[]; at: number } | null {
  try {
    const raw = store()?.getItem(PATRON_CACHE_KEY)
    if (!raw) return null
    const doc = JSON.parse(raw) as Partial<CacheDoc> | null
    if (!doc || doc.v !== CACHE_VERSION || !Array.isArray(doc.list)) return null
    const at = typeof doc.at === 'number' && Number.isFinite(doc.at) ? doc.at : 0
    const list: Patron[] = []
    for (const it of doc.list) {
      const p = normalizePatron(it)
      if (p) list.push(p)
    }
    if (doc.list.length > 0 && list.length === 0) return null
    return { list: sortPatrons(list), at }
  } catch {
    return null
  }
}

function writeCache(v: { list: Patron[]; at: number }): void {
  try {
    store()?.setItem(
      PATRON_CACHE_KEY,
      JSON.stringify({ v: CACHE_VERSION, at: v.at, list: v.list } satisfies CacheDoc),
    )
  } catch {
    /* 隐私模式 / 配额满：本次会话内存里还有，写不进去不算错误 */
  }
}

function ensureCacheLoaded(): void {
  if (cacheRead) return
  cacheRead = true
  const c = readCache()
  if (c) {
    memory = c
    status = 'ready'
  }
}

/* ── 对外 ─────────────────────────────────────────────────── */

/** 当前名单（同步、随时可调；渲染层直接用它）。没有就是空数组 */
export function currentPatrons(): readonly Patron[] {
  ensureCacheLoaded()
  return memory ? memory.list : EMPTY
}

/** 这份名单的拉取时间（0 = 从没成功过） */
export function patronsFetchedAt(): number {
  ensureCacheLoaded()
  return memory ? memory.at : 0
}

/** 给 UI 判断「空态该写什么」：加载中 / 没拉到 / 真的没人 */
export function patronsStatus(): PatronsStatus {
  ensureCacheLoaded()
  return status
}

/** 订阅名单变化；返回退订函数。弹窗关掉时要退，否则列表一直挂着 */
export function onPatronsChange(fn: (list: readonly Patron[]) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function notify(): void {
  const list = memory ? memory.list : EMPTY
  for (const fn of [...listeners]) {
    try {
      fn(list)
    } catch {
      /* 一个订阅者抛错不该挡住其余订阅者 */
    }
  }
}

/** 按优先级取第一份能解析的名单；三条都不行 → null */
async function fetchPatrons(): Promise<Patron[] | null> {
  const got = await fetchFirstValid(
    (source, ms) => http(withBust(URL_BY_SOURCE[source]), ms),
    (text) => parsePatrons(text) !== null,
    { timeoutMs: FETCH_TIMEOUT_MS },
  )
  return got ? parsePatrons(got.text) : null
}

/**
 * 拉一次。`force` 只给「手动刷新」用——默认 60 秒内不重复请求。
 *
 * 返回值 = 这次有没有拿到**新内容**；false 不代表名单不可用（可能是节流，
 * 也可能旧数据还在）。UI 只该用它决定「要不要换成失败文案」，不该清名单。
 */
export async function refreshPatrons(opts: { force?: boolean } = {}): Promise<boolean> {
  ensureCacheLoaded()
  if (inflight) return inflight

  const now = Date.now()
  if (!opts.force) {
    const at = memory?.at ?? 0
    /* 24 小时内拉到过合法内容：直接用，不发请求（`now - at < 0` = 时间戳
       在未来，当成过期重拉，别让一次改系统时间把缓存冻住） */
    if (at > 0 && now - at >= 0 && now - at < PATRON_CACHE_TTL_MS) return false
    /* 没有缓存 / 缓存过期：同一会话里 60 秒内不重复试，失败也一样 */
    if (now - lastAttempt < PATRON_REFRESH_GAP_MS) return false
  }
  lastAttempt = now

  if (!memory) status = 'loading'

  inflight = (async () => {
    try {
      const list = await fetchPatrons()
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
export function _resetPatronsForTests(): void {
  memory = null
  cacheRead = false
  status = 'idle'
  lastAttempt = 0
  inflight = null
  listeners.clear()
  http = requestText
}

/** 换掉 HTTP 通道（传 null 恢复生产实现） */
export function _setPatronsHttpForTests(fn: PatronHttp | null): void {
  http = fn || requestText
}

/** 换存储（传 null 用 localStorage） */
export function _setPatronsStorageForTests(s: PatronStorage | null): void {
  storageOverride = s
}
