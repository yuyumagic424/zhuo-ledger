/**
 * 极简 xlsx 读取器
 *
 * xlsx 本质是一个 zip，核心数据在 `xl/worksheets/sheetN.xml`，字符串多半放在
 * `xl/sharedStrings.xml`。本模块只做「xlsx 字节 → 二维字符串矩阵」：
 *
 * - 不认样式（金额的 ¥ 格式、日期的显示格式都不管，单元格是数字就返回数字原文）
 * - 不处理合并单元格（合并区域的非左上角单元格本来就缺失，补 '' 即可）
 * - 公式只取缓存的 `<v>`，不计算公式
 *
 * 单元格类型：
 * - `t="s"`         共享字符串索引，查 sharedStrings
 * - `t="inlineStr"` 内联字符串，取 `<is><t>`（富文本会拼所有 `<t>`）
 * - 其它（含无 t）   普通值，取 `<v>`
 *
 * 行/列都按 `r="A1"` 的引用占位：数据可能跳行、跳列，缺失的位置补 ''，
 * 这样上层拿到的下标 + 1 就是 Excel 里的物理行号。
 */

import { strFromU8, unzipSync } from 'fflate'

import { t } from '../../i18n/strings'

const WORKBOOK_PATH = 'xl/workbook.xml'
const WORKBOOK_RELS_PATH = 'xl/_rels/workbook.xml.rels'
const SHARED_STRINGS_PATH = 'xl/sharedStrings.xml'
const FALLBACK_SHEET_PATH = 'xl/worksheets/sheet1.xml'

/** Excel 规范上限：1048576 行 × 16384 列（XFD） */
const MAX_ROW_NUMBER = 1_048_576
const MAX_COLUMN_COUNT = 16_384

/** 同类 warning 最多收集几条，避免畸形文件把 warnings 撑爆 */
const MAX_WARNINGS = 5

// ============================================================
// XML 小工具（够用即可，不做通用解析）
// ============================================================

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

/** 解码五个预定义实体 + 数字字符引用（&#10; / &#x0A;） */
function decodeEntities(text: string): string {
  return text.replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X'
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10)
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole
      return String.fromCodePoint(code)
    }
    return NAMED_ENTITIES[body] ?? whole
  })
}

type XmlAttrs = Record<string, string>

function parseAttrs(source: string): XmlAttrs {
  const attrs: XmlAttrs = {}
  const attrRe = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let match: RegExpExecArray | null
  while ((match = attrRe.exec(source)) !== null) {
    const name = match[1]
    if (name === undefined) continue
    attrs[name] = decodeEntities(match[2] ?? match[3] ?? '')
  }
  return attrs
}

interface XmlElement {
  attrs: XmlAttrs
  inner: string
}

/** 找起始标签的结束 `>`，跳过属性值引号里的 `>` */
function findTagEnd(xml: string, from: number): number {
  let quote = ''
  for (let i = from; i < xml.length; i += 1) {
    const char = xml[i]
    if (quote !== '') {
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '>') return i
  }
  return -1
}

/**
 * 逐个产出同名元素的属性与内部文本。
 *
 * xlsx 里 `<t>` / `<si>` / `<row>` / `<c>` 都不会同名嵌套，所以从起始标签
 * 往后找第一个同名闭合标签即可；自闭合标签的内部文本为空。
 */
function* findElements(xml: string, name: string): Generator<XmlElement> {
  const openRe = new RegExp(`<${name}(?=[\\s/>])`, 'g')
  let match: RegExpExecArray | null
  while ((match = openRe.exec(xml)) !== null) {
    const attrsStart = match.index + match[0].length
    const tagEnd = findTagEnd(xml, attrsStart)
    if (tagEnd < 0) throw new Error(t('warn.xlsx.unclosedTag', { tag: name }))

    const attrsText = xml.slice(attrsStart, tagEnd)
    if (attrsText.trimEnd().endsWith('/')) {
      yield { attrs: parseAttrs(attrsText), inner: '' }
      openRe.lastIndex = tagEnd + 1
      continue
    }

    const closeAt = xml.indexOf(`</${name}>`, tagEnd + 1)
    if (closeAt < 0) throw new Error(t('warn.xlsx.missingClose', { tag: name }))
    yield { attrs: parseAttrs(attrsText), inner: xml.slice(tagEnd + 1, closeAt) }
    openRe.lastIndex = closeAt + name.length + 3
  }
}

/** 拼一个节点里所有 `<t>` 的文本（富文本 `<r><t>` 也适用） */
function collectText(xml: string): string {
  let text = ''
  for (const element of findElements(xml, 't')) text += decodeEntities(element.inner)
  return text
}

/** 取第一个 `<v>` 的文本，没有则空串 */
function collectValue(xml: string): string {
  for (const element of findElements(xml, 'v')) return decodeEntities(element.inner)
  return ''
}

