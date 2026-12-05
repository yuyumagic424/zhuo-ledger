/**
 * 微信支付账单解析器
 *
 * 输入有三种形态：
 * - xlsx（新版导出）：单 sheet，前面十几行说明，再一行 `----微信支付账单明细列表----`，
 *   然后才是表头
 * - zip（旧版导出）：内含一个 utf-8 csv
 * - 裸 csv：同上，只是没打包
 *
 * 流程：判类型 → 拿二维行 → 从上往下找表头 → 表头之后逐行产 RawRecord。
 * 只负责「文件字节 → RawRecord[]」：金额不转分、`收/支` 不判 flowType、
 * 账户不识别，这些都归 normalize。
 *
 * 行号约定：rowNo 是**物理行号（1 起）**，说明行和表头行都算在内，方便用户
 * 拿行号回原始文件对照。
 *
 * xlsx 的 `交易时间` 是 Excel 日期序列号（如 46338.98496527778），而
 * readXlsxRows 按要求不处理样式，所以这里补一步：xlsx 的 交易时间 若是纯数字，
 * 按序列号还原成 `YYYY-MM-DD HH:mm:ss`，否则下游 normalize 解析不了。
 */

import { unzipSync } from 'fflate'
import Papa from 'papaparse'

import { parseAmountToCents } from '../normalize/money'

import type { ParseInput, ParseResult, Parser, RawRecord, SourceId } from '../model/types'
import { readXlsxRows } from './xlsx'
import { normalizeNewlines } from './rows'
import { t, locale } from '../../i18n/strings'

const SOURCE: SourceId = 'wechat'

const WECHAT_MARKER = '微信支付账单'
/** 新版导出叫「交易时间」，改名后的导出叫「交易日期」 */
const HEADER_TIME = '交易时间'
const HEADER_DATE = '交易日期'
const HEADER_COUNTERPARTY = '交易对方'
const HEADER_BILL_NO = '交易单号'
const HEADER_STATUS = '当前状态'

/** 金额列：`金额(元)`，容忍全角括号与空格差异 */
const AMOUNT_COLUMN_RE = /^金额(?:\(元\))?$/

/** 只由数字组成（可能是 Excel 日期序列号）；带 `¥`、日期的文本不匹配 */
const NUMERIC_CELL_RE = /^\d+(?:\.\d+)?$/

/**
 * Excel 日期序列号的合理区间（约 1954-10-03 – 2119-01-05）。
 *
 * 只判 `> 0` 时，`8` 会被还原成 1900-01-07，还带着 +08:05 的 LMT 偏移，
 * 变成一笔 1900 年的真账。落在这个区间外的数字按坏行处理。
 */
const MIN_EXCEL_SERIAL = 20_000
const MAX_EXCEL_SERIAL = 80_000

/** 1899-12-30 → 1970-01-01 的天数（Excel 序列号的零点） */
const EXCEL_EPOCH_OFFSET_DAYS = 25569

const MS_PER_DAY = 86_400_000

type InputKind = 'xlsx' | 'csv'

interface Extracted {
  kind: InputKind
  rows: string[][]
  warnings: string[]
  /** xlsx 用 1904 日期系统（Mac Excel）：序列号要 +1462 天 */
  date1904?: boolean
}

// ============================================================
// 字节 → 二维行
// ============================================================

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/** 坏字节用替换字符容错，不整批抛错 */
function decodeUtf8(bytes: Uint8Array): string {
  return stripBom(new TextDecoder('utf-8', { fatal: false }).decode(bytes))
}

/** zip 的本地文件头 / 空档案 / 分卷标记 */
function looksLikeZip(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
  )
}

function isBlankRow(row: string[]): boolean {
  for (const cell of row) {
    if (cell.trim() !== '') return false
  }
  return true
}

/**
 * csv 文本 → 二维行，下标 + 1 = 物理行号。
 * `skipEmptyLines: false` 是为了保留中间空行（不影响行号）；末尾因换行产生的
 * 空行再统一裁掉，否则会被当成坏行。
 */
function parseCsvText(text: string): string[][] {
  // 真实导出会把说明段写成 CRLF、数据段写成 LF；papaparse 只猜一次行尾，
  // 猜成 CRLF 后 LF 会被当字段内换行吞掉整份账单。先统一行尾再显式指定。
  const clean = normalizeNewlines(stripBom(text))
  if (clean.trim() === '') return []

  const parsed = Papa.parse<string[]>(clean, {
    header: false,
    skipEmptyLines: false,
    newline: '\n',
  })
  const rows: string[][] = []

  for (const row of parsed.data) {
    if (!Array.isArray(row)) continue
    rows.push(row.map((cell) => (typeof cell === 'string' ? cell : String(cell ?? ''))))
  }

  while (rows.length > 0) {
    const last = rows[rows.length - 1]
    if (last === undefined || !isBlankRow(last)) break
    rows.pop()
  }

  return rows
}

function pickCsvName(names: string[]): string | undefined {
  return names.find((name) => name.includes(WECHAT_MARKER) || name.includes('微信')) ?? names[0]
}

