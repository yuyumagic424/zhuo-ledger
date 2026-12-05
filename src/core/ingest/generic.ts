/**
 * 通用 App 账单解析器（美团 / 京东 / 淘宝 / 拼多多 / 抖音 ……）。
 *
 * 这些平台没有统一的导出格式，但「一行一笔、有时间和金额」是所有导出共同点。
 * 本解析器不绑定任何具体平台：按别名表找列，认得的列越多置信度越高。
 *
 * 与支付宝/微信解析器的分工：
 * - 它们有平台专属标记（说明行、固定表头），置信度 0.8–0.95
 * - 这里最高只给 0.68，永远排在它们后面，只接「它们都不认」的文件
 *
 * 来源识别：文件内容/文件名里出现平台名就落成对应 `SourceId`（美团的账
 * 记成美团，不再混进 generic），识不出才是 generic。这不影响去重——
 * `dedupKey` 带 source，换平台识别结果会改变 key，所以只依赖强烈标记，
 * 不用「商户名像美团」这种猜测。
 */

import { findHeader, APP_ALIASES } from './columns'
import { excelSerialToText, readRowSet } from './rows'
import { t } from '../../i18n/strings'

import type { ParseInput, ParseResult, Parser, RawRecord, SourceId } from '../model/types'

/** 通用解析器的嗅探 id（实际来源见 `ParseResult.source`） */
const PARSER_ID: SourceId = 'generic'

/** 置信度上限：必须低于支付宝/微信的 0.8 与 0.9 */
const MAX_CONFIDENCE = 0.68

/** 平台标记 → SourceId。顺序即优先级 */
const APP_MARKERS: readonly { source: SourceId; keywords: readonly string[] }[] = [
  { source: 'meituan', keywords: ['美团', '美团外卖', '小象超市'] },
  { source: 'jd', keywords: ['京东', '京东支付', '京东商城'] },
  { source: 'taobao', keywords: ['淘宝', '天猫'] },
  { source: 'pdd', keywords: ['拼多多'] },
  { source: 'douyin', keywords: ['抖音', '抖店'] },
]

/** 这些平台有自己的解析器，通用解析器不抢单 */
const OTHER_PARSER_MARKERS: readonly string[] = ['支付宝', '微信支付', '微信账单']

/**
 * 收支词 → 归一化写法。
 *
 * 只输出 `收入` / `支出` / 空串：`to-txn` 的 `resolveFlowType` 只认这两个
 * 中文词，其他写法必须在解析器里收敛掉。
 */
const FLOW_WORDS: readonly { flow: string; words: readonly string[] }[] = [
  {
    flow: '收入',
    words: ['收入', '收', '入', '收款', '转入', '贷', '贷方', '存入', '退款'],
  },
  {
    flow: '支出',
    words: ['支出', '支', '出', '付款', '消费', '转出', '借', '借方', '支取', '扣款', '入账支出'],
  },
]

/** 按词表归一化收支；认不出返回空串 */
export function normalizeFlowWord(raw: string): string {
  const text = raw.trim()
  if (text === '') return ''
  for (const rule of FLOW_WORDS) {
    if (rule.words.includes(text)) return rule.flow
  }
  // 「收入/支出」这类带斜杠的组合串：取第一个命中的
  for (const rule of FLOW_WORDS) {
    if (rule.words.some((word) => word.length >= 2 && text.includes(word))) return rule.flow
  }
  return ''
}

/**
 * 在表头之前的说明行里认平台。
 *
 * 平台标记只出现在导出文件开头的标题/说明行（如「美团订单明细」）；一旦把数据行
 * 也算进去，商户名叫「美团外卖」「京东」就会改变来源——同一份通用账单下次导出
 * 换了行序，source 就变了，dedupKey 跟着变，同一笔会被当成两笔入库。
 *
 * 没传 headerIndex 时最多看前 6 行兜底；传了就严格只看表头之前（含表头）的行。
 */
export function detectAppSource(fileName: string, rows: string[][], headerIndex?: number): SourceId {
  const limit = headerIndex === undefined ? Math.min(rows.length, 6) : Math.min(rows.length, headerIndex + 1)
  const head = rows
    .slice(0, limit)
    .map((row) => row.join(' '))
    .join(' ')
  const haystack = `${fileName} ${head}`

  for (const marker of APP_MARKERS) {
    if (marker.keywords.some((keyword) => haystack.includes(keyword))) return marker.source
  }
  return 'generic'
}

function hasOtherParserMarker(text: string): boolean {
  return OTHER_PARSER_MARKERS.some((marker) => text.includes(marker))
}

function isBlankRow(row: string[]): boolean {
  for (const cell of row) {
    if (cell.trim() !== '') return false
  }
  return true
}

function headerOf(
  rows: string[][],
  overrides?: Record<string, string>,
): ReturnType<typeof findHeader> {
  return findHeader(rows, APP_ALIASES, ['交易时间', '金额(元)'], 40, overrides)
}

/** 只有时间和金额两列也可能误判，要求至少命中 3 列 */
function confidenceOf(rows: string[][], overrides?: Record<string, string>): number {
  const head = rows
    .slice(0, 15)
    .map((row) => row.join(' '))
    .join(' ')
  if (hasOtherParserMarker(head)) return 0

  const header = headerOf(rows, overrides)
  if (header === null) return 0
  const matched = header.columns.size
  if (matched < 3) return 0
  return Math.min(MAX_CONFIDENCE, 0.5 + matched * 0.02)
}

/** 金额文本可能带负号：负号代表支出，不能交给 `to-txn`（它会当坏行丢掉） */
function splitSign(amountText: string): { text: string; negative: boolean } {
  const trimmed = amountText.trim()
  if (trimmed.startsWith('-')) return { text: trimmed.slice(1), negative: true }
  if (trimmed.startsWith('－')) return { text: trimmed.slice(1), negative: true }
  return { text: trimmed, negative: false }
}