// ============================================================
// 工作簿定位
// ============================================================

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readXml(files: Record<string, Uint8Array>, path: string): string | null {
  const data = files[path]
  return data === undefined ? null : strFromU8(data)
}

function normalizeZipPath(path: string): string {
  const parts: string[] = []
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      parts.pop()
      continue
    }
    parts.push(part)
  }
  return parts.join('/')
}

/** 读第一个 sheet 在 zip 里的路径：workbook.xml 的 r:id → workbook.xml.rels 的 Target */
function resolveSheetPath(files: Record<string, Uint8Array>, workbookXml: string): string {
  const firstSheet = findElements(workbookXml, 'sheet').next()
  if (firstSheet.done) {
    throw new Error(t('warn.xlsx.noSheetNode', { path: WORKBOOK_PATH }))
  }

  const sheetName = firstSheet.value.attrs['name'] ?? t('warn.xlsx.unnamed')
  const relId = firstSheet.value.attrs['r:id']

  const relsXml = readXml(files, WORKBOOK_RELS_PATH)
  if (relsXml !== null && relId !== undefined) {
    for (const rel of findElements(relsXml, 'Relationship')) {
      if (rel.attrs['Id'] !== relId) continue
      const target = rel.attrs['Target']
      if (target === undefined) break
      // rels 里的 Target 相对于 xl/，也可能写成以 / 或 xl/ 开头的绝对路径
      const normalized = normalizeZipPath(target)
      const candidate = normalized.startsWith('xl/') ? normalized : `xl/${normalized}`
      if (files[candidate] !== undefined) return candidate
      break
    }
  }

  if (files[FALLBACK_SHEET_PATH] !== undefined) return FALLBACK_SHEET_PATH

  // rels 损坏时的兜底：按 sheet 后的数字自然序，不能按字典序——
  // 字典序会把 sheet10.xml 排在 sheet2.xml 前面，读错整份账单。
  const anySheet = Object.keys(files)
    .filter((name) => /^xl\/worksheets\/.+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = /sheet(\d+)\.xml$/i.exec(a)?.[1]
      const nb = /sheet(\d+)\.xml$/i.exec(b)?.[1]
      if (na !== undefined && nb !== undefined) return Number(na) - Number(nb)
      return a.localeCompare(b)
    })[0]
  if (anySheet !== undefined) return anySheet

  throw new Error(t('warn.xlsx.sheetNotFound', { name: sheetName }))
}

// ============================================================
// 单元格 / 行
// ============================================================

/** `A1` / `AB12` → 0 基列号；引用非法返回 null */
function columnIndexOf(ref: string): number | null {
  const match = /^([A-Za-z]+)[0-9]*$/.exec(ref.trim())
  if (!match) return null
  const letters = (match[1] ?? '').toUpperCase()
  let index = 0
  for (const char of letters) index = index * 26 + (char.charCodeAt(0) - 64)
  return index - 1
}

/** 收集 warning 的回调；调用方不关心时传空实现 */
type WarnFn = (message: string) => void

/**
 * 单元格取值。
 *
 * 共享字符串索引坏掉（越界 / 不是数字）时**降级为空字符串**并记 warning：
 * 一个坏单元格不该让整份账单变成 0 条。
 */
function cellText(inner: string, attrs: XmlAttrs, sharedStrings: string[], warn: WarnFn): string {
  const type = attrs['t'] ?? 'n'
  const ref = attrs['r'] ?? '(无引用)'

  if (type === 'inlineStr') return collectText(inner)

  const raw = collectValue(inner)

  if (type === 's') {
    const trimmedRaw = raw.trim()
    // 只接受纯十进制整数：`1.5` / 空串这种坏引用不能 parseInt 成 1 / 0 蒙混过去
    const index = /^\d+$/.test(trimmedRaw) ? Number(trimmedRaw) : Number.NaN
    if (!Number.isInteger(index)) {
      warn(`单元格 ${ref} 的共享字符串索引无效「${raw}」，已按空字符串处理`)
      return ''
    }
    const value = sharedStrings[index]
    if (value === undefined) {
      warn(
        `单元格 ${ref} 引用了不存在的共享字符串 ${index}（共 ${sharedStrings.length} 条），已按空字符串处理`,
      )
      return ''
    }
    return value
  }

  // t="str"（公式字符串）、t="b"、t="e"、t="n"、无 t：都直接用 <v> 原文；
  // 公式单元格取的是缓存值
  return raw
}

