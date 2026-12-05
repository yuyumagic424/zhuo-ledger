/**
 * 导出层的内部格式化工具。
 *
 * 纯函数，无 IO。所有面向用户的金额都在这里从「分」转成「元」的两位小数字符串，
 * 全程整数运算，不经过浮点数乘法。
 */

import { t, type MsgKey } from '../../i18n/strings'
import type { Entry, FlowType, SourceId } from '../model/types'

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

const FLOW_KEYS: Record<FlowType, MsgKey> = {
  expense: 'flow.expense',
  income: 'flow.income',
  refund: 'flow.refund',
  transfer: 'flow.transfer',
}

/** 分 → "128.00"（绝对值，两位小数） */
export function formatCents(cents: number): string {
  if (!Number.isFinite(cents)) return '0.00'
  const abs = Math.abs(Math.trunc(cents))
  const yuan = Math.floor(abs / 100)
  const fen = abs % 100
  return `${yuan}.${fen.toString().padStart(2, '0')}`
}

/** 净支出：负数表示退款大于支出，保留负号 */
export function formatNetCents(cents: number): string {
  return cents < 0 ? `-${formatCents(cents)}` : formatCents(cents)
}

/**
 * Markdown 里的金额：支出带 `-`，收入/退款带 `+`，转账不带符号。
 * 金额为 0 时不加符号（避免 `-0.00`）。
 */
export function entryAmount(entry: Entry): string {
  const amount = formatCents(entry.amountCents)
  if (entry.amountCents === 0) return amount

  switch (entry.flowType) {
    case 'expense':
      return `-${amount}`
    case 'income':
    case 'refund':
      return `+${amount}`
    case 'transfer':
      return amount
    default:
      return amount
  }
}

/** 记账日期；缺失时退回 occurredAt 的日期部分 */
export function entryDate(entry: Entry): string {
  const date = typeof entry.date === 'string' ? entry.date.trim() : ''
  if (date !== '') return date
  const occurredAt = typeof entry.occurredAt === 'string' ? entry.occurredAt.trim() : ''
  return occurredAt.slice(0, 10)
}

/** 月份键 YYYY-MM；日期不可解析时归到「未知」 */
export function entryMonth(entry: Entry): string {
  const match = /^(\d{4})-(\d{2})/.exec(entryDate(entry))
  if (match && match[1] !== undefined && match[2] !== undefined) {
    return `${match[1]}-${match[2]}`
  }
  return '未知'
}

export function sourceLabel(source: SourceId): string {
  const key = SOURCE_KEYS[source]
  return key === undefined ? source : t(key)
}

export function categoryLabel(
  categoryId: string | undefined,
  nameMap: Record<string, string> | undefined,
): string {
  const id = categoryId?.trim()
  if (id === undefined || id === '') return t('exp.uncategorized')
  return nameMap?.[id] ?? id
}

export function accountLabel(
  accountId: string | undefined,
  nameMap: Record<string, string> | undefined,
): string {
  const id = accountId?.trim()
  if (id === undefined || id === '') return t('exp.unknownAccount')
  return nameMap?.[id] ?? id
}

export function flowLabel(flowType: FlowType): string {
  const key = FLOW_KEYS[flowType]
  return key === undefined ? flowType : t(key)
}

/** Markdown 表格单元格：竖线必须转义，换行改成 <br>，否则表格会被拆坏 */
export function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r\n|\r|\n/g, '<br>')
}

/** 纯数字文本：`-128.00`、`+100.00`、`1,234.56`——表格软件会当数字，不是公式 */
const NUMERIC_LIKE = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/

/**
 * CSV 单元格：含逗号、双引号、换行时用双引号包裹，内部双引号翻倍。
 *
 * 以 `= @` 开头的文本前面加一个单引号：Excel / Numbers / WPS 会把它们
 * 当公式求值（`=cmd|' /C calc'!A0` 这类），商户名完全可能以这些字符开头。
 * `+` / `-` 开头只拦「非数字」的：金额列就是 `-128.00` / `+100.00`，
 * 加引号会让整列变成文本、无法求和。
 */
export function csvCell(value: string): string {
  const looksLikeFormula =
    /^[=@\t\r]/.test(value) || (/^[+-]/.test(value) && !NUMERIC_LIKE.test(value))
  const guarded = looksLikeFormula ? `'${value}` : value
  if (!/[",\r\n]/.test(guarded)) return guarded
  return `"${guarded.replace(/"/g, '""')}"`
}

export interface PeriodTotals {
  /** 笔数（包含展示出来但不参与收支统计的汇总单） */
  count: number
  expense: number
  income: number
  refund: number
  /** 净支出 = 支出 - 退款；income / transfer 不参与 */
  net: number
}

/**
 * 统计一个周期内的收支。
 *
 * `isStatement` 是信用卡/花呗汇总单，按契约不参与消费统计，否则会和明细重复计算。
 */
export function totalsOf(entries: Entry[]): PeriodTotals {
  let expense = 0
  let income = 0
  let refund = 0

  for (const entry of entries) {
    if (entry.isStatement === true) continue
    switch (entry.flowType) {
      case 'expense':
        expense += entry.amountCents
        break
      case 'income':
        income += entry.amountCents
        break
      case 'refund':
        refund += entry.amountCents
        break
      case 'transfer':
        break
      default:
        break
    }
  }

  return {
    count: entries.length,
    expense,
    income,
    refund,
    net: expense - refund,
  }
}
