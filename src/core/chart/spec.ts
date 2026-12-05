/**
 * 解析模型给的图表指令（`ChartSpec`）。
 *
 * 这个模块的合同只有一条：**永不抛错**。
 * 模型会吐半截 JSON、带 markdown 围栏的 JSON、把 limit 写成字符串、
 * 甚至在 spec 里塞一整个假数据集。任何一种都不能让对话面板崩掉——
 * 解析失败就返回 null，上层降级成纯文字。
 */

import type { ChartKind, ChartSpec } from './types'

/** 白名单，封闭集合。模型给的 kind 不在这里一律丢弃 */
export const CHART_KINDS = ['categories', 'months', 'merchants', 'flow'] as const

const KIND_SET: ReadonlySet<string> = new Set(CHART_KINDS)

/** 一条图最多 12 个点：再多横轴标签会糊成一片 */
const MAX_LIMIT = 12
const MIN_LIMIT = 1

/** 标题上限：防止模型把整段话塞进 title */
const MAX_TITLE = 40

function isChartKind(value: unknown): value is ChartKind {
  return typeof value === 'string' && KIND_SET.has(value)
}

/** 剥掉模型误带的 ```json 围栏 */
function stripFence(raw: string): string {
  const text = raw.trim()
  if (!text.startsWith('```')) return text

  const firstBreak = text.indexOf('\n')
  if (firstBreak === -1) return text

  const body = text.slice(firstBreak + 1)
  const close = body.lastIndexOf('```')
  return (close === -1 ? body : body.slice(0, close)).trim()
}

function clampLimit(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const rounded = Math.trunc(value)
  return Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, rounded))
}

/**
 * 文本 → spec。失败返回 null，永远不抛。
 *
 * 只取 `kind` / `limit` / `title` 三个字段，其余一概忽略——
 * 模型就算写了 `data: [...]` 也进不来，图上的数字只能来自账本。
 */
export function parseChartSpec(raw: string): ChartSpec | null {
  if (typeof raw !== 'string') return null

  const text = stripFence(raw)
  if (text === '') return null

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }

  // 数组、null、字符串都是合法的 JSON，但都不是 spec
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null

  const record = parsed as Record<string, unknown>
  if (!isChartKind(record.kind)) return null

  const spec: ChartSpec = { kind: record.kind }

  const limit = clampLimit(record.limit)
  if (limit !== undefined) spec.limit = limit

  if (typeof record.title === 'string') {
    const title = record.title.trim()
    if (title !== '') spec.title = title.slice(0, MAX_TITLE)
  }

  return spec
}