function parseSheet(sheetXml: string, sharedStrings: string[], warn: WarnFn): string[][] {
  const rows: string[][] = []
  let nextRowIndex = 0

  for (const rowElement of findElements(sheetXml, 'row')) {
    const rowNumber = Number.parseInt(rowElement.attrs['r'] ?? '', 10)
    const hasRowNumber = Number.isFinite(rowNumber) && rowNumber > 0

    // r 没有上限时，一个 r="50000000" 就能让下面补空行补到 OOM
    if (hasRowNumber && rowNumber > MAX_ROW_NUMBER) {
      warn(`第 ${rowNumber} 行超过 Excel 行上限 ${MAX_ROW_NUMBER}，已忽略该行`)
      continue
    }

    // 没有 r 就按出现顺序排；有 r 就按物理行号就位，跳行补空行
    const rowIndex = hasRowNumber ? rowNumber - 1 : nextRowIndex
    nextRowIndex = rowIndex + 1

    const cells: string[] = []
    let nextColumnIndex = 0

    for (const cell of findElements(rowElement.inner, 'c')) {
      const referenced = columnIndexOf(cell.attrs['r'] ?? '')

      // 列号同样有上限：XFE 已经是第 16385 列，补空列会白吃内存
      if (referenced !== null && referenced >= MAX_COLUMN_COUNT) {
        warn(
          `单元格 ${cell.attrs['r'] ?? '(无引用)'} 超过 Excel 列上限 ${MAX_COLUMN_COUNT}（XFD），已忽略`,
        )
        continue
      }

      const columnIndex = referenced ?? nextColumnIndex
      if (columnIndex >= MAX_COLUMN_COUNT) {
        warn(`第 ${rowIndex + 1} 行存在超过 Excel 列上限 ${MAX_COLUMN_COUNT} 的单元格，已忽略`)
        continue
      }
      nextColumnIndex = columnIndex + 1

      // 跳列时补 ''，保证列下标和 Excel 一致
      while (cells.length < columnIndex) cells.push('')
      cells[columnIndex] = cellText(cell.inner, cell.attrs, sharedStrings, warn)
    }

    while (rows.length < rowIndex) rows.push([])
    rows[rowIndex] = cells
  }

  return rows
}

// ============================================================
// 入口
// ============================================================

/**
 * 读取 xlsx 里第一个 sheet 的全部行。
 *
 * 返回值的下标 + 1 = Excel 物理行号（缺失行是空数组）；每行长度 = 该行最大列号，
 * 缺失单元格为 ''。越界的共享字符串引用降级为空串，行/列号超过 Excel 上限的
 * 节点直接忽略——这些都写进 `warnings`（不传则不收集）。
 *
 * `meta` 是可选的输出参数：解析到 `workbookPr date1904` 时写回 `date1904 = true`。
 * Mac Excel 导出的 xlsx 用 1904 日期系统，序列号比 1900 系统少 1462 天，
 * 调用方换算日期时必须知道这一点。
 *
 * 结构性错误（不是 zip、缺 workbook.xml、XML 结构坏了）仍抛 Error，由调用方
 * 决定是否整份降级。
 */
export function readXlsxRows(
  bytes: Uint8Array,
  warnings?: string[],
  meta?: { date1904?: boolean },
): string[][] {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes)
  } catch (error) {
    throw new Error(t('warn.xlsx.notZip', { reason: errorMessage(error) }))
  }

  const workbookXml = readXml(files, WORKBOOK_PATH)
  if (workbookXml === null) {
    throw new Error(t('warn.xlsx.noWorkbook', { path: WORKBOOK_PATH }))
  }
  if (meta !== undefined) meta.date1904 = readDate1904(workbookXml)

  const sheetPath = resolveSheetPath(files, workbookXml)
  const sheetXml = readXml(files, sheetPath)
  if (sheetXml === null) {
    throw new Error(t('warn.xlsx.sheetUnreadable', { path: sheetPath }))
  }

  const sink = warnings ?? []
  let pushed = 0
  let suppressed = 0
  const warn: WarnFn = (message) => {
    if (pushed < MAX_WARNINGS) {
      sink.push(message)
      pushed += 1
    } else {
      suppressed += 1
    }
  }

  const sharedStrings = readSharedStrings(readXml(files, SHARED_STRINGS_PATH))
  const rows = parseSheet(sheetXml, sharedStrings, warn)

  if (suppressed > 0) sink.push(`xlsx 另有 ${suppressed} 处畸形单元格或行已忽略`)
  return rows
}

function readSharedStrings(xml: string | null): string[] {
  if (xml === null) return []
  const list: string[] = []
  for (const si of findElements(xml, 'si')) list.push(collectText(si.inner))
  return list
}

/** `xl/workbook.xml` 的 `<workbookPr date1904="1"/>` 是否开启 1904 日期系统 */
function readDate1904(workbookXml: string): boolean {
  const element = findElements(workbookXml, 'workbookPr').next()
  if (element.done) return false
  const value = element.value.attrs['date1904']?.trim().toLowerCase()
  return value === '1' || value === 'true'
}
