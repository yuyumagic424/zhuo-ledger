import { describe, expect, it } from 'vitest'

import { avatarColor, initialOf } from '../src/ui/avatar'

describe('initialOf', () => {
  it('中文取第一个字', () => {
    expect(initialOf('瑞幸咖啡')).toBe('瑞')
  })

  it('英文转大写', () => {
    expect(initialOf('pdd')).toBe('P')
  })

  it('前后空白不影响取字', () => {
    expect(initialOf('  王紫榴 ')).toBe('王')
  })

  it('空名字给占位点，不能是空字符串', () => {
    expect(initialOf('')).toBe('·')
    expect(initialOf('   ')).toBe('·')
  })
})

describe('avatarColor', () => {
  it('同一个名字每次都是同一个颜色', () => {
    expect(avatarColor('拼多多')).toBe(avatarColor('拼多多'))
  })

  it('返回合法十六进制色', () => {
    expect(avatarColor('拼多多')).toMatch(/^#[0-9a-f]{6}$/i)
  })

  it('空名字也能给色，不抛错', () => {
    expect(avatarColor('')).toMatch(/^#[0-9a-f]{6}$/i)
  })

  it('不同名字不要都挤到同一个色上', () => {
    const names = ['拼多多', '瑞幸咖啡', '王紫榴', '清岗涧卫生室', '链动小铺', '候妮']
    const colors = new Set(names.map((name) => avatarColor(name)))
    expect(colors.size).toBeGreaterThan(1)
  })
})
