/**
 * Markdown 导出。
 *
 * 纯函数，无 IO：只返回「相对路径 → 文件内容」的 Map，由宿主决定写到哪里。
 * 输出是标准 Markdown 表格（固定表头），可被 Dataview 直接查询。
 *
 * 表头与标题跟随界面语言；**路径不跟**：`账单/` 是数据目录约定，
 * 换了语言老用户就找不到自己的导出文件了。
 */

import { t } from '../../i18n/strings'
import type { Entry } from '../model/types'
import {
  accountLabel,
  categoryLabel,
  entryAmount,
  entryDate,
  entryMonth,
  escapeMarkdownCell,
  formatCents,
  formatNetCents,
  sourceLabel,
  totalsOf,
} from './format'

export interface MarkdownExportOptions {
  /** true 按月分文件（账单/YYYY-MM.md），false 单文件（账单.md） */
  monthFiles?: boolean
  /** 是否额外生成 账单/总览.md */
  includeSummary?: boolean
  /** categoryId → 显示名 */
  categoryNameMap?: Record<string, string>
  /** accountId → 显示名 */
  accountNameMap?: Record<string, string>
}

const SUMMARY_PATH = '账单/总览.md'
const UNKNOWN_MONTH = '未知'

/** 单文件模式下的路径 */
const SINGLE_PATH = '账单.md'

function tableHeader(): string[] {
  return [
    t('exp.col.date'),
    t('exp.col.amount'),
    t('exp.col.category'),
    t('exp.col.merchant'),
    t('exp.col.account'),
    t('exp.col.source'),
    t('exp.col.note'),
  ]
}

function summaryHeader(): string[] {
  return [
    t('exp.col.month'),
    t('exp.col.count'),
    t('exp.col.expenseTotal'),
    t('exp.col.incomeTotal'),
    t('exp.col.refundTotal'),
    t('exp.col.netTotal'),
  ]
}

export function toMarkdown(entries: Entry[], opts: MarkdownExportOptions): Map<string, string> {
  const {
    monthFiles = true,
    includeSummary = false,
    categoryNameMap,
    accountNameMap,
  } = opts

  const files = new Map<string, string>()
  const sorted = sortEntries(entries)

  if (monthFiles) {
    for (const [month, group] of groupedByMonth(sorted)) {
      const heading =
        month === UNKNOWN_MONTH
          ? `# ${t('exp.md.titleUnknown')}`
          : `# ${t('exp.md.titleMonth', { month })}`
      files.set(
        `账单/${month}.md`,
        renderFile(heading, group, categoryNameMap, accountNameMap),
      )
    }
  } else {
    files.set(
      SINGLE_PATH,
      renderFile(`# ${t('exp.md.title')}`, sorted, categoryNameMap, accountNameMap),
    )
  }

  if (includeSummary) {
    files.set(SUMMARY_PATH, renderSummary(sorted))
  }

  return files
}

// ============================================================
// 渲染
// ============================================================

function renderFile(
  heading: string,
  entries: Entry[],
  categoryNameMap: Record<string, string> | undefined,
  accountNameMap: Record<string, string> | undefined,
): string {
  const lines: string[] = [heading, '']
  const header = tableHeader()
  lines.push(formatRow(header))
  lines.push(formatRow(header.map(() => '---')))

  for (const entry of entries) {
    const category = categoryLabel(entry.categoryId, categoryNameMap)
    const source = sourceLabel(entry.sourceRef.source)

    lines.push(
      formatRow([
        entryDate(entry),
        entryAmount(entry),
        entry.flowType === 'refund' ? t('exp.md.refundTag', { category }) : category,
        entry.merchant,
        accountLabel(entry.fromAccountId, accountNameMap),
        entry.flowType === 'transfer' ? t('exp.md.transferTag', { source }) : source,
        entry.note ?? '',
      ]),
    )
  }

  const totals = totalsOf(entries)
  lines.push('', `## ${t('exp.md.subtotal')}`, '')
  lines.push(t('exp.md.lineExpense', { amount: formatCents(totals.expense) }))
  lines.push(t('exp.md.lineIncome', { amount: formatCents(totals.income) }))
  lines.push(t('exp.md.lineRefund', { amount: formatCents(totals.refund) }))
  lines.push(t('exp.md.lineNet', { amount: formatNetCents(totals.net) }))
  lines.push('')

  return lines.join('\n')
}

function renderSummary(entries: Entry[]): string {
  const lines: string[] = [`# ${t('exp.md.overview')}`, '']
  const header = summaryHeader()
  lines.push(formatRow(header))
  lines.push(formatRow(header.map(() => '---')))

  let totalCount = 0
  let totalExpense = 0
  let totalIncome = 0
  let totalRefund = 0
  let totalNet = 0

  for (const [month, group] of groupedByMonth(entries)) {
    const totals = totalsOf(group)
    totalCount += totals.count
    totalExpense += totals.expense
    totalIncome += totals.income
    totalRefund += totals.refund
    totalNet += totals.net

    lines.push(
      formatRow([
        month,
        String(totals.count),
        formatCents(totals.expense),
        formatCents(totals.income),
        formatCents(totals.refund),
        formatNetCents(totals.net),
      ]),
    )
  }

  lines.push(
    formatRow([
      t('exp.md.total'),
      String(totalCount),
      formatCents(totalExpense),
      formatCents(totalIncome),
      formatCents(totalRefund),
      formatNetCents(totalNet),
    ]),
  )
  lines.push('')

  return lines.join('\n')
}

// ============================================================
// 内部工具
// ============================================================

function formatRow(cells: string[]): string {
  return `| ${cells.map(escapeMarkdownCell).join(' | ')} |`
}

function sortEntries(entries: Entry[]): Entry[] {
  return [...entries].sort((a, b) => {
    const byDate = compareText(entryDate(a), entryDate(b))
    if (byDate !== 0) return byDate
    const byTime = compareText(a.occurredAt, b.occurredAt)
    if (byTime !== 0) return byTime
    return compareText(a.id, b.id)
  })
}

function groupedByMonth(entries: Entry[]): Array<[string, Entry[]]> {
  const groups = new Map<string, Entry[]>()
  for (const entry of entries) {
    const month = entryMonth(entry)
    const bucket = groups.get(month)
    if (bucket === undefined) {
      groups.set(month, [entry])
    } else {
      bucket.push(entry)
    }
  }
  return [...groups.entries()].sort((a, b) => compareText(a[0], b[0]))
}

function compareText(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}
