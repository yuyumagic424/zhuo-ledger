/**
 * 银行流水解析器（储蓄卡 / 信用卡对账单）。
 *
 * 银行导出与支付宝/微信最大的差别是**收入与支出分两列**：一笔 100 元的
 * 支出在「支出」列，收入列是空的（或 0.00）。而 `to-txn` 只认一个
 * 「金额(元)」+ 一列「收/支」，所以这里必须先做一次形态折叠。
 *
 * 认得的形态：
 * - 收入 / 支出 分列（工行、建行、中行、招行储蓄卡等）
 * - 金额 + 借贷标志（部分信用卡账单）
 * - 日期与时刻分列（工行、建行）或合并成一列（招行）
 *
 * 认不出的行照常记 `failedRows`，不整批抛错。
 */

import { normalizeFlowWord } from './generic'
import { BANK_ALIASES, BANK_BALANCE_ALIASES, canonHeader, cellAt, findHeader } from './columns'
import { excelSerialToText, readRowSet } from './rows'

import { parseAmountToCents } from '../normalize/money'
import { t } from '../../i18n/strings'

import type { ParseInput, ParseResult, Parser, RawRecord, SourceId } from '../model/types'

const SOURCE: SourceId = 'bank'

/** 同时出现「余额」列时更确定这是银行流水 */
const CONFIDENCE_WITH_BALANCE = 0.8
const CONFIDENCE_BANK = 0.75

/** 银行流水必定有的列：日期 + 收入/支出（或金额+借贷标志） */
const REQUIRED_ANY: readonly (readonly string[])[] = [
  ['收入', '支出'],
  ['金额(元)', '借贷标志'],
]

function isBlankRow(row: string[]): boolean {
  for (const cell of row) {
    if (cell.trim() !== '') return false
  }
  return true
}

interface BankHeader {
  headerIndex: number
  /** 统一字段名 → 列下标 */
  columns: Map<string, number>
  /** 借贷标志 / 余额等辅助列的原文匹配结果 */
  hasBalance: boolean
}

function findBankHeader(
  rows: string[][],
  overrides?: Record<string, string>,
): BankHeader | null {
  const limit = Math.min(rows.length, 40)
  for (let index = 0; index < limit; index += 1) {
    const header = rows[index]
    if (header === undefined || header.every((cell) => cell.trim() === '')) continue

    const match = findHeader([header], BANK_ALIASES, ['交易日期'], 40, overrides)
    if (match === null) continue

    const columns = match.columns
    const shapes = REQUIRED_ANY.map((keys) => keys.every((key) => columns.has(key)))
    if (!shapes.some(Boolean)) continue

    const canon = header.map(canonHeader)
    const hasBalance = canon.some((cell) =>
      BANK_BALANCE_ALIASES.some((alias) => cell.includes(canonHeader(alias))),
    )
    return { headerIndex: index, columns, hasBalance }
  }
  return null
}

function confidenceOf(rows: string[][], overrides?: Record<string, string>): number {
  const header = findBankHeader(rows, overrides)
  if (header === null) return 0
  return header.hasBalance ? CONFIDENCE_WITH_BALANCE : CONFIDENCE_BANK
}

/**
 * Excel 的「纯时间」序列号（0 ≤ n < 1）→ `HH:mm:ss`。
 *
 * 日期列的序列号交给 `excelSerialToText`；这里只处理时刻列，
 * 否则日期会变成 1900 年，或者整行被误判成坏行。
 */
function excelTimeToText(value: string): string | null {
  const trimmed = value.trim()
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null
  const serial = Number(trimmed)
  if (!Number.isFinite(serial) || serial < 0 || serial >= 1) return null

  const totalSeconds = Math.round(serial * 86_400)
  const pad = (part: number): string => String(part).padStart(2, '0')
  return `${pad(Math.floor(totalSeconds / 3600))}:${pad(
    Math.floor((totalSeconds % 3600) / 60),
  )}:${pad(totalSeconds % 60)}`
}

/** 日期 + 时刻拼成 `YYYY-MM-DD HH:mm:ss`；时刻自带日期时直接用 */
function composeTime(dateText: string, timeText: string): string {
  const time = timeText.trim()
  const date = dateText.trim()

  if (time !== '' && /[-/]/.test(time)) return time
  if (date === '') return time
  return time === '' ? date : `${date} ${time}`
}

/** 收入/支出列取值：空、`0`、`0.00` 都算没有 */
function amountOrNull(text: string): number | null {
  if (text.trim() === '') return null
  const cents = parseAmountToCents(text)
  if (cents === null || cents === 0) return null
  return cents
}

/** 分 → 「12.34」，只用于写回 RawRecord */
function centsToYuanText(cents: number): string {
  const fen = Math.abs(cents % 100)
  return `${Math.trunc(cents / 100)}.${String(fen).padStart(2, '0')}`
}

export class BankParser implements Parser {
  readonly id: SourceId = SOURCE

  sniff(input: ParseInput): number {
    try {
      // 手选列映射参与嗅探：银行列名怪时用户指定后仍能被认出来
      return confidenceOf(readRowSet(input).rows, input.columnOverrides)
    } catch {
      return 0
    }
  }

