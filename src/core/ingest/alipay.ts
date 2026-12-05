/**
 * 支付宝账单解析器。
 *
 * 输入可能是：
 * - GBK 编码的 CSV（真实导出，前若干行是说明文字）
 * - ZIP（内含一个 .csv，可能是 GBK，也可能是 UTF-8）
 *
 * 职责边界：本模块只负责「文件字节 → RawRecord[]」，不做归一化、不判
 * flowType、不转金额单位（分）。这些都在 normalize/ 里完成。
 *
 * 行号约定：rowNo 是【解码后文本的物理行号】（1 起），说明行、表头行
 * 都算在内，方便拿原始文件对照排查。
 */

import { unzipSync } from 'fflate'
import Papa from 'papaparse'

import { parseAmountToCents } from '../normalize/money'
import { t } from '../../i18n/strings'
import { normalizeNewlines } from './rows'

import type { ParseInput, ParseResult, Parser, RawRecord, SourceId } from '../model/types'

const SOURCE: SourceId = 'alipay'

/** 表头定位关键词：同时出现的行才可能是表头 */
const AMOUNT_KEYWORD = '金额'

/**
 * 交易号列的几种写法。
 *
 * 老版导出是「交易号」，2026 版改成了「交易订单号」——后者**不含**「交易号」
 * 这个子串，用旧的 `includes('交易号')` 会让新版账单的表头一行都命中不了，
 * 嗅探直接 0 分，导入时只看到「认不出来源」。
 */
const TXN_ID_PATTERN = /交易号|交易订单号|支付宝交易号/

/** 表头里可以作为「交易号」列的名字，按优先级 */
const TXN_ID_COLUMNS: readonly string[] = ['交易号', '支付宝交易号', '交易订单号']

const REPLACEMENT_CHAR = '\uFFFD'

/** 一条 warning 里最多列几处问题，避免大文件刷屏 */
const MAX_LISTED = 5

// ============================================================
// 解码 / 解压
// ============================================================

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/**
 * 先按 UTF-8 解；只有「确实不是合法 UTF-8」且 GBK 解出来明显更干净时才用 GBK。
 *
 * 旧实现只要出现一个 U+FFFD 就整份重解：合法 UTF-8 文本里自带一个真正的
 * U+FFFD（用户昵称、商品名里常有）会被当成 GBK 解成乱码，中文表头全错。
 */
function decodeBytes(bytes: Uint8Array): string {
  const utf8 = new TextDecoder('utf-8').decode(bytes)
  if (!utf8.includes(REPLACEMENT_CHAR) || isValidUtf8(bytes)) {
    return stripBom(utf8)
  }

  const gbk = new TextDecoder('gbk').decode(bytes)
  return stripBom(replacementRatio(gbk) < replacementRatio(utf8) ? gbk : utf8)
}

/** 字节序列是否是合法 UTF-8（合法时，文本里的 U+FFFD 是原文自带，不能重解） */
function isValidUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

/** 替换字符占比，用来比较两种解码谁更干净 */
function replacementRatio(text: string): number {
  if (text.length === 0) return 0
  let count = 0
  for (const char of text) {
    if (char === REPLACEMENT_CHAR) count += 1
  }
  return count / text.length
}

function looksLikeZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b
}

interface ZipCsv {
  name: string
  data: Uint8Array
}

/** 从 zip 里取第一个 .csv（按压缩包内顺序），不是 zip 或没有 csv 返回 null */
function firstCsvInZip(bytes: Uint8Array): ZipCsv | null {
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(bytes)
  } catch {
    return null
  }
  for (const name of Object.keys(entries)) {
    if (!/\.csv$/i.test(name)) continue
    if (/(^|\/)__MACOSX\//.test(name)) continue
    const data = entries[name]
    if (!data) continue
    return { name, data }
  }
  return null
}

interface DecodedInput {
  /** 拿不到文本时为 null（例如 zip 里没有 csv） */
  text: string | null
  warnings: string[]
}

