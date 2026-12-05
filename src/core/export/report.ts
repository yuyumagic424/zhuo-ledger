/**
 * 月度报告（纯函数）。
 *
 * 导出 CSV/JSON 是给机器看的；用户在 Obsidian 里真正会翻的是这篇笔记：
 * 这个月花了多少、花在哪、哪几笔值得注意。
 *
 * 所有数字来自 `summarizeEntries`——和「分析」页同一套确定性统计，
 * 不重新发明一遍加总逻辑。文字跟随界面语言。
 */

import { t } from '../../i18n/strings'
import { summarizeEntries } from '../insight'
import { rangeOf, type PeriodAnchor, type PeriodDim } from '../ledger/period'

import { escapeMarkdownCell, formatNetCents } from './format'
import type { Entry } from '../model/types'

export interface MonthlyReportOptions {
  categoryNameMap?: Record<string, string>
  /** 明细最多列多少行，默认 100；0 表示不列明细 */
  detailLimit?: number
  /** 生成时间，测试可注入 */
  generatedAt?: string
}

function endOfMonth(month: string): string {
  const [yearText, monthText] = month.split('-')
  const year = Number(yearText)
  const monthNumber = Number(monthText)
  if (!Number.isFinite(year) || !Number.isFinite(monthNumber)) return `${month}-31`
  const day = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  return `${month}-${String(day).padStart(2, '0')}`
}

function amountText(cents: number): string {
  return t('common.amountYuan', { amount: formatNetCents(cents) })
}

/** Day view writes its containing month; a year alone does not select a month. */
export function monthlyReportSelection(
  dim: PeriodDim,
  anchor: PeriodAnchor,
): { month: string; from: string; to: string } | null {
  if (dim === 'year') return null
  const range = rangeOf('month', anchor)
  return { month: range.from.slice(0, 7), ...range }
}

export function toMonthlyReport(
  entries: Entry[],
  month: string,
  opts: MonthlyReportOptions = {},
): string {
  const from = `${month}-01`
  const to = endOfMonth(month)
  const categoryNames = opts.categoryNameMap
  const summary = summarizeEntries(entries, {
    from,
    to,
    categoryNames,
    ...(opts.generatedAt === undefined ? {} : { now: opts.generatedAt }),
  })

  const categoryName = (id: string | undefined): string => {
    if (id === undefined || id === '') return t('exp.uncategorized')
    return categoryNames?.[id] ?? id
  }
  const party = (merchant: string): string => merchant || t('exp.report.noParty')

  const lines: string[] = []
  lines.push('---')
  lines.push('type: bz-bill-monthly')
  lines.push(`month: ${month}`)
  lines.push('---', '')
  lines.push(`# ${t('exp.report.title', { month })}`, '')
  lines.push(
    t('exp.report.intro', { count: summary.entryCount, days: summary.activeDays }),
    '',
  )

  lines.push(`## ${t('exp.col.flow')}`, '')
  lines.push(`| ${t('exp.report.item')} | ${t('exp.col.amount')} |`)
  lines.push('| --- | --- |')
  lines.push(`| ${t('flow.expense')} | ${amountText(summary.expenseCents)} |`)
  lines.push(`| ${t('exp.report.refundDeduct')} | ${amountText(summary.refundCents)} |`)
  lines.push(`| ${t('exp.col.netTotal')} | ${amountText(summary.netExpenseCents)} |`)
  lines.push(`| ${t('flow.income')} | ${amountText(summary.incomeCents)} |`)
  lines.push(`| ${t('exp.report.avgDaily')} | ${amountText(summary.avgDailyCents)} |`)
  lines.push('')

  lines.push(`## ${t('exp.report.where')}`, '')
  const categories = summary.categories.filter((item) => item.amountCents > 0).slice(0, 10)
  if (categories.length === 0) {
    lines.push(t('exp.report.noExpense'), '')
  } else {
    lines.push(`| ${t('exp.col.category')} | ${t('exp.col.amount')} | ${t('exp.report.share')} |`)
    lines.push('| --- | --- | --- |')
    for (const item of categories) {
      const name = categoryNames?.[item.categoryId] ?? item.categoryId
      lines.push(
        `| ${escapeMarkdownCell(name)} | ${amountText(item.amountCents)} | ${Math.round(
          item.share * 100,
        )}% |`,
      )
    }
    lines.push('')
  }

  lines.push(`## ${t('exp.report.who')}`, '')
  const merchants = summary.merchants.filter((item) => item.netCents > 0).slice(0, 10)
  if (merchants.length === 0) {
    lines.push(t('exp.report.noMerchant'), '')
  } else {
    lines.push(
      `| ${t('exp.col.merchant')} | ${t('exp.col.count')} | ${t('exp.col.net')} |`,
    )
    lines.push('| --- | --- | --- |')
    for (const item of merchants) {
      lines.push(
        `| ${escapeMarkdownCell(party(item.merchant))} | ${item.count} | ${amountText(
          item.netCents,
        )} |`,
      )
    }
    lines.push('')
  }

  lines.push(`## ${t('exp.report.notice')}`, '')
  if (summary.anomalies.length === 0) {
    lines.push(t('exp.report.noAnomaly'), '')
  } else {
    for (const anomaly of summary.anomalies) lines.push(`- ${anomaly.text}`)
    lines.push('')
  }

  const detailLimit = opts.detailLimit ?? 100
  if (detailLimit > 0) {
    const inMonth = entries
      .filter((entry) => entry.date >= from && entry.date <= to)
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
    lines.push(`## ${t('exp.report.detail')}`, '')
    lines.push(
      `| ${t('exp.col.date')} | ${t('exp.col.merchant')} | ${t('exp.col.category')} | ${t('exp.col.amount')} |`,
    )
    lines.push('| --- | --- | --- | --- |')
    for (const entry of inMonth.slice(0, detailLimit)) {
      const name = categoryName(entry.subCategoryId ?? entry.categoryId)
      const sign = entry.flowType === 'income' || entry.flowType === 'refund' ? '+' : '-'
      lines.push(
        `| ${entry.date} | ${escapeMarkdownCell(party(entry.merchant))} | ${escapeMarkdownCell(
          name,
        )} | ${sign}${amountText(entry.amountCents)} |`,
      )
    }
    if (inMonth.length > detailLimit) {
      lines.push('', `> ${t('exp.report.detailLimit', { n: detailLimit, total: inMonth.length })}`)
    }
    lines.push('')
  }

  return lines.join('\n')
}