  async parse(input: ParseInput, batchId: string): Promise<ParseResult> {
    const { kind, rows, warnings: rowWarnings, date1904 } = readRowSet(input)
    const warnings = [...rowWarnings]
    const confidence = confidenceOf(rows)

    const records: RawRecord[] = []
    const failedRows: number[] = []

    const header = findBankHeader(rows, input.columnOverrides)
    if (header === null) {
      warnings.push(t('warn.bank.noHeader'))
      return { source: SOURCE, confidence, records, warnings, failedRows }
    }

    if (header.headerIndex > 0) {
      warnings.push(t('warn.bank.headerSkip', { line: header.headerIndex + 1 }))
    }

    const { columns } = header
    let skippedNoAmount = 0

    for (let index = header.headerIndex + 1; index < rows.length; index += 1) {
      const cells = rows[index] ?? []
      const rowNo = index + 1

      if (isBlankRow(cells)) {
        failedRows.push(rowNo)
        continue
      }

      const rawDate = cellAt(cells, columns.get('交易日期'))
      const rawTime = cellAt(cells, columns.get('时刻'))
      const rawIncome = cellAt(cells, columns.get('收入'))
      const rawExpense = cellAt(cells, columns.get('支出'))
      const rawAmount = cellAt(cells, columns.get('金额(元)'))
      const rawFlag = cellAt(cells, columns.get('借贷标志'))

      // 日期缺失：期初/期末、账户信息行
      if (rawDate.trim() === '' && rawTime.trim() === '') {
        failedRows.push(rowNo)
        continue
      }

      let dateText = rawDate
      let timeText = rawTime
      if (kind === 'xlsx') {
        const convertedDate = excelSerialToText(rawDate, date1904 === true)
        if (convertedDate !== null) {
          dateText = convertedDate.slice(0, 10)
          if (timeText.trim() === '') timeText = convertedDate.slice(11)
        } else if (/^\d+(?:\.\d+)?$/.test(rawDate.trim())) {
          failedRows.push(rowNo)
          if (warnings.length < 8) {
            warnings.push(t('warn.row.dateOutOfRange', { line: rowNo, value: rawDate }))
          }
          continue
        }
        const convertedTime = excelTimeToText(timeText)
        if (convertedTime !== null) timeText = convertedTime
      }

      // 形态一：收入/支出分列
      // 银行流水里的负数表示冲销（收入被退回 / 支出被冲回）。金额列传给
      // to-txn 必须是正数（负分会被判坏行整笔丢弃），所以这里取绝对值并把
      // 方向翻过来，而不是让负号漏到下游。
      const incomeSigned = amountOrNull(rawIncome)
      const expenseSigned = amountOrNull(rawExpense)
      let amountCents = incomeSigned === null ? null : Math.abs(incomeSigned)
      let flow = ''
      if (incomeSigned !== null) {
        flow = incomeSigned < 0 ? '支出' : '收入'
      } else if (expenseSigned !== null) {
        amountCents = Math.abs(expenseSigned)
        flow = expenseSigned < 0 ? '收入' : '支出'
      }

      // 形态二：金额 + 借贷标志
      // 负号优先于标志：金额带负号时，标志（如「贷」）可能是原交易的标志，
      // 不代表冲销后的方向。让标志覆盖负号会把退款冲销记成收入。
      if (amountCents === null) {
        const signedAmount = rawAmount.trim()
        if (signedAmount !== '') {
          const negative = signedAmount.startsWith('-') || signedAmount.startsWith('－')
          const text = negative ? signedAmount.slice(1) : signedAmount
          const cents = parseAmountToCents(text)
          if (cents !== null && cents !== 0) {
            amountCents = Math.abs(cents)
            const flagged = normalizeFlowWord(rawFlag)
            flow = negative ? '支出' : flagged !== '' ? flagged : ''
          }
        }
      }

      if (amountCents === null) {
        // 余额调整、账户汇总行：不是交易
        skippedNoAmount += 1
        failedRows.push(rowNo)
        continue
      }

      const fields: Record<string, string> = {
        交易时间: composeTime(dateText, timeText),
        '金额(元)': centsToYuanText(amountCents),
      }
      if (flow !== '') fields['收/支'] = flow

      const counterparty = cellAt(cells, columns.get('交易对方'))
      const summary = cellAt(cells, columns.get('商品'))
      if (counterparty !== '') fields['交易对方'] = counterparty
      else if (summary !== '') fields['交易对方'] = summary

      if (summary !== '') fields['商品'] = summary

      const externalId = cellAt(cells, columns.get('交易号'))
      if (externalId !== '') fields['交易号'] = externalId

      const note = cellAt(cells, columns.get('备注'))
      if (note !== '') fields['备注'] = note

      const status = cellAt(cells, columns.get('交易状态'))
      if (status !== '') fields['交易状态'] = status

      records.push({ batchId, rowNo, fields, rawText: cells.join(',').slice(0, 500) })
    }

    if (skippedNoAmount > 0) {
      warnings.push(t('warn.bank.noAmount', { n: skippedNoAmount }))
    }

    return { source: SOURCE, confidence, records, warnings, failedRows }
  }
}