function extract(input: ParseInput): Extracted {
  const warnings: string[] = []

  if (!looksLikeZip(input.bytes)) {
    return { kind: 'csv', rows: parseCsvText(decodeUtf8(input.bytes)), warnings }
  }

  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(input.bytes)
  } catch {
    return { kind: 'csv', rows: [], warnings: ['zip 解压失败，文件可能已损坏'] }
  }

  // xlsx 也是 zip，靠 xl/workbook.xml 认
  if (files['xl/workbook.xml'] !== undefined) {
    try {
      const meta: { date1904?: boolean } = {}
      const rows = readXlsxRows(input.bytes, warnings, meta)
      return {
        kind: 'xlsx',
        rows,
        warnings,
        ...(meta.date1904 === true ? { date1904: true } : {}),
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // 保留 readXlsxRows 已经收集到的 warning，再补一条结构性失败
      return { kind: 'xlsx', rows: [], warnings: [...warnings, `xlsx 读取失败：${message}`] }
    }
  }

  const csvNames = Object.keys(files).filter(
    (name) => /\.csv$/i.test(name) && !/(^|\/)(__MACOSX|\._)/.test(name),
  )
  if (csvNames.length === 0) {
    return { kind: 'csv', rows: [], warnings: [t('warn.zip.noTableWechat')] }
  }

  const chosen = pickCsvName(csvNames)
  if (chosen === undefined) {
    return { kind: 'csv', rows: [], warnings: [t('warn.zip.noTableWechat')] }
  }
  if (csvNames.length > 1) {
    warnings.push(t('warn.zip.multiCsv', { n: csvNames.length, name: chosen }))
  }

  const data = files[chosen]
  if (data === undefined) {
    return { kind: 'csv', rows: [], warnings: [t('warn.zip.unreadable', { name: chosen })] }
  }

  return { kind: 'csv', rows: parseCsvText(decodeUtf8(data)), warnings }
}

// ============================================================
// 表头与嗅探
// ============================================================

/**
 * 第一行同时含时间列（「交易时间」或改名后的「交易日期」）和「交易对方」的
 * 就是表头，返回 0 基下标。
 */
function findHeaderRow(rows: string[][]): number {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row === undefined) continue

    let hasTime = false
    let hasCounterparty = false
    for (const cell of row) {
      if (cell.includes(HEADER_TIME) || cell.includes(HEADER_DATE)) hasTime = true
      if (cell.includes(HEADER_COUNTERPARTY)) hasCounterparty = true
    }
    if (hasTime && hasCounterparty) return i
  }
  return -1
}

function confidenceOfRows(rows: string[][]): number {
  // 说明行里的「微信支付账单明细」是最强信号（xlsx 与 csv 通用）
  for (const row of rows) {
    for (const cell of row) {
      if (cell.includes(WECHAT_MARKER)) return 0.95
    }
  }

  // 没有说明行时退回表头特征
  const headerIndex = findHeaderRow(rows)
  if (headerIndex < 0) return 0

  const header = rows[headerIndex] ?? []
  const hasBillNo = header.some((cell) => cell.includes(HEADER_BILL_NO))
  const hasStatus = header.some((cell) => cell.includes(HEADER_STATUS))
  return hasBillNo && hasStatus ? 0.9 : 0
}

/** 只用于匹配列语义：去空白，全角括号转半角；fields 的键仍用表头原文 */
function headerKey(name: string): string {
  return name
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
}

// ============================================================
// xlsx 日期序列号
// ============================================================

/**
 * Excel 序列号 → `YYYY-MM-DD HH:mm:ss`。
 *
 * 只认纯数字（`46338.98496527778`），且必须落在 [20000, 80000] 的合理区间：
 * 越界（含 `8`）返回 null，由调用方把该行记进 failedRows。
 */
function excelSerialToText(value: string, date1904 = false): string | null {
  const trimmed = value.trim()
  if (!NUMERIC_CELL_RE.test(trimmed)) return null

  const serial = Number(trimmed)
  if (!Number.isFinite(serial)) return null
  // Mac Excel 的 1904 系统比 1900 系统少 1462 天
  const adjusted = date1904 ? serial + 1462 : serial
  if (adjusted < MIN_EXCEL_SERIAL || adjusted > MAX_EXCEL_SERIAL) return null

  const date = new Date(Math.round((adjusted - EXCEL_EPOCH_OFFSET_DAYS) * MS_PER_DAY))
  if (Number.isNaN(date.getTime())) return null

  const pad = (part: number): string => String(part).padStart(2, '0')
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
  )
}

// ============================================================
// Parser
// ============================================================

export class WechatParser implements Parser {
  readonly id: SourceId = SOURCE

  sniff(input: ParseInput): number {
    const { rows } = extract(input)
    return confidenceOfRows(rows)
  }

