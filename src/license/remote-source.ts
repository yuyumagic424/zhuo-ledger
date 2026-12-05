/* ============================================================
 * bz bill · 三源取数（src/license/remote-source.ts）
 *
 * 2026-11-29 定：在线资源不再「GitHub 主、码云备」两条腿，改成三条平的：
 * GitHub、GitHub 反代、码云。三者同一套探活、同一套超时、同一套降级，
 * 区别只有优先级——GitHub 先，反代次之，码云最后。
 *
 * 为什么不能只靠 GitHub：国内直连 raw.githubusercontent.com 常失败，
 * 而且失败得很慢（要等 TCP 超时）。只留两条腿时，一次启动能把首屏钉住
 * 十几秒；有了反代，国内用户多数时候第一条就能拿到。
 *
 * 探活（启动时后台跑一次，不挡首屏）：
 *   · 三源并发取同一个几百字节的清单，10 秒封顶；
 *   · 结果按源缓存 10 分钟，期间取数直接跳过不通的源，省掉一次必然的超时；
 *   · 探活只回答「这条源现在通不通」，不代表某个具体文件在哪条源上有。
 *
 * 取数：
 *   · 按优先级逐个试，一个拿不到就换下一个；拿不到的源标坏 5 分钟；
 *   · 内容不合法（反代返回 HTML 错误页）只换源、不标坏——可能只是这个
 *     文件还没推到那条源上，不是整条源挂了。
 *
 * 三个插件（bz Reader / bz Review / bz bill）共用同一份实现；改这里要
 * 同步拷到另外两个仓。
 * ============================================================ */
import { requestUrl } from 'obsidian'

/** 三条源，优先级就是这个顺序 */
export type SourceId = 'github' | 'proxy' | 'gitee'

export const SOURCE_ORDER: readonly SourceId[] = ['github', 'proxy', 'gitee']

/** GitHub 反代前缀：后面直接拼 GitHub 的完整地址 */
export const PROXY_PREFIX = 'https://gh-proxy.com/'

/** 探活的单源上限。探活是后台动作，慢一点没关系 */
export const TIMEOUT_PROBE_MS = 10_000

/** 小 JSON 的单源上限（名单、配置、支持者、版本清单都在这一档） */
export const TIMEOUT_JSON_MS = 15_000

/** 探活结果的有效期 */
export const PROBE_TTL_MS = 10 * 60 * 1000

/** 某条源取数失败后，多久之内不再先试它 */
export const BAD_TTL_MS = 5 * 60 * 1000

/** 一个功能最多等多久：够三条源各超时一次（15 × 3），不会只试到一半就放弃 */
export const BUDGET_MS = 45_000

/**
 * 探针：随便一条源上都有的几十字节清单，用它判断这条源通不通。
 *
 * 用 bz Reader 的清单而不是本插件自己的：bz-bill 还没有 Release，仓库里
 * 也还没有可供公网读的清单（master 上取回来是 404），拿它当探针会把三条
 * 源全判成不通。三个插件问同一个问题（「这条 CDN 通道通不通」），共用
 * 一份探针才不会出现三份互相矛盾的结论。
 */
const PROBE_GITHUB = 'https://raw.githubusercontent.com/yeshimei/bz-reader/master/manifest.json'

const PROBE_URLS: Record<SourceId, string> = {
  github: PROBE_GITHUB,
  proxy: PROXY_PREFIX + PROBE_GITHUB,
  gitee: 'https://gitee.com/ntbl/bz-reader/raw/master/manifest.json',
}

/** 探针必须真的是那份清单：反代出错时回的是 HTML，JSON.parse 会当场失败 */
const PROBE_ID = 'bz-reader'

/** 取数函数：给一条源和时限，拿回正文；null = 这条源这次没拿到 */
export type SourceFetch = (source: SourceId, timeoutMs: number) => Promise<string | null>

const badUntil: Record<SourceId, number> = { github: 0, proxy: 0, gitee: 0 }
let probeAt = 0
let probeOk: Record<SourceId, boolean> | null = null
let probeInflight: Promise<void> | null = null
let http: (url: string, timeoutMs: number) => Promise<string | null> = defaultHttpGet

