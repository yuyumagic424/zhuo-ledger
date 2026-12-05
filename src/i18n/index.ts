/**
 * i18n 入口：补两件需要宿主的事——读 Obsidian 的界面语言、按设置初始化。
 *
 * 纯核心在 `./strings`（不 import obsidian，测试与纯渲染零件直接用）；
 * 这里只做探测与初始化，所以测试不碰这个文件。
 */
import { getLanguage } from 'obsidian'

import {
  resolveLocale,
  setLocale,
  type LanguagePref,
  type Locale,
} from './strings'

export * from './strings'

/** 宿主当前的界面语言代码，读不到给空串 */
export function hostLanguageCode(): string {
  try {
    return String(getLanguage() ?? '')
  } catch {
    return ''
  }
}

/** 偏好 + 宿主语言 → 实际界面语言（插件 onload 调一次） */
export function initLocale(pref: LanguagePref, hostCode?: string | null): Locale {
  const next = resolveLocale(pref, hostCode ?? hostLanguageCode())
  setLocale(next)
  return next
}
