import { describe, expect, it, vi } from 'vitest'

import {
  LOCALES,
  isChineseUI,
  normalizeLocale,
  onLocaleChange,
  resolveLocale,
  setLocale,
  t,
  type Locale,
} from '../src/i18n/strings'

describe('normalizeLocale', () => {
  it('中文各变体折成 zh', () => {
    expect(normalizeLocale('zh')).toBe('zh')
    expect(normalizeLocale('zh-CN')).toBe('zh')
    expect(normalizeLocale('zh_TW')).toBe('zh')
  })

  it('英文折成 en', () => {
    expect(normalizeLocale('en')).toBe('en')
    expect(normalizeLocale('en-GB')).toBe('en')
  })

  it('没有对应语言包的一律退英文', () => {
    expect(normalizeLocale('ja')).toBe('en')
    expect(normalizeLocale('de-DE')).toBe('en')
  })

  it('空串也退英文（这里是纯函数，兜底由 resolveLocale 决定）', () => {
    expect(normalizeLocale('')).toBe('en')
    expect(normalizeLocale(null)).toBe('en')
    expect(normalizeLocale(undefined)).toBe('en')
  })
})

describe('resolveLocale', () => {
  it('手动选语言优先于宿主', () => {
    expect(resolveLocale('en', 'zh-CN')).toBe('en')
    expect(resolveLocale('zh', 'en-US')).toBe('zh')
  })

  it('跟随宿主：宿主说英文就用英文', () => {
    expect(resolveLocale('auto', 'en-US')).toBe('en')
  })

  it('跟随宿主：读不到宿主语言时退回中文', () => {
    expect(resolveLocale('auto', '')).toBe('zh')
    expect(resolveLocale('auto', null)).toBe('zh')
  })

  it('跟随宿主：未知语言退英文（国际用户兜底）', () => {
    expect(resolveLocale('auto', 'ja-JP')).toBe('en')
  })
})

describe('t', () => {
  it('按当前语言取词', () => {
    setLocale('zh')
    expect(t('common.ok')).toBe('确定')
    setLocale('en')
    expect(t('common.ok')).toBe('OK')
  })

  it('插值替换 {name}', () => {
    setLocale('zh')
    expect(t('common.count', { n: 3 })).toBe('3 项')
    setLocale('en')
    expect(t('common.count', { n: 3 })).toBe('3 items')
  })

  it('参数缺失时保留占位符，不吞掉', () => {
    setLocale('zh')
    expect(t('common.count')).toBe('{n} 项')
  })

  it('未知 key 原样返回，不抛', () => {
    setLocale('zh')
    expect(t('nope.missing' as never)).toBe('nope.missing')
  })

  it('数字与字符串参数都能进', () => {
    setLocale('en')
    expect(t('common.named', { name: 'Ann' })).toBe('Hi Ann')
  })
})

describe('setLocale / onLocaleChange', () => {
  it('切换语言会通知订阅者', () => {
    setLocale('zh')
    const seen: Locale[] = []
    const off = onLocaleChange((l) => seen.push(l))
    setLocale('en')
    expect(seen).toEqual(['en'])
    off()
  })

  it('切成同一个语言不通知（避免无谓重绘）', () => {
    setLocale('zh')
    const spy = vi.fn()
    const off = onLocaleChange(spy)
    setLocale('zh')
    expect(spy).not.toHaveBeenCalled()
    off()
  })

  it('退订后不再收到通知', () => {
    setLocale('zh')
    const spy = vi.fn()
    const off = onLocaleChange(spy)
    off()
    setLocale('en')
    expect(spy).not.toHaveBeenCalled()
    setLocale('zh')
  })

  it('一个订阅者抛错不影响其他订阅者', () => {
    setLocale('zh')
    const good = vi.fn()
    const offBad = onLocaleChange(() => {
      throw new Error('boom')
    })
    const offGood = onLocaleChange(good)
    expect(() => setLocale('en')).not.toThrow()
    expect(good).toHaveBeenCalledWith('en')
    offBad()
    offGood()
    setLocale('zh')
  })
})

describe('LOCALES', () => {
  it('只做中英两档', () => {
    expect([...LOCALES]).toEqual(['zh', 'en'])
  })
})

describe('isChineseUI', () => {
  it('只有简体中文算中文生态', () => {
    setLocale('zh')
    expect(isChineseUI()).toBe(true)
    setLocale('en')
    expect(isChineseUI()).toBe(false)
    setLocale('zh')
  })
})