function readInput(input: ParseInput): DecodedInput {
  const warnings: string[] = []

  if (looksLikeZip(input.bytes)) {
    const csv = firstCsvInZip(input.bytes)
    if (!csv) {
      return { text: null, warnings: [t('warn.zip.noCsv')] }
    }
    warnings.push(t('warn.zip.read', { name: csv.name }))
    return { text: normalizeNewlines(decodeBytes(csv.data)), warnings }
  }

  return { text: normalizeNewlines(decodeBytes(input.bytes)), warnings }
}

// ============================================================
// 嗅探
// ============================================================

/** 按表头关键词打分，不依赖文件名 */
function confidenceOfText(text: string): number {
  if (text === '' || !TXN_ID_PATTERN.test(text)) return 0
  // 商家订单号 + 商品名称/商品说明：支付宝账单的固定组合，其余 App 不会同时有
  if (
    text.includes('商家订单号') &&
    (text.includes('商品名称') || text.includes('商品说明'))
  ) {
    return 0.95
  }
  if (text.includes(AMOUNT_KEYWORD)) return 0.8
  return 0
}

// ============================================================
// 文本工具
// ============================================================

interface TextLines {
  lines: string[]
  /** 每行在原文中的起始偏移 */
  starts: number[]
}

function splitLines(text: string): TextLines {
  const lines: string[] = []
  const starts: number[] = []
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code !== 10 && code !== 13) continue
    lines.push(text.slice(start, i))
    starts.push(start)
    if (code === 13 && text.charCodeAt(i + 1) === 10) i += 1
    start = i + 1
  }
  lines.push(text.slice(start))
  starts.push(start)
  return { lines, starts }
}

/** 真实表头独有的列名，用来把说明文字行和真表头区分开 */
const HEADER_HINTS: readonly string[] = [
  '收/支',
  '交易状态',
  '交易对方',
  '商品名称',
  '商品说明',
  '交易分类',
  '对方账号',
]

/**
 * 候选表头行的得分：同时含「交易号」「金额」且带分隔符是硬条件，
 * 再按真实表头独有的列名加分。
 *
 * 说明行里偶尔也会写「交易号,金额」，但它们不会有 收/支 / 交易状态 /
 * 交易对方 这些列，打分会把真表头顶上去；一个都没有时仍可能误判，
 * 但那时会走「没有金额列 / 没有数据行」的 warning 分支，不再整批抛错。
 */
function scoreHeaderLine(line: string): number {
  if (!TXN_ID_PATTERN.test(line) || !line.includes(AMOUNT_KEYWORD)) return -1
  if (!line.includes(',') && !line.includes('\t')) return -1

  let score = 1
  for (const hint of HEADER_HINTS) {
    if (line.includes(hint)) score += 2
  }
  return score
}

/** 找到最像表头的一行（分数最高，同分取先出现的）；找不到返回 -1 */
function findHeaderIndex(lines: string[]): number {
  let bestIndex = -1
  let bestScore = 0
  for (let i = 0; i < lines.length; i += 1) {
    const score = scoreHeaderLine(lines[i] ?? '')
    if (score > bestScore) {
      bestIndex = i
      bestScore = score
    }
  }
  return bestIndex
}

/** 表头行里制表符比逗号多就按 TSV 解析，否则按 CSV */
function detectDelimiter(headerLine: string): string {
  const tabs = headerLine.split('\t').length - 1
  const commas = headerLine.split(',').length - 1
  return tabs > commas ? '\t' : ','
}

function countLineBreaks(text: string): number {
  let count = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code === 13) {
      count += 1
      if (text.charCodeAt(i + 1) === 10) i += 1
    } else if (code === 10) {
      count += 1
    }
  }
  return count
}

/** 去掉开头的空行（papaparse 会跳过这些行，但物理行号要算上） */
function dropLeadingBlankLines(text: string): string {
  return text.replace(/^(?:[ \t]*(?:\r\n|\n|\r))+/g, '')
}

/** 表头名只做最小清理，保留原始列名（金额（元）、收/支 等） */
function normalizeHeaderName(name: string): string {
  return stripBom(name).trim()
}

/** 只用于匹配列语义，不用于 fields 的键 */
function columnKey(name: string): string {
  return name
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
}

