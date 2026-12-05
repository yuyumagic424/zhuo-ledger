/**
 * 商户名归一化 → merchantKey。
 *
 * 用于指纹与规则匹配，必须稳定：
 * - 去首尾空白、全角转半角、连续空白合一
 * - 去掉明显的订单号 / 日期 / 长数字噪声
 * - 统一小写
 */

import { toHalfWidth } from './text'

/** 订单号片段：`订单号:20260302123456789`、`订单号：8888 便利店` */
const ORDER_NO_PATTERN = /订单号\s*[:：]?\s*[A-Za-z0-9._\-#]*/g

/** 带分隔符的日期：2026-03-02 / 2026/3/2 / 2026.03.02 */
const DATE_PATTERN = /\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b/g

/** 连续 6 位以上纯数字（含 20260302 这类紧凑日期串） */
const LONG_DIGITS_PATTERN = /\d{6,}/g

/**
 * 把交易对方 / 商户名归一成稳定的 key。
 * 空输入（或全是噪声）返回空串。
 */
export function normalizeMerchant(s: string): string {
  if (typeof s !== 'string') return ''

  let text = toHalfWidth(s).trim()
  if (text === '') return ''

  // 顺序有讲究：先整段吃掉订单号，否则标签会残留成「订单号:」
  text = text.replace(ORDER_NO_PATTERN, ' ')
  text = text.replace(DATE_PATTERN, ' ')
  text = text.replace(LONG_DIGITS_PATTERN, ' ')

  text = text.replace(/\s+/g, ' ').trim()
  return text.toLowerCase()
}
