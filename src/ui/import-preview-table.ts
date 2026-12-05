/**
 * 导入预览的表格模型：把解析器给的原始字段，收成用户能读懂的五列。
 *
 * 原始表头有十几列，直接横着铺出来既放不下也看不出对错；这里只认
 * 「时间 / 分类 / 交易对方 / 说明 / 金额」五列，其余列留给列映射。
 * 纯函数，不碰 DOM。
 */

import type { SourceId } from '../core/model/types'
import { t } from '../i18n/strings'

export type PreviewTone = 'default' | 'in' | 'out' | 'even'

export type PreviewRole = 'time' | 'category' | 'merchant' | 'desc' | 'amount' | 'raw'

export interface PreviewColumn {
  key: string
  label: string
  role: PreviewRole
}

export interface PreviewCell {
  text: string
  tone: PreviewTone
  tag?: boolean
  sub?: string
  title?: string
}

export interface PreviewTable {
  columns: PreviewColumn[]
  rows: PreviewCell[][]
}

export interface PreviewRecord {
  fields: Record<string, string>
}

interface RoleSpec {
  role: Exclude<PreviewRole, 'raw'>
  patterns: readonly RegExp[]
  exclude?: RegExp
}

const ROLE_SPECS: readonly RoleSpec[] = [
  {
    role: 'time',
    patterns: [/^交易创建时间$/, /^付款时间$/, /^支付时间$/, /^交易时间$/, /^交易日期$/, /^时间$/, /^日期$/],
  },
  {
    role: 'category',
    patterns: [/^交易分类$/, /^交易类型$/, /^类型$/, /^分类$/],
  },
  {
    role: 'merchant',
    patterns: [/^交易对方$/, /^商户名称$/, /^商户$/, /^对方户名$/, /^收款方$/, /^对方$/],
  },
  {
    role: 'desc',
    patterns: [/^商品说明$/, /^商品名称$/, /^商品$/, /^交易说明$/, /^说明$/, /^备注$/, /^摘要$/],
  },
  {
    role: 'amount',
    patterns: [
      /^金额(?:\(元\))?$/,
      /^交易金额(?:\(元\))?$/,
      /^实付金额(?:\(元\))?$/,
      /^订单金额(?:\(元\))?$/,
      /^发生额(?:\(元\))?$/,
      /金额/,
    ],
    exclude: /退款|服务费|优惠|余额|手续费|原价|积分/,
  },
]

const FLOW_PATTERNS: readonly RegExp[] = [/^收\/支$/, /^收支$/, /^资金方向$/, /^方向$/]

/** 全角括号、空格不影响认列 */
function normalizeHeader(key: string): string {
  return key.replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')')
}

function labelOf(role: Exclude<PreviewRole, 'raw'>, source: SourceId | null): string {
  if (role === 'time') return t('preview.col.timeName')
  if (role === 'category') {
    return source === 'generic' ? t('preview.col.typeName') : t('preview.col.category')
  }
  if (role === 'merchant') {
    return source === 'generic' ? t('preview.col.merchantName') : t('preview.col.counterparty')
  }
  if (role === 'desc') return t('preview.col.descName')
  return t('preview.col.amountName')
}

function findKey(
  keys: readonly string[],
  spec: RoleSpec,
  used: ReadonlySet<string>,
): string | null {
  for (const pattern of spec.patterns) {
    for (const key of keys) {
      const header = normalizeHeader(key)
      if (used.has(key) || header === '') continue
      if (spec.exclude?.test(header) === true) continue
      if (pattern.test(header)) return key
    }
  }
  return null
}

function findFlowKey(keys: readonly string[]): string | null {
  for (const pattern of FLOW_PATTERNS) {
    for (const key of keys) {
      if (pattern.test(normalizeHeader(key))) return key
    }
  }
  return null
}

function flowTone(text: string): PreviewTone {
  if (/不计收支|不计|转账|还款|理财|内部/.test(text)) return 'even'
  if (/收入|收款|入账|贷/.test(text)) return 'in'
  if (/支出|付款|出账|借/.test(text)) return 'out'
  return 'default'
}

function pad(value: string): string {
  return value.padStart(2, '0')
}

/** 时间列：支付宝/微信用一天内的时间，通用账单带上月日 */
function timeCell(
  raw: string,
  source: SourceId | null,
): PreviewCell {
  const value = raw.trim()
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(
    value,
  )
  if (match === null) {
    return { text: value, tone: 'default', title: value }
  }

  const month = pad(match[2] ?? '')
  const day = pad(match[3] ?? '')
  const shortClock = match[4] !== undefined ? `${pad(match[4])}:${match[5]}` : ''
  const fullClock = shortClock !== '' && match[6] !== undefined ? `${shortClock}:${match[6]}` : shortClock

  if (source === 'alipay' || source === 'wechat') {
    return { text: fullClock !== '' ? fullClock : `${month}-${day}`, tone: 'default', title: value }
  }
  return {
    text: shortClock !== '' ? `${month}-${day} ${shortClock}` : `${month}-${day}`,
    tone: 'default',
    title: value,
  }
}

/** 金额：保留两位、千分位；收支方向决定正负号，转账不硬猜方向 */
function amountCell(raw: string, flow: string): PreviewCell {
  const tone = flowTone(flow)
  if (tone === 'even') {
    return { text: '—', tone: 'even', sub: t('preview.excluded') }
  }

  const value = raw.trim()
  if (value === '') return { text: '—', tone: 'default' }

  const cleaned = value.replace(/[¥￥,\s]/g, '').replace(/元$/, '')
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    return { text: value, tone }
  }

  const negative = cleaned.startsWith('-')
  const absolute = negative ? cleaned.slice(1) : cleaned
  const [integer = '0', fraction = ''] = absolute.split('.')
  const cents = (fraction + '00').slice(0, 2)
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const sign = tone === 'in' ? '+' : tone === 'out' || negative ? '−' : ''

  return { text: `${sign}${grouped}.${cents}`, tone }
}

function cellOf(
  column: PreviewColumn,
  fields: Record<string, string>,
  flowKey: string | null,
  source: SourceId | null,
): PreviewCell {
  const raw = (fields[column.key] ?? '').trim()
  const flow = flowKey === null ? '' : (fields[flowKey] ?? '').trim()

  if (column.role === 'time') return timeCell(raw, source)
  if (column.role === 'amount') return amountCell(raw, flow)
  if (column.role === 'category') {
    return { text: raw, tone: flow === '' ? 'default' : flowTone(flow), tag: true }
  }
  if (column.role === 'merchant' || column.role === 'desc') {
    return { text: raw, tone: 'default', title: raw }
  }
  return { text: raw, tone: 'default', title: raw }
}

export function buildPreviewTable(
  rows: readonly PreviewRecord[],
  source: SourceId | null,
): PreviewTable {
  const first = rows[0]
  if (first === undefined) return { columns: [], rows: [] }

  const keys = Object.keys(first.fields)
  const used = new Set<string>()
  const columns: PreviewColumn[] = []

  for (const spec of ROLE_SPECS) {
    const key = findKey(keys, spec, used)
    if (key === null) continue
    used.add(key)
    columns.push({ key, label: labelOf(spec.role, source), role: spec.role })
  }

  for (const key of keys) {
    if (columns.length >= 5) break
    if (used.has(key) || key.trim() === '') continue
    used.add(key)
    columns.push({ key, label: key, role: 'raw' })
  }

  const flowKey = findFlowKey(keys)
  return {
    columns,
    rows: rows.map((row) =>
      columns.map((column) => cellOf(column, row.fields, flowKey, source)),
    ),
  }
}