  async parse(input: ParseInput, batchId: string): Promise<ParseResult> {
    const { kind, rows, warnings, date1904 } = extract(input)
    const confidence = confidenceOfRows(rows)
    const records: RawRecord[] = []
    const failedRows: number[] = []

    const headerIndex = findHeaderRow(rows)
    if (headerIndex < 0) {
      warnings.push(t('warn.wechat.noHeader'))
      return { source: SOURCE, confidence, records, warnings, failedRows }
    }

    const headers = (rows[headerIndex] ?? []).map((cell) => stripBom(cell).trim())
    if (headers.length === 0) {
      warnings.push(t('warn.wechat.emptyHeader'))
      return { source: SOURCE, confidence, records, warnings, failedRows }
    }

    const headerNo = headerIndex + 1
    warnings.push(
      headerIndex > 0
        ? t('warn.header.skip', { line: headerNo, n: headerIndex })
        : t('warn.header.at', { line: headerNo }),
    )

    const keys = headers.map(headerKey)
    const timeColumn = keys.findIndex(
      (key) => key.includes(HEADER_TIME) || key.includes(HEADER_DATE),
    )
    const amountColumn = keys.findIndex((key) => AMOUNT_COLUMN_RE.test(key))

    // 同名列只保留第一列：后一列覆盖前一列会让整表字段错位，且用户完全看不出来
    const keepColumn: boolean[] = headers.map(() => true)
    const seenHeaders = new Set<string>()
    let duplicateHeaders = 0
    for (let column = 0; column < headers.length; column += 1) {
      const name = headers[column] ?? `列${column + 1}`
      if (seenHeaders.has(name)) {
        keepColumn[column] = false
        duplicateHeaders += 1
        if (duplicateHeaders <= 5) {
          warnings.push(t('warn.header.dupColumn', { name, col: column + 1 }))
        }
        continue
      }
      seenHeaders.add(name)
    }

    let amountProblems = 0
    let serialProblems = 0

    for (let i = headerIndex + 1; i < rows.length; i += 1) {
      const cells = rows[i] ?? []
      const rowNo = i + 1

      // 全空行：说明文件里有空行，按坏行记（表头之前的空行不参与）
      if (isBlankRow(cells)) {
        failedRows.push(rowNo)
        continue
      }

      const fields: Record<string, string> = {}
      for (let column = 0; column < headers.length; column += 1) {
        if (keepColumn[column] !== true) continue
        fields[headers[column] ?? `列${column + 1}`] = cells[column] ?? ''
      }

      // 列数少于表头，且关键列（交易时间/金额）整个不存在：这行确实对不上。
      // 注意只判「列不存在」，金额值为空不算坏行（可能是 '/' 或待补）。
      const missingKeyColumn =
        cells.length < headers.length &&
        ((timeColumn >= 0 && timeColumn >= cells.length) ||
          (amountColumn >= 0 && amountColumn >= cells.length))

      if (missingKeyColumn) {
        failedRows.push(rowNo)
        continue
      }

      // 负数金额不猜方向：解析器也不收，直接记坏行（归一化层同样会拒绝）
      if (amountColumn >= 0) {
        const amountHeader = headers[amountColumn]
        const amountText = amountHeader === undefined ? '' : (fields[amountHeader] ?? '')
        const amountCents = parseAmountToCents(amountText)
        if (amountCents !== null && amountCents < 0) {
          failedRows.push(rowNo)
          amountProblems += 1
          if (amountProblems <= 5) {
            warnings.push(t('warn.row.negativeAmount', { line: rowNo, amount: amountText }))
          }
          continue
        }
      }

      // xlsx 里日期是序列号，还原后再交给 normalize。
      // 落不进合理区间的纯数字按坏行处理：`8` 不能变成 1900-01-07。
      if (kind === 'xlsx' && timeColumn >= 0) {
        const timeHeader = headers[timeColumn]
        const timeValue = timeHeader === undefined ? undefined : fields[timeHeader]
        if (timeHeader !== undefined && timeValue !== undefined) {
          const rawTime = timeValue.trim()
          const formatted = excelSerialToText(rawTime, date1904 === true)
          if (formatted !== null) {
            fields[timeHeader] = formatted
          } else if (NUMERIC_CELL_RE.test(rawTime)) {
            failedRows.push(rowNo)
            serialProblems += 1
            if (serialProblems <= 5) {
              warnings.push(
                t('warn.wechat.timeRange', {
                  line: rowNo,
                  value: rawTime,
                  min: MIN_EXCEL_SERIAL,
                  max: MAX_EXCEL_SERIAL,
                }),
              )
            }
            continue
          }
        }
      }

      records.push({ batchId, rowNo, fields, rawText: cells.join('\t') })
    }

    warnings.push(t('warn.wechat.parsed', { n: records.length }))
    if (failedRows.length > 0) {
      const sep = locale() === 'zh' ? '、' : ', '
      const listed = failedRows.slice(0, 5).join(sep)
      warnings.push(
        t(failedRows.length > 5 ? 'warn.wechat.failedMore' : 'warn.wechat.failed', {
          n: failedRows.length,
          rows: listed,
        }),
      )
    }
    if (records.length === 0) {
      warnings.push(t('warn.wechat.noRows'))
    }

    return { source: SOURCE, confidence, records, warnings, failedRows }
  }
}
