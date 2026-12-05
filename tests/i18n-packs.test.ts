import { describe, expect, it } from 'vitest'

import { BUILTIN_CATEGORIES } from '../src/core/classify/builtin-categories'
import { EN } from '../src/i18n/en'
import { PACK_OF, LOCALES } from '../src/i18n/strings'
import { ZH } from '../src/i18n/zh'

/**
 * 内置账户是「认支付方式」推出来的固定集合，id 写死在
 * `core/account/resolve.ts` 里。这里独立列一遍：漏翻一个账户名，
 * 英文界面的账户列表就会冒出中文。
 */
const BUILTIN_ACCOUNT_IDS = [
  'acct_external',
  'acct_wechat_wallet',
  'acct_alipay_wallet',
  'acct_credit_huabei',
  'acct_credit_baitiao',
  'acct_alipay_yuebao',
  'acct_wechat_lingqiantong',
  'acct_cash',
]

/** `{name}` 这类占位符，按集合比较（顺序不影响语义） */
function placeholders(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? '').sort()
}

/**
 * 唯一的例外：分隔符天生带格式空格（英文 `"; "`）。
 * 只允许这一个 key，新增例外要改这里并写明理由。
 */
const SEPARATOR_KEYS = new Set(['common.listSep'])

describe('语言包', () => {
  it('两包的 key 集合完全一致', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(ZH).sort())
  })

  it('每条文案都不为空、不含首尾空白', () => {
    for (const locale of LOCALES) {
      const pack = PACK_OF[locale]
      for (const [key, text] of Object.entries(pack)) {
        expect(text.trim(), `${locale} 的 ${key} 是空文案`).not.toBe('')
        if (SEPARATOR_KEYS.has(key)) continue
        expect(text, `${locale} 的 ${key} 带首尾空白`).toBe(text.trim())
      }
    }
  })

  it('同一 key 在两包里的占位符一致（少一个就会丢参数）', () => {
    for (const key of Object.keys(ZH) as Array<keyof typeof ZH>) {
      expect(placeholders(ZH[key]), `${key} 的占位符不一致`).toEqual(placeholders(EN[key]))
    }
  })

  it('英文包里没有残留的中文字符（专有名词除外，靠 key 白名单兜）', () => {
    for (const [key, text] of Object.entries(EN)) {
      expect(/[\u4e00-\u9fff]/.test(text), `英文包的 ${key} 里还有中文：${text}`).toBe(false)
    }
  })

  it('每个内置分类在两种语言下都有名字', () => {
    for (const locale of LOCALES) {
      const pack = PACK_OF[locale] as Record<string, string>
      for (const category of BUILTIN_CATEGORIES) {
        const key = `cat.${category.id.replace(/^cat_/, '')}`
        expect(pack[key], `${locale} 缺分类文案 ${key}`).toBeTruthy()
      }
    }
  })

  it('每个内置账户在两种语言下都有名字', () => {
    for (const locale of LOCALES) {
      const pack = PACK_OF[locale] as Record<string, string>
      for (const id of BUILTIN_ACCOUNT_IDS) {
        const key = `acct.${id.replace(/^acct_/, '')}`
        expect(pack[key], `${locale} 缺账户文案 ${key}`).toBeTruthy()
      }
    }
  })
})
