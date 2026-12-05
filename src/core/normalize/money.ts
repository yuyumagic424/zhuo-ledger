/**
 * 金额归一化：任意写法的「元」→ 整数「分」。
 *
 * 硬约束：金额一律存整数分。实现全程走字符串，不先 parseFloat 再乘 100，
 * 避免 `1.005 * 100 = 100.49999999999999` 这类浮点误差。
 */

import { toHalfWidth } from './text'

/**
 * 整数分 → 「12.34」文本（不带货币符号）。
 *
 * 只用于回写 `RawRecord` / prompt，不参与任何金额计算。
 * 全程字符串拼接，避免 `1234 / 100 = 12.34` 的浮点表示问题。
 */
export function centsToYuan(cents: number): string {
  const abs = Math.abs(Math.trunc(cents))
  const fen = abs % 100
  const yuan = (abs - fen) / 100
  return `${yuan}.${String(fen).padStart(2, '0')}`
}

/** 货币符号（全角 ￥ 已由 toHalfWidth 转成 ¥） */
const CURRENCY_SYMBOLS = /[¥$€£]/g

/** 合法数字：整数部分允许「无千分位」或「1,280」式千分位，小数部分至少一位 */
const NUMBER_PATTERN = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/

/**
 * 把账单里的金额字符串解析成整数分。
 *
 * 支持：
 * - `¥128.00`、`￥ 1,280.50`、`128`、`128.5 `（尾随空格）
 * - `1,280.50`（千分位逗号）
 * - `(128.00)`（会计式负数）、`-128.00`
 *
 * 小数超过两位时按第三位四舍五入（half-up）。
 * 解析不出返回 `null`，绝不抛错。
 */
export function parseAmountToCents(s: string): number | null {
  if (typeof s !== 'string') return null

  let text = toHalfWidth(s).trim()
  if (text === '') return null

  // 会计式负数：(128.00)
  let negative = false
  if (text.startsWith('(') && text.endsWith(')')) {
    negative = true
    text = text.slice(1, -1).trim()
  }

  // 去货币符号与所有空白（含千分位前的对齐空格）
  text = text.replace(CURRENCY_SYMBOLS, '').replace(/\s+/g, '')
  if (text === '') return null

  // 正负号
  if (text.startsWith('-')) {
    negative = !negative
    text = text.slice(1)
  } else if (text.startsWith('+')) {
    text = text.slice(1)
  }
  if (text === '') return null

  const match = NUMBER_PATTERN.exec(text)
  if (!match) return null

  const intDigits = (match[1] ?? '').replace(/,/g, '')
  const fracDigits = match[2] ?? ''
  if (intDigits === '') return null

  // 拼接而不是乘 100：整数部分 + 两位小数，纯字符串 → 整数
  const frac2 = fracDigits.padEnd(2, '0').slice(0, 2)
  const cents = Number(intDigits + frac2)
  if (!Number.isSafeInteger(cents)) return null

  // 第三位小数 half-up
  const extra = fracDigits.slice(2)
  const carry = extra.length > 0 && (extra.charCodeAt(0) - 48) >= 5 ? 1 : 0
  const total = cents + carry

  if (!negative) return total
  return total === 0 ? 0 : -total
}
