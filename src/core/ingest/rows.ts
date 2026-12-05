/**
 * 通用「文件字节 → 二维字符串行」读取器。
 *
 * 支付宝 / 微信解析器各自带了一套读字节逻辑（它们要处理 GBK、说明行、zip 内
 * 特定文件名），这里再抽一套**面向任意 App 导出**的宽松版本：
 *
 * - 编码：UTF-8（带 BOM）→ GBK 兜底 → 宽松 UTF-8。GBK 是关键：支付宝老账单
 *   与不少银行/电商导出都是 GBK，用 UTF-8 硬解会把中文表头解成乱码，嗅探直接失败。
 * - 容器：裸 csv / xlsx / zip（内含 csv 或 xlsx）
 * - 行号：下标 + 1 即物理行号，空行保留（跟其他解析器口径一致）
 *
 * 本模块只读字节，不认表头语义，表头识别交给 `columns.ts`。
 */

import { unzipSync } from 'fflate'
import Papa from 'papaparse'

import { readXlsxRows } from './xlsx'
import { t } from '../../i18n/strings'

import type { ParseInput } from '../model/types'

export type RowKind = 'csv' | 'xlsx'

export interface RowSet {
  kind: RowKind
  rows: string[][]
  warnings: string[]
  /** xlsx 用的是 1904 日期系统（Mac Excel 导出）：日期序列号要 +1462 天 */
  date1904?: boolean
}

/** zip 本地文件头 / 空档案 / 分卷标记 */
function looksLikeZip(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
  )
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/**
 * 字节 → 文本。UTF-16LE BOM → UTF-8 严格 → GBK → 宽松 UTF-8。
 *
 * 严格 UTF-8 先跑：GBK 文本按 UTF-8 解会抛错（非法序列），所以能干净区分。
 * 用 `fatal: true` 而不是先解再查 U+FFFD，避免「真 UTF-8 里有替换字符」被误判。
 */
export function decodeText(bytes: Uint8Array): string {
  // UTF-16LE（Excel 另存的 csv 有时是这种）
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    try {
      return stripBom(new TextDecoder('utf-16le').decode(bytes.subarray(2)))
    } catch {
      /* 继续往下试 */
    }
  }

  try {
    return stripBom(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    /* 不是合法 UTF-8 */
  }

  try {
    return new TextDecoder('gbk').decode(bytes)
  } catch {
    // 运行环境没有 GBK 解码器（少数 WebView）：退回宽松 UTF-8，乱码行会被下游当坏行
    return stripBom(new TextDecoder('utf-8', { fatal: false }).decode(bytes))
  }
}

function isBlankRow(row: string[]): boolean {
  for (const cell of row) {
    if (cell.trim() !== '') return false
  }
  return true
}

