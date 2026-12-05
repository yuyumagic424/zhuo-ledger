/* ============================================================
 * bz bill · 插件更新检查（src/license/plugin-update.ts）
 *
 * 只做一件事：问一句「线上最新是几版」，跟当前 `manifest.version` 比。
 * 不下载、不替换、不碰插件目录——自动更新在移动端和受管环境里都是雷，
 * 提醒一句、给个下载入口就够了。
 *
 * 四条口径（与 bz Reader / bz Review 同一套）：
 *   1. **默认自动查**：没有开关，启动后后台查一次，24 小时最多一次；
 *   2. **有更新就提示，每个新版本只提示一次**：记在本地 `notified` 里；
 *   3. **失败静默**：离线、被墙、清单坏了，一个字都不说，下次启动再试；
 *   4. **只认 Release**：GitHub 的 `releases/latest/download/manifest.json`
 *      随发布自动指向最新 tag；不读 master 的清单（发版流程是先涨号后发布，
 *      master 上的版本可能比线上新）。
 *
 * 源与停用名单同一套（三源）：GitHub 直取 → GitHub 反代 → 码云。国内直连
 * GitHub 常失败，没有后两条这条功能等于没有。
 *
 * bz bill 还没有第一个 Release：三条源现在都取不到，`fetchLatestVersion()`
 * 会安静地返回 null，界面上什么都不显示。等 Release 里带上 manifest.json
 * 那一天，这段代码自动开始工作，不用再改。
 * ============================================================ */
import { requestUrl } from 'obsidian'

import { compareVersions } from '../core/version'
import { noteServerDateHeader } from './trusted-clock'
import { BUDGET_MS, TIMEOUT_JSON_MS, fetchFirstValid, proxyUrl } from './remote-source'

/** 自动检查的间隔：24 小时。反复启停、切库都不会把三条源当接口刷 */
export const UPDATE_CHECK_GAP_MS = 24 * 60 * 60 * 1000

/** 后台检查的超时（小 JSON 统一档） */
const FETCH_TIMEOUT_MS = TIMEOUT_JSON_MS

/** 本插件 id：清单里的 id 必须是它，防拿错仓库 */
const PLUGIN_ID = 'bz-bill'

const GITHUB_LATEST = 'https://github.com/yeshimei/bz-bill/releases/latest/download/manifest.json'

export const UPDATE_SOURCES = {
  /** GitHub latest 直链：版本随 Release 自动跟进，无 API 限流 */
  githubManifest: GITHUB_LATEST,
  /** 同一条直链走反代：国内直连 GitHub 不通时的第一条兜底 */
  proxyManifest: proxyUrl(GITHUB_LATEST),
  /** 码云没有 latest/download，先查 release JSON 再取 assets 里的清单 */
  giteeApi: 'https://gitee.com/api/v5/repos/ntbl/bz-bill/releases/latest',
} as const

/** 本地状态键。带版本号：将来换结构时老状态自动作废 */
export const UPDATE_STATE_KEY = 'bz-bill:update-check:v1'

export interface UpdateState {
  /** 上次成功查到版本的时间，0 = 从没查到过 */
  checkedAt: number
  /** 已经提示过的版本；空 = 没提示过 */
  notified: string
  /** 上次成功拿到的线上版本号；空 = 从没拿到过 */
  latest: string
}

export const EMPTY_UPDATE_STATE: UpdateState = { checkedAt: 0, notified: '', latest: '' }

/** 可注入的 HTTP：返回文本，失败返回 null（测试用它，不打真网络） */
export type UpdateHttp = (url: string, timeoutMs: number) => Promise<string | null>

async function requestText(url: string, timeoutMs: number): Promise<string | null> {
  let timer: number | null = null
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = window.setTimeout(() => resolve(null), timeoutMs)
    })
    const req = requestUrl({ url, method: 'GET', throw: false }).then((resp) => {
      if (!resp || resp.status < 200 || resp.status >= 300) return null
      /* 更新检查每天都会联网，顺带把服务器时间灌进可信时钟：
         这是「本地时间被调过」的第二条校准通道，不额外发请求。 */
      noteServerDateHeader(resp.headers)
      return resp.text
    })
    return await Promise.race([req, timeout])
  } catch {
    return null
  } finally {
    if (timer !== null) window.clearTimeout(timer)
  }
}