/** 金额列：`金额（元）` / `金额(元)` / `金额`，以及改过名的 `交易金额（元）` */
const AMOUNT_COLUMN_RE = /^(?:交易)?金额(?:\(元\))?$/

// ============================================================
// CSV 扫描
// ============================================================

interface ScannedRow {
  lineNo: number
  cells: string[]
  rawText: string
}

interface ScanResult {
  headerCells: string[]
  rows: ScannedRow[]
}

/**
 * 用 papaparse 的 step 模式扫表头之后的文本。
 * meta.cursor 是「已消费到的原文偏移」，据此还原每条记录的原始行文本与
 * 物理行号（包括被 skipEmptyLines 跳过的空行、以及引号内的换行）。
 */
function scanCsv(body: string, headerLineNo: number, delimiter: string): ScanResult {
  let headerCells: string[] = []
  const rows: ScannedRow[] = []
  let lineNo = headerLineNo
  let prev = 0

  Papa.parse<string[]>(body, {
    header: false,
    delimiter,
    newline: '\n',
    skipEmptyLines: 'greedy',
    step: (results) => {
      const cursor = results.meta.cursor
      const chunk = body.slice(prev, cursor)
      prev = cursor

      const totalBreaks = countLineBreaks(chunk)
      const record = dropLeadingBlankLines(chunk)
      const innerBreaks = countLineBreaks(record)
      const rowLineNo = lineNo + (totalBreaks - innerBreaks)
      lineNo += totalBreaks

      const cells = Array.isArray(results.data) ? results.data : []

      if (headerCells.length === 0) {
        headerCells = cells
        return
      }

      rows.push({
        lineNo: rowLineNo,
        cells,
        rawText: record.replace(/(?:\r\n|\n|\r)+$/, ''),
      })
    },
  })

  return { headerCells, rows }
}

// ============================================================
// Parser
// ============================================================

export class AlipayParser implements Parser {
  readonly id: SourceId = SOURCE

  sniff(input: ParseInput): number {
    const { text } = readInput(input)
    if (text === null) return 0
    return confidenceOfText(text)
  }