function toRows(data: unknown[]): string[][] {
  const rows: string[][] = []
  for (const row of data) {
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

/**
 * CRLF / 单独 CR → LF。
 *
 * 真实导出会**混用**行尾：支付宝账单前几行说明文字是 CRLF，表头与数据段是
 * 单独 LF。papaparse 只取前 1024 字节猜一次行尾，猜成 CRLF 之后，后面所有
 * LF 都会被当成字段内换行——整份账单被吞成「一行」，解析出 0 笔。
 * 所以先统一行尾，再显式告诉 papaparse 用 `\n`。
 */
export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

function parseCsvText(text: string, warnings: string[]): string[][] {
  const normalized = normalizeNewlines(text)
  if (normalized.trim() === '') return []
  const parsed = Papa.parse<string[]>(normalized, {
    header: false,
    skipEmptyLines: false,
    newline: '\n',
  })
  // papaparse 对畸形引号/截断行只是把行合并，不抛错；不读 errors 的话坏行
  // 会无声无息地消失，用户看不到「为什么少了几笔」。汇总成一条 warning。
  if (parsed.errors.length > 0) {
    warnings.push(t('warn.csv.parseErrors', { n: parsed.errors.length }))
  }
  return toRows(parsed.data)
}

/** zip 内候选文件名排序：优先带账单/流水/明细字样的 */
function pickArchiveEntry(names: string[]): string | undefined {
  const usable = names.filter((name) => !/(^|\/)(__MACOSX|\._)/.test(name))
  if (usable.length === 0) return undefined
  const preferred = usable.find((name) => /(账单|流水|明细|记录|bill|record)/i.test(name))
  return preferred ?? usable[0]
}

/**
 * 解码并检查「替换字符」。
 *
 * 少数 WebView 没有 GBK 解码器，decodeText 会退回宽松 UTF-8，GBK 账单
 * 会变成一串 U+FFFD。不提示的话用户只会看到「解析出 0 笔」，
 * 在手机上来回试也找不到原因。
 */
function decodeAndWarn(bytes: Uint8Array, warnings: string[]): string {
  const text = decodeText(bytes)
  const broken = (text.match(/\uFFFD/g) ?? []).length
  if (broken >= 3) {
    warnings.push(t('warn.decodeInvalid'))
  }
  return text
}

/**
 * 读出一份文件的二维行。
 *
 * 永不因「认不出」抛错：认不出返回空 `rows` + warning，由解析器决定是否算失败。
 * 只有 fflate / xlsx 这类结构性异常才写 warning，不向外抛。
 */
export function readRowSet(input: ParseInput): RowSet {
  const warnings: string[] = []

  if (looksLikeZip(input.bytes)) {
    let files: Record<string, Uint8Array>
    try {
      files = unzipSync(input.bytes)
    } catch {
      return { kind: 'csv', rows: [], warnings: [t('warn.zip.broken')] }
    }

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
        return {
          kind: 'xlsx',
          rows: [],
          warnings: [t('warn.xlsx.readFailed', { reason: message })],
        }
      }
    }

    const csvNames = Object.keys(files).filter((name) => /\.(csv|txt)$/i.test(name))
    const chosen = pickArchiveEntry(csvNames)
    if (chosen === undefined) {
      return { kind: 'csv', rows: [], warnings: [t('warn.zip.noTable')] }
    }
    if (csvNames.length > 1) {
      warnings.push(t('warn.zip.multiCsv', { n: csvNames.length, name: chosen }))
    }
    const data = files[chosen]
    if (data === undefined) {
      return { kind: 'csv', rows: [], warnings: [t('warn.zip.unreadable', { name: chosen })] }
    }
    return { kind: 'csv', rows: parseCsvText(decodeAndWarn(data, warnings), warnings), warnings }
  }

  // 不看扩展名，先试 xlsx（xlsx 一定是 zip，走到这里说明不是 zip）
  return { kind: 'csv', rows: parseCsvText(decodeAndWarn(input.bytes, warnings), warnings), warnings }
}

/** 只由数字组成（可能是 Excel 日期序列号）；带 `¥`、日期的文本不匹配 */
const NUMERIC_CELL_RE = /^\d+(?:\.\d+)?$/

/** Excel 序列号合理区间（约 1954-10-03 – 2119-01-05） */
const MIN_EXCEL_SERIAL = 20_000
const MAX_EXCEL_SERIAL = 80_000

/** 1899-12-30 → 1970-01-01 的天数 */
const EXCEL_EPOCH_OFFSET_DAYS = 25_569
const MS_PER_DAY = 86_400_000

/**
 * Excel 日期序列号 → `YYYY-MM-DD HH:mm:ss`。
 *
 * 只认纯数字且落在合理区间：越界（含 `8` 这种）返回 null，让调用方把该行
 * 记进 failedRows，而不是凭空造出一笔 1900 年的账。
 *
 * `date1904` 为真时按 1904 日期系统换算（Mac Excel 默认）：1904 系统比
 * 1900 系统少算 1462 天，不换算的话整份账单会差约四年。
 */
export function excelSerialToText(value: string, date1904 = false): string | null {
  const trimmed = value.trim()
  if (!NUMERIC_CELL_RE.test(trimmed)) return null

  const serial = Number(trimmed)
  if (!Number.isFinite(serial)) return null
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
