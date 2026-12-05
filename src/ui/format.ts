import type { DropReason, FlowType, SourceId } from '../core/model/types'
import { localeTag, t, type MsgKey } from '../i18n/strings'

/** 分 → "1,234.56"；negative 为 true 时加负号 */
export function formatCents(cents: number, negative = false): string {
  const value = Math.abs(cents) / 100
  const text = value.toLocaleString(localeTag(), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return negative ? `-${text}` : text
}

/** 带符号的金额，用于列表展示 */
export function formatSigned(cents: number, flowType: FlowType): string {
  if (flowType === 'income') return `+${formatCents(cents)}`
  if (flowType === 'refund') return `+${formatCents(cents)}`
  if (flowType === 'transfer') return formatCents(cents)
  return `-${formatCents(cents)}`
}

/** 2026-11-12T23:38:21+08:00 → 11-12 23:38 */
export function formatShortTime(iso: string): string {
  const text = iso.slice(0, 16).replace('T', ' ')
  return text.length >= 16 ? text.slice(5) : text
}

/** 2026-11-12T23:38:21+08:00 → 2026-11-12 */
export function formatDay(iso: string): string {
  return iso.slice(0, 10)
}

const SOURCE_KEYS: Record<SourceId, MsgKey> = {
  alipay: 'source.alipay',
  wechat: 'source.wechat',
  meituan: 'source.meituan',
  douyin: 'source.douyin',
  jd: 'source.jd',
  taobao: 'source.taobao',
  pdd: 'source.pdd',
  cmb: 'source.cmb',
  bank: 'source.bank',
  manual: 'source.manual',
  screenshot: 'source.screenshot',
  generic: 'source.generic',
}

export function sourceName(id: SourceId): string {
  const key = SOURCE_KEYS[id]
  return key ? t(key) : id
}

/**
 * 删除理由的一句话文案，必须短。
 *
 * 中文上限 8 个字：审核页橙色区那一列只有 130px，再长就被截成
 * 「已退款，与原…」，用户看不到结论。`tests/ui-format.test.ts` 有断言盯着长度。
 */
const DROP_KEYS: Record<DropReason, MsgKey> = {
  refunded: 'drop.refunded',
  closed: 'drop.closed',
  transfer: 'drop.transfer',
  card_repay: 'drop.card_repay',
  wealth: 'drop.wealth',
  coupon: 'drop.coupon',
  duplicate: 'drop.duplicate',
  invalid: 'drop.invalid',
  reversal: 'drop.reversal',
  self_transfer: 'drop.self_transfer',
}

export function dropReasonText(reason: DropReason | undefined): string {
  if (!reason) return ''
  const key = DROP_KEYS[reason]
  return key ? t(key) : reason
}

const FLOW_KEYS: Record<FlowType, MsgKey> = {
  expense: 'flow.expense',
  income: 'flow.income',
  refund: 'flow.refund',
  transfer: 'flow.transfer',
}

export function flowName(flowType: FlowType): string {
  const key = FLOW_KEYS[flowType]
  return key ? t(key) : flowType
}
