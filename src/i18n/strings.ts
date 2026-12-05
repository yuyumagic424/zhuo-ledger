/**
 * 文案纯核心：当前语言 + 取词 + 语言变化通知。
 *
 * 这一层**不 import obsidian**：界面渲染零件、纯函数测试都能直接引用；
 * 探测宿主语言那点活留给 `./index.ts`。
 *
 * 语言包是 TS 对象、编译进包体：不做运行时读盘，插件离线可用。
 * 中文是基准包与类型真源，英文包漏一条 `tsc` 直接红。
 */
import { EN } from './en'
import { ZH, type MsgKey } from './zh'

export type { MsgKey }

export type Locale = 'zh' | 'en'

/** 支持的界面语言，固定顺序（设置页按这个顺序铺按钮） */
export const LOCALES: readonly Locale[] = ['zh', 'en']

/** 每种语言用自己的语言标注自己（不走 t()） */
export const LOCALE_NAMES: Record<Locale, string> = {
  zh: '中文',
  en: 'English',
}

/** 用户偏好：跟随宿主，或手动指定 */
export type LanguagePref = 'auto' | Locale

const PACKS: Record<Locale, Record<MsgKey, string>> = {
  zh: ZH,
  en: EN,
}

/** 语言包本体（测试逐包遍历用；运行期取文案用 `t`） */
export const PACK_OF: Record<Locale, Record<MsgKey, string>> = PACKS

/** 这个值是不是我们支持的语言（`auto` 不算；设置落盘校验用） */
export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value)
}

/**
 * 当前语言。模块级状态而不是传参：文案散在几十个渲染器里，
 * 逐个加语言参数会把每个签名都改一遍。
 */
let current: Locale = 'zh'

const listeners = new Set<(locale: Locale) => void>()

/**
 * 宿主语言代码 → 我们支持的语言。
 *
 * 没有对应语言包的一律退英文——英文是国际用户的兜底。
 * 注意：空串也退英文，因为「不知道宿主说什么」时只有英文能保证看得懂；
 * 真正「偏向中文」的判断在 resolveLocale 里做。
 */
export function normalizeLocale(code: string | null | undefined): Locale {
  const raw = String(code ?? '')
    .trim()
    .toLowerCase()
    .replace(/_/g, '-')
  if (!raw) return 'en'
  return raw.split('-')[0] === 'zh' ? 'zh' : 'en'
}

/** 当前界面语言 */
export function locale(): Locale {
  return current
}

/**
 * 界面是不是简体中文——「中文生态」入口（QQ 群、B 站教程、微信赞赏码）
 * 只在这一种语言下显示。
 *
 * 与 bz Reader 同一口径（`isChineseUI`）：语言是这里唯一可靠的信号，
 * 不猜国籍、不联网判地区。英文界面里这些入口对用户没有用处，
 * 露着只会挤占位置。
 */
export function isChineseUI(): boolean {
  return current === 'zh'
}

/** 切换界面语言。返回「是否真的变了」——调用方据此决定要不要重绘。 */
export function setLocale(next: Locale): boolean {
  const code = normalizeLocale(next)
  if (code === current) return false
  current = code
  for (const fn of [...listeners]) {
    try {
      fn(code)
    } catch {
      /* 一个订阅者抛错不该让其余订阅者收不到通知 */
    }
  }
  return true
}

/** 订阅语言变化，返回退订函数 */
export function onLocaleChange(fn: (locale: Locale) => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/**
 * 取一条文案。
 *
 * 两层防御：key 不在当前包里 → 用中文包（基准，永远有）；再没有就原样
 * 返回 key。参数缺失时保留 `{name}` 占位符。
 */
export function t(key: MsgKey, params?: Record<string, string | number>): string {
  const pack = PACKS[current] ?? ZH
  const raw = pack[key] ?? ZH[key] ?? String(key)
  if (!params) return raw
  return raw.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name]
    return value === undefined || value === null ? whole : String(value)
  })
}

/**
 * 偏好 + 宿主语言 → 实际界面语言。
 *
 * 手动选择永远优先；跟随宿主时，读不到宿主语言（空串）退回中文——
 * 与 bz Reader / bz Review 同口径：这两款插件的中文用户占多数，
 * 宿主探测失败的场景多半是 WebView 上 `getLanguage()` 拿不到值。
 */
export function resolveLocale(pref: LanguagePref, hostCode?: string | null): Locale {
  if (pref !== 'auto') return normalizeLocale(pref)
  const code = String(hostCode ?? '').trim()
  return code ? normalizeLocale(code) : 'zh'
}

/** 当前语言的 BCP-47 标签（日期、数字格式化用） */
export function localeTag(): string {
  return current === 'zh' ? 'zh-CN' : 'en'
}