  async parse(input: ParseInput, batchId: string): Promise<ParseResult> {
    const { text, warnings } = readInput(input)

    if (text === null) {
      return { source: SOURCE, confidence: 0, records: [], warnings, failedRows: [] }
    }

    const confidence = confidenceOfText(text)
    const { lines, starts } = splitLines(text)
    const headerIndex = findHeaderIndex(lines)

    // 解析器可以整份解析失败，但不能整批抛错：找不到表头时返回空结果 + warning，
    // 让用户看得到文件、也看得到原因。
    if (headerIndex < 0) {
      warnings.push(t('warn.alipay.noHeader'))
      return { source: SOURCE, confidence, records: [], warnings, failedRows: [] }
    }

    const headerLineNo = headerIndex + 1
    const headerLine = lines[headerIndex] ?? ''
    if (headerLineNo > 1) {
      warnings.push(t('warn.header.skip', { line: headerLineNo, n: headerLineNo - 1 }))
    }

    const body = text.slice(starts[headerIndex] ?? 0)
    const { headerCells, rows } = scanCsv(body, headerLineNo, detectDelimiter(headerLine))
    const headers = headerCells.map(normalizeHeaderName)

    if (headers.length === 0) {
      warnings.push(t('warn.alipay.emptyHeader'))
      return { source: SOURCE, confidence, records: [], warnings, failedRows: [] }
    }

    const keys = headers.map(columnKey)
    const amountCol = keys.findIndex((key) => AMOUNT_COLUMN_RE.test(key))
    if (amountCol < 0) {
      warnings.push(t('warn.alipay.noAmount'))
      return { source: SOURCE, confidence, records: [], warnings, failedRows: [] }
    }
    const txnIdCol = keys.findIndex((key) => TXN_ID_COLUMNS.includes(key))
    if (txnIdCol < 0) {
      warnings.push(t('warn.alipay.noId'))
    }
    const refundCol = keys.findIndex((key) => /^成功退款(?:\(元\))?$/.test(key))

    // 同名列只保留第一列：后一列覆盖前一列会让整表字段错位
    const keepColumn: boolean[] = headers.map(() => true)
    const seenHeaders = new Set<string>()
    let duplicateHeaders = 0
    for (let column = 0; column < headers.length; column += 1) {
      const name = headers[column] ?? `列${column + 1}`
      if (seenHeaders.has(name)) {
        keepColumn[column] = false
        duplicateHeaders += 1
        if (duplicateHeaders <= MAX_LISTED) {
          warnings.push(t('warn.header.dupColumn', { name, col: column + 1 }))
        }
        continue
      }
      seenHeaders.add(name)
    }

    const records: RawRecord[] = []
    const failedRows: number[] = []
    let problems = 0
    let extraColumns = 0
    let refundNotices = 0

    const noteProblem = (lineNo: number, message: string): void => {
      failedRows.push(lineNo)
      problems += 1
      if (problems <= MAX_LISTED) warnings.push(message)
    }

    for (const row of rows) {
      // 列数少于表头：这一行确实坏了，后面的字段对不上
      if (row.cells.length < headers.length) {
        noteProblem(
          row.lineNo,
          t('warn.row.tooFewCols', {
            line: row.lineNo,
            got: row.cells.length,
            want: headers.length,
          }),
        )
        continue
      }
      // 列数多于表头：真实导出末尾可能带空列，保留数据，只记 warning
      if (row.cells.length > headers.length) {
        extraColumns += 1
        if (extraColumns <= MAX_LISTED) {
          warnings.push(
            t('warn.row.extraCols', {
              line: row.lineNo,
              n: row.cells.length - headers.length,
            }),
          )
        }
      }

      const fields: Record<string, string> = {}
      for (let i = 0; i < headers.length; i += 1) {
        if (keepColumn[i] !== true) continue
        fields[headers[i] ?? `列${i + 1}`] = row.cells[i] ?? ''
      }

      // 交易号允许为空（部分转账/资金类记录），集成层把 externalId 置 null 走指纹兜底。
      // 解析器只拦「金额为空 / 金额为负」这两种，避免丢数据。
      const amount = (fields[headers[amountCol] ?? ''] ?? '').trim()
      if (amount === '') {
        noteProblem(row.lineNo, t('warn.row.emptyAmount', { line: row.lineNo }))
        continue
      }

      const amountCents = parseAmountToCents(amount)
      // 负数可能是退款、冲正或导出错误，不猜方向；归一化层同样会拒绝
      if (amountCents !== null && amountCents < 0) {
        noteProblem(
          row.lineNo,
          t('warn.row.negativeAmount', { line: row.lineNo, amount }),
        )
        continue
      }

      // 「成功退款（元）」> 0：先给一条 warning 让用户知道这笔不是普通消费。
      // 全额 / 部分退款的落地标记在归一化层（to-txn.ts）完成。
      if (refundCol >= 0) {
        const refundRaw = (fields[headers[refundCol] ?? ''] ?? '').trim()
        const refundCents = parseAmountToCents(refundRaw)
        if (refundCents !== null && refundCents > 0 && amountCents !== null) {
          refundNotices += 1
          if (refundNotices <= MAX_LISTED) {
            const kind = t(refundCents >= amountCents ? 'warn.refundKind.full' : 'warn.refundKind.partial')
            warnings.push(
              t('warn.row.refund', {
                line: row.lineNo,
                kind,
                refund: refundRaw,
                amount,
              }),
            )
          }
        }
      }

      records.push({ batchId, rowNo: row.lineNo, fields, rawText: row.rawText })
    }

    if (refundNotices > MAX_LISTED) {
      warnings.push(t('warn.alipay.moreRefund', { n: refundNotices - MAX_LISTED }))
    }
    if (problems > MAX_LISTED) {
      warnings.push(
        t('warn.alipay.moreProblems', { n: problems - MAX_LISTED, total: problems }),
      )
    }
    if (extraColumns > MAX_LISTED) {
      warnings.push(t('warn.alipay.moreExtra', { n: extraColumns - MAX_LISTED }))
    }
    if (records.length === 0) {
      warnings.push(t('warn.alipay.noRows'))
    }

    return { source: SOURCE, confidence, records, warnings, failedRows }
  }
}
