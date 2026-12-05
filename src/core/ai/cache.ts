/**
 * AI 分类结果的本地缓存。
 *
 * 存在的理由很简单：同一个「天豪」在一年账单里出现 11 次，在第二年账单里还会出现。
 * 每次都花钱重新问一遍是纯浪费。缓存键是 `flowType + merchantKey`——
 * 同一商户名在「支出」和「退款」下是两回事，不能互相顶替。
 *
 * 格式是 JSONL，一行一条：坏一行只损失一条缓存，不会整份读不出来。
 */

import type { FlowType } from '../model/types'
import type { AiSuggestion } from './types'

const FLOW_TYPES: readonly FlowType[] = ['expense', 'income', 'refund', 'transfer']

/**
 * 缓存版本：分类树或提示词语义变化时 +1，旧缓存自动失效。
 *
 * v1 没有版本号，弃权（categoryId === null）也被写进去，结果是「新增分类对
 * 老商户永不生效」。现在键里带版本、弃权不落缓存，升到 2 存的是干净数据。
 */
const CACHE_VERSION = 2

/** 缓存键：版本 + 流类型 + 商户名，用 NUL 分隔避免拼接歧义 */
export function suggestionKey(flowType: string, merchantKey: string): string {
  return `v${CACHE_VERSION}\u0000${flowType}\u0000${merchantKey}`
}

export function serializeSuggestions(suggestions: AiSuggestion[]): string {
  // 弃权不落缓存：模型说「不知道」不是结论，下次有分类树更新时应该重新问
  return suggestions
    .filter((item) => item.categoryId !== null)
    .map((item) => JSON.stringify(item))
    .join('\n')
}

/** 校验一条记录是否具备渲染所需的全部字段 */
function isSuggestion(value: unknown): value is AiSuggestion {
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>

  if (typeof record.merchantKey !== 'string' || record.merchantKey === '') return false
  if (typeof record.flowType !== 'string') return false
  if (!FLOW_TYPES.includes(record.flowType as FlowType)) return false
  if (typeof record.confidence !== 'number' || !Number.isFinite(record.confidence)) return false
  if (typeof record.model !== 'string') return false
  if (typeof record.createdAt !== 'string') return false

  // categoryId 必须显式存在：string 或 null，缺字段是旧版记录，不能当弃权用
  const categoryId = record.categoryId
  if (categoryId !== null && typeof categoryId !== 'string') return false
  if (typeof categoryId === 'string' && categoryId === '') return false

  if (record.subCategoryId !== undefined && typeof record.subCategoryId !== 'string') return false

  return true
}

/** JSONL 文本 → 建议列表；坏行跳过，不抛错 */
export function parseSuggestionCache(text: string): AiSuggestion[] {
  if (typeof text !== 'string' || text.trim() === '') return []

  const out: AiSuggestion[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue

    let value: unknown
    try {
      value = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (isSuggestion(value)) out.push(value)
  }
  return out
}
