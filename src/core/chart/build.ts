/**
 * 摘要 → 图表数据。
 *
 * 这里是「AI 只点图、不画图」的落点：模型给一个 kind，数字全部从
 * `InsightSummary` 里取。模型手里没有账本，也就没有机会把 1234.56 写成 1234.65。
 *
 * 纯函数，无 IO。金额仍以「分」进来，输出时才换算成「元」供绘图——
 * 换算只发生在展示边界，账本里自始至终是整数分。
 */

import { t, type MsgKey } from '../../i18n/strings'
import type { InsightSummary } from '../insight'
import type { ChartForm, ChartKind, ChartPayload, ChartSpec } from './types'

export interface BuildChartOptions {
  /** 分类 id → 中文名。缺了就用 id，不吞数据 */
  categoryNames?: Record<string, string>
}

/** 各图种的默认条数 */
const DEFAULT_LIMIT: Record<ChartKind, number> = {
  categories: 5,
  merchants: 5,
  months: 12,
  flow: 3,
}

/** 图种 → 形状。模型不能改这个映射 */
const FORM: Record<ChartKind, ChartForm> = {
  categories: 'bar-horizontal',
  merchants: 'bar-horizontal',
  months: 'line',
  flow: 'donut',
}

const TITLE_KEYS: Record<ChartKind, MsgKey> = {
  categories: 'chart.title.categories',
  merchants: 'chart.title.merchants',
  months: 'chart.title.months',
  flow: 'chart.title.flow',
}

/** 图上的单位，跟随界面语言 */
function unitText(): string {
  return t('chart.unit')
}

/** 分 → 元。只用于绘图坐标，不参与任何计算 */
function toYuan(cents: number): number {
  return Math.round(cents) / 100
}

function limitOf(spec: ChartSpec): number {
  return spec.limit ?? DEFAULT_LIMIT[spec.kind]
}

function buildCategories(
  spec: ChartSpec,
  summary: InsightSummary,
  names: Record<string, string> | undefined,
): ChartPayload | null {
  const items = summary.categories
    .filter((item) => item.amountCents > 0)
    .sort((a, b) => b.amountCents - a.amountCents)
    .slice(0, limitOf(spec))

  if (items.length === 0) return null

  return {
    kind: 'categories',
    form: FORM.categories,
    title: spec.title ?? t(TITLE_KEYS.categories),
    labels: items.map((item) => names?.[item.categoryId] ?? item.categoryId),
    series: [items.map((item) => toYuan(item.amountCents))],
    unit: unitText(),
  }
}

/**
 * 月份标签。
 *
 * 同一年里只写「3月」——横轴上「2026-03」太长了，五个点就挤爆；
 * 跨年才补上年份，否则两个「3月」并排，用户根本分不清哪年是哪年。
 */
function monthLabels(months: { month: string }[]): string[] {
  const years = new Set(months.map((item) => item.month.slice(0, 4)))
  const crossYear = years.size > 1

  return months.map((item) => {
    const monthPart = item.month.slice(5, 7)
    return crossYear
      ? t('chart.crossMonth', { year: item.month.slice(2, 4), month: monthPart })
      : t('chart.month', { n: Number(monthPart) })
  })
}

function buildMonths(spec: ChartSpec, summary: InsightSummary): ChartPayload | null {
  const items = summary.months.slice(-limitOf(spec))
  if (items.length === 0) return null

  return {
    kind: 'months',
    form: FORM.months,
    title: spec.title ?? t(TITLE_KEYS.months),
    labels: monthLabels(items),
    series: [items.map((item) => toYuan(item.netCents))],
    unit: unitText(),
  }
}

function buildMerchants(spec: ChartSpec, summary: InsightSummary): ChartPayload | null {
  const items = summary.merchants
    .filter((item) => item.netCents > 0)
    .sort((a, b) => b.netCents - a.netCents)
    .slice(0, limitOf(spec))

  if (items.length === 0) return null

  return {
    kind: 'merchants',
    form: FORM.merchants,
    title: spec.title ?? t(TITLE_KEYS.merchants),
    labels: items.map((item) => (item.merchant.trim() === '' ? t('exp.report.noParty') : item.merchant)),
    series: [items.map((item) => toYuan(item.netCents))],
    unit: unitText(),
  }
}

function buildFlow(spec: ChartSpec, summary: InsightSummary): ChartPayload | null {
  const parts = [
    { label: t('flow.expense'), cents: summary.expenseCents },
    { label: t('flow.income'), cents: summary.incomeCents },
    { label: t('flow.refund'), cents: summary.refundCents },
  ].filter((part) => part.cents > 0)

  if (parts.length === 0) return null

  return {
    kind: 'flow',
    form: FORM.flow,
    title: spec.title ?? t(TITLE_KEYS.flow),
    labels: parts.map((part) => part.label),
    series: [parts.map((part) => toYuan(part.cents))],
    unit: unitText(),
  }
}

/**
 * spec + 摘要 → 可渲染的数据。
 *
 * 返回 null 表示「这张图画不出来」（没有数据）。上层不要把 null 当错误：
 * 用户问「这个月花哪了」而本月确实没花钱，正确答案就是不出图。
 */
export function buildChartPayload(
  spec: ChartSpec,
  summary: InsightSummary,
  options: BuildChartOptions = {},
): ChartPayload | null {
  switch (spec.kind) {
    case 'categories':
      return buildCategories(spec, summary, options.categoryNames)
    case 'months':
      return buildMonths(spec, summary)
    case 'merchants':
      return buildMerchants(spec, summary)
    case 'flow':
      return buildFlow(spec, summary)
    default:
      return null
  }
}