let http: UpdateHttp = requestText

/** 换 HTTP 实现（测试隔离）；传 null 恢复真实请求 */
export function _setUpdateHttpForTests(fn: UpdateHttp | null): void {
  http = fn ?? requestText
}

/* ── 存储 ─────────────────────────────────────────────────── */

/** 只需要这两个方法的窄接口，便于测试注入内存实现 */
export interface UpdateStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

let storageOverride: UpdateStorage | null = null

/**
 * 实际用的存储：测试注入的优先，否则取宿主 WebView 的 localStorage。
 *
 * 与 license/revoked 同一写法：node 下没有 localStorage 也能跑纯函数测试。
 */
function store(): UpdateStorage | null {
  if (storageOverride) return storageOverride
  try {
    return typeof window.localStorage === 'undefined' ? null : window.localStorage
  } catch {
    /* 隐私模式：拿不到就算了 */
    return null
  }
}

/* ── 解析 ─────────────────────────────────────────────────── */

/** 从一份 manifest 文本里取版本号；不是本插件的清单 / 坏 JSON 一律 null */
export function versionFromManifest(text: string | null): string | null {
  if (!text) return null
  try {
    const m = JSON.parse(text) as { id?: unknown; version?: unknown }
    if (m?.id !== PLUGIN_ID) return null
    if (typeof m.version !== 'string') return null
    const v = m.version.trim()
    return v || null
  } catch {
    return null
  }
}

/** 码云 release JSON 里清单资产的下载地址；缺了返回 null */
export function giteeManifestUrl(json: string | null): string | null {
  if (!json) return null
  try {
    const assets = (JSON.parse(json) as { assets?: unknown } | null)?.assets
    if (!Array.isArray(assets)) return null
    const hit = (assets as Array<{ name?: unknown; browser_download_url?: unknown }>).find(
      (a) => a?.name === 'manifest.json',
    )
    const url = hit?.browser_download_url
    return typeof url === 'string' && url.trim() ? url.trim() : null
  } catch {
    return null
  }
}

/**
 * 拉线上最新版本：GitHub → 反代 → 码云，按优先级。
 *
 * 只拉几百字节的清单。三条都不通返回 null——调用方**不许**把它当异常处理，
 * 离线用户不该看到任何提示。
 */
export async function fetchLatestVersion(
  timeoutMs = FETCH_TIMEOUT_MS,
  budgetMs = BUDGET_MS,
): Promise<string | null> {
  const got = await fetchFirstValid(
    async (source, ms) => {
      /* 码云没有 latest 别名：先拿 release JSON，再从资产里取清单 */
      if (source === 'gitee') {
        const release = await http(UPDATE_SOURCES.giteeApi, ms)
        const url = giteeManifestUrl(release)
        return url ? http(url, ms) : null
      }
      const url =
        source === 'proxy' ? UPDATE_SOURCES.proxyManifest : UPDATE_SOURCES.githubManifest
      return http(url, ms)
    },
    (text) => versionFromManifest(text) !== null,
    { timeoutMs, budgetMs },
  )
  return got ? versionFromManifest(got.text) : null
}

/** 24 小时节流：没查过、或距上次成功查到已经满 24 小时 */
export function shouldCheck(state: UpdateState, now: number): boolean {
  /* `since < 0` = 记录时刻在未来（系统时间被调到过未来 / 手改过 checkedAt）：
     当成「已过期」重查，不能让它把更新检查永久冻住。 */
  if (!state.checkedAt) return true
  const since = now - state.checkedAt
  return since < 0 || since >= UPDATE_CHECK_GAP_MS
}

/** 线上比当前新才算有更新；本机版本更高（自测构建）不提示 */
export function hasUpdate(current: string, latest: string): boolean {
  const c = String(current || '').trim()
  const l = String(latest || '').trim()
  if (!c || !l) return false
  return compareVersions(l, c) > 0
}

/** 这个版本还没提示过才有话说 */
export function shouldNotify(state: UpdateState, latest: string): boolean {
  return !!String(latest || '').trim() && state.notified !== String(latest).trim()
}