export class GenericParser implements Parser {
  readonly id: SourceId = PARSER_ID

  sniff(input: ParseInput): number {
    try {
      // 用户手选的列映射参与嗅探：否则「列名怪但用户已指定」的文件会被判成 0 分
      return confidenceOf(readRowSet(input).rows, input.columnOverrides)
    } catch {
      return 0
    }
  }

  async parse(input: ParseInput, batchId: string): Promise<ParseResult> {
    const { kind, rows, warnings: rowWarnings, date1904 } = readRowSet(input)
    const warnings = [...rowWarnings]
    const confidence = confidenceOf(rows, input.columnOverrides)

    const records: RawRecord[] = []
    const failedRows: number[] = []

    const header = headerOf(rows, input.columnOverrides)
    const source = detectAppSource(
      input.fileName,
      rows,
      header?.headerIndex,
    )
    if (header === null) {
      warnings.push(t('warn.generic.noHeader'))
      return { source, confidence, records, warnings, failedRows }
    }

    const { headerIndex, columns, headers } = header
    if (headerIndex > 0) {
      warnings.push(t('warn.header.skip', { line: headerIndex + 1, n: headerIndex }))
    }

    const timeColumn = columns.get('交易时间')
    /** 整份文件有没有收/支列：没有的话每一行都要自己推断方向 */
    const hasFlowColumn = columns.has('收/支')

    let serialProblems = 0
    let amountProblems = 0
    let inferredFlow = 0

    /**
     * 坏行也要留原文：审核页「看没看懂的 N 行」靠 rawText 告诉用户哪行错了，
     * 规格还要求「原始行全部保留（含归一化失败的行），映射修好后可以重放」。
     * fields 留空，避免这条记录被当成可归一化的一笔再次走审核管线。
     */
    const failRow = (rowNo: number, cells: string[]): void => {
      failedRows.push(rowNo)
      records.push({ batchId, rowNo, fields: {}, rawText: cells.join(',').slice(0, 500) })
    }

    for (let index = headerIndex + 1; index < rows.length; index += 1) {
      const cells = rows[index] ?? []
      const rowNo = index + 1

      if (isBlankRow(cells)) {
        failRow(rowNo, cells)
        continue
      }

      const fields: Record<string, string> = {}
      for (const [name, column] of columns) {
        if (cells[column] === undefined) continue
        fields[name] = (cells[column] ?? '').trim()
      }

      // 时间列缺失：整行对不上（导出里常见「合计」行）
      const timeText = fields['交易时间']
      if (timeText === undefined || timeText === '') {
        failRow(rowNo, cells)
        continue
      }
      // xlsx 的时间可能是纯数字序列号（如 46338.5），它没有 / - : 年月日，
      // 必须先转换成日期文本，否则会被下面的文本预检当成「合计」坏行丢掉。
      // CSV 的纯数字时间仍走预检判坏，只有 xlsx 放行。
      if (kind === 'xlsx' && timeColumn !== undefined) {
        const rawTime = fields['交易时间'] ?? ''
        const converted = excelSerialToText(rawTime, date1904 === true)
        if (converted !== null) {
          fields['交易时间'] = converted
        } else if (/^\d+(?:\.\d+)?$/.test(rawTime)) {
          failRow(rowNo, cells)
          serialProblems += 1
          if (serialProblems <= 5) {
            warnings.push(t('warn.row.timeOutOfRange', { line: rowNo, value: rawTime }))
          }
          continue
        }
      }

      // 「合计」「小计」这类文本会占住时间列，必须先挡掉，
      // 否则它会带着整行金额装成一笔交易
      if (!/\d/.test(fields['交易时间'] ?? '') || !/[/\-:年月日]/.test(fields['交易时间'] ?? '')) {
        failRow(rowNo, cells)
        continue
      }
      if (fields['金额(元)'] === undefined || fields['金额(元)'] === '') {
        failRow(rowNo, cells)
        continue
      }

      const signed = splitSign(fields['金额(元)'] ?? '')
      fields['金额(元)'] = signed.text
      if (signed.text === '') {
        failRow(rowNo, cells)
        amountProblems += 1
        if (amountProblems <= 5) warnings.push(t('warn.row.emptyAmount', { line: rowNo }))
        continue
      }

      const flow = normalizeFlowWord(fields['收/支'] ?? '')
      const mergedFlow = flow !== '' ? flow : signed.negative ? '支出' : ''
      if (mergedFlow !== '') {
        fields['收/支'] = mergedFlow
      } else if (!hasFlowColumn) {
        // 整份文件没有收/支列：留空的话 to-txn 会判成 transfer，审核页整批
        // 判删——用户看到的是「导入成功、0 笔入库」。账单导出绝大多数是
        // 消费流水，按支出处理，并把推断写进备注让审核页能看见。
        fields['收/支'] = '支出'
        inferredFlow += 1
      } else {
        // 有收支列、但这行空着：保持 transfer 安全兜底
        fields['备注'] = [fields['备注'], '导出未标注收支'].filter(Boolean).join('；')
      }

      records.push({
        batchId,
        rowNo,
        fields,
        rawText: cells.join(',').slice(0, 500),
      })
    }

    if (records.length === 0 && failedRows.length > 0) {
      warnings.push(t('warn.generic.allRowsFailed', { n: failedRows.length }))
    }

    if (inferredFlow > 0) {
      warnings.push(t('warn.generic.inferredFlow', { n: inferredFlow }))
    }

    if (headers.length === 0) warnings.push(t('warn.generic.emptyHeader'))

    return { source, confidence, records, warnings, failedRows }
  }
}
