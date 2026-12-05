import { describe, expect, it } from 'vitest'

import { PURCHASE_URL_INTL, SPONSOR_URL, purchaseUrl } from '../src/data/links'
import { setLocale } from '../src/i18n/strings'

/* ============================================================
 * 购买 / 赞助的去处（tests/links.test.ts）
 *
 * 与 bz Reader 同一口径：简体中文走国内赞助店，其他语言走国际店。
 * 这里钉住「按界面语言分店」这一条，别让英文用户点进国内店铺。
 * ============================================================ */

describe('purchaseUrl', () => {
  it('简体中文走国内赞助店', () => {
    setLocale('zh')
    expect(purchaseUrl()).toBe(SPONSOR_URL)
  })

  it('英文走国际店', () => {
    setLocale('en')
    expect(purchaseUrl()).toBe(PURCHASE_URL_INTL)
    setLocale('zh')
  })

  it('两个去处都不是空串，且不是同一个地址', () => {
    expect(SPONSOR_URL).not.toBe('')
    expect(PURCHASE_URL_INTL).not.toBe('')
    expect(PURCHASE_URL_INTL).not.toBe(SPONSOR_URL)
  })
})