/** 解析本地状态：任何坏数据都回退到空状态，不让一份脏 JSON 挡住检查 */
export function parseUpdateState(raw: unknown): UpdateState {
  if (raw === null || raw === undefined || raw === '') return { ...EMPTY_UPDATE_STATE }
  let obj: unknown = raw
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw)
    } catch {
      return { ...EMPTY_UPDATE_STATE }
    }
  }
  if (!obj || typeof obj !== 'object') return { ...EMPTY_UPDATE_STATE }
  const p = obj as Partial<UpdateState>
  return {
    checkedAt: typeof p.checkedAt === 'number' && p.checkedAt > 0 ? p.checkedAt : 0,
    notified: typeof p.notified === 'string' ? p.notified : '',
    latest: typeof p.latest === 'string' ? p.latest.trim() : '',
  }
}

export function readUpdateState(): UpdateState {
  try {
    return parseUpdateState(store()?.getItem(UPDATE_STATE_KEY))
  } catch {
    return { ...EMPTY_UPDATE_STATE }
  }
}

/**
 * 写本地状态。存不下不算错误——隐私模式 / quota 满时退化成
 * 「这次会话照常提示，下次启动可能再提示一遍」，功能不能因此停摆。
 */
export function writeUpdateState(state: UpdateState): void {
  try {
    store()?.setItem(
      UPDATE_STATE_KEY,
      JSON.stringify({
        checkedAt: state.checkedAt,
        notified: state.notified,
        latest: state.latest,
      }),
    )
  } catch {
    /* 存不下：本次仍然可用 */
  }
}

/** 「忽略这一版」：只把线上版本记进 notified，checkedAt / latest 原样留着 */
export function dismissUpdate(latest: string): void {
  const v = String(latest || '').trim()
  if (!v) return
  const state = readUpdateState()
  writeUpdateState({ checkedAt: state.checkedAt, notified: v, latest: state.latest || v })
}

/**
 * 拿「线上最新版」，试用码判定与更新提醒共用这一个入口。
 *
 * 24 小时内成功查过就直接用缓存；否则重新拉。**拉不到时回退到上次拿到的
 * 版本**——离线用户手里那枚试用码还有效，不该因为一次网络抖动被锁；
 * 从没拿到过才返回 null，由调用方按「需要联网确认」处理。
 *
 * 并发调用共用同一个 Promise：启动时试用判定和更新检查几乎同时发生，
 * 不该把三条源各刷两遍。
 */
let latestInflight: Promise<string | null> | null = null

export function ensureLatestVersion(now = Date.now()): Promise<string | null> {
  if (latestInflight) return latestInflight
  const state = readUpdateState()
  /* 缓存有效期同样要防「未来时间」：since < 0 时缓存视为失效，重拉。
     否则 checkedAt 被顶到未来后，线上版本永远用旧缓存，试用码的版本门失效。 */
  const since = now - state.checkedAt
  if (state.latest && since >= 0 && since < UPDATE_CHECK_GAP_MS) {
    return Promise.resolve(state.latest)
  }
  latestInflight = (async () => {
    const latest = await fetchLatestVersion()
    if (!latest) return state.latest || null
    writeUpdateState({ checkedAt: Date.now(), notified: state.notified, latest })
    return latest
  })().finally(() => {
    latestInflight = null
  })
  return latestInflight
}

/**
 * 手动检查：**不走缓存**，拿到就写回去（顺带更新「已提示过」的判重依据）。
 *
 * 与 `ensureLatestVersion` 分开是因为两件事的失败语义不同：
 *   · 自动那条要静默、失败用缓存兜底（离线用户不该被打扰）；
 *   · 手动这条要说话、失败就得让用户知道（他正等着结果）。
 *
 * 拉不到返回 null，清空一个字的缓存都不动——不能因为一次手动检查失败
 * 就把已知的线上版本号抹掉，那样试用码的版本门会立刻失效。
 */
export async function checkLatestVersionNow(): Promise<string | null> {
  const latest = await fetchLatestVersion()
  if (!latest) return null
  const state = readUpdateState()
  writeUpdateState({ checkedAt: Date.now(), notified: state.notified, latest })
  return latest
}

/* ── 测试 ─────────────────────────────────────────────────── */

export function _resetUpdateForTests(): void {
  latestInflight = null
  http = requestText
}

/** 换存储（传 null 用 localStorage） */
export function _setUpdateStorageForTests(s: UpdateStorage | null): void {
  storageOverride = s
}