/** 生产通道：requestUrl（移动端可用、免 CORS）。race 兜超时，迟到的结果弃用 */
async function defaultHttpGet(url: string, timeoutMs: number): Promise<string | null> {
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

/** 破缓存：三条源各自会缓存，参数换一个就是新地址 */
export function withBust(url: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`
}

/** 某条 GitHub 地址对应的反代地址 */
export function proxyUrl(url: string): string {
  return PROXY_PREFIX + url
}

/** 标坏一条源：接下来的几分钟先不试它 */
export function markBad(source: SourceId, now = Date.now()): void {
  badUntil[source] = now + BAD_TTL_MS
}

/**
 * 当前可试的源，按优先级。
 *
 * 三条都被标坏 / 探活全挂时**退回完整顺序**——宁可白试一次，也不能
 * 因为一张过期的健康表让功能彻底不出声。
 */
export function healthyOrder(now = Date.now()): SourceId[] {
  const fresh = probeOk !== null && now - probeAt < PROBE_TTL_MS
  const ok = probeOk
  const list = SOURCE_ORDER.filter((id) => badUntil[id] <= now && (!fresh || !ok || ok[id]))
  return list.length ? list : [...SOURCE_ORDER]
}

function looksLikeProbe(text: string): boolean {
  try {
    const m = JSON.parse(text) as { id?: unknown }
    return m?.id === PROBE_ID
  } catch {
    return false
  }
}

/**
 * 探活三源（并发）。启动时 `void probeSources()` 调一次即可：
 *  · 10 分钟内重复调用直接返回；
 *  · 正在探时再调，共用同一个 Promise，不会把三条源刷两遍。
 */
export function probeSources(): Promise<void> {
  if (probeInflight) return probeInflight
  if (probeOk !== null && Date.now() - probeAt < PROBE_TTL_MS) return Promise.resolve()
  probeInflight = (async () => {
    const results = await Promise.all(
      SOURCE_ORDER.map(async (id) => {
        const text = await http(PROBE_URLS[id], TIMEOUT_PROBE_MS)
        return [id, !!text && looksLikeProbe(text)] as const
      }),
    )
    const ok: Record<SourceId, boolean> = { github: false, proxy: false, gitee: false }
    for (const [id, good] of results) ok[id] = good
    probeOk = ok
    probeAt = Date.now()
    /* 探活说通的，顺手把之前的坏标记清掉 */
    for (const id of SOURCE_ORDER) {
      if (ok[id]) badUntil[id] = 0
    }
  })().finally(() => {
    probeInflight = null
  })
  return probeInflight
}

export interface PickOpts {
  /** 单源上限，缺省 15 秒 */
  timeoutMs?: number
  /** 整个功能的总预算，缺省 45 秒 */
  budgetMs?: number
}

/**
 * 按优先级取第一份**内容合法**的正文。
 *
 * `accept` 由调用方给：名单验签、清单查 id、配置查必填字段——不合法就
 * 换下一条源，但不标坏（内容问题不等于通道问题）。
 */
export async function fetchFirstValid(
  fetchOne: SourceFetch,
  accept: (text: string) => boolean,
  opts: PickOpts = {},
): Promise<{ text: string; source: SourceId } | null> {
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_JSON_MS
  const deadline = Date.now() + (opts.budgetMs ?? BUDGET_MS)
  for (const id of healthyOrder()) {
    const left = deadline - Date.now()
    if (left <= 0) return null
    let text: string | null = null
    try {
      text = await fetchOne(id, Math.min(timeoutMs, left))
    } catch {
      text = null
    }
    if (text == null) {
      markBad(id)
      continue
    }
    if (accept(text)) return { text, source: id }
  }
  return null
}

/* ── 测试 ─────────────────────────────────────────────────── */

/** 清空探活与坏标记（不动任何业务缓存） */
export function _resetRemoteSourceForTests(): void {
  badUntil.github = 0
  badUntil.proxy = 0
  badUntil.gitee = 0
  probeAt = 0
  probeOk = null
  probeInflight = null
  http = defaultHttpGet
}

/** 换掉探活用的 HTTP 通道（传 null 恢复生产实现） */
export function _setProbeHttpForTests(
  fn: ((url: string, timeoutMs: number) => Promise<string | null>) | null,
): void {
  http = fn || defaultHttpGet
}
