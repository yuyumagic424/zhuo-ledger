/**
 * 平台嗅探：给一段文件字节，问一圈解析器「这是你的单吗」，取最高分。
 *
 * 不能假定解析器都健壮：某个 parser 的 sniff 抛错只跳过它，整体不能挂。
 * 嗅探对任何字节都必须返回结果，认不出就返回 `{ parser: null }`。
 */

import type { ParseInput, Parser } from '../model/types'

export interface SniffResult {
  /** 认出来是哪个解析器；null 表示认不出（最高分 < 0.5） */
  parser: Parser | null
  /** 实际拿到的最高分，低于 0.5 也照实返回，方便调用方展示与排查 */
  confidence: number
}

/** 低于该分数视为认不出（见 docs/design.md 5.4） */
const MIN_CONFIDENCE = 0.5

/**
 * 逐个调用 parser.sniff，取最高分。
 *
 * - 分数相同取 `parsers` 里靠前的（顺序即优先级）
 * - 单个 parser 抛错 / 返回非有限数：跳过该 parser
 * - 最高分 < 0.5：`parser` 为 null，`confidence` 仍是那个最高分
 */
export function sniffSource(input: ParseInput, parsers: Parser[]): SniffResult {
  let best: Parser | null = null
  let bestScore = 0

  for (const parser of parsers) {
    const score = safeSniff(parser, input)
    if (score === null) continue
    // 严格大于：同分保留先遇到的那个
    if (best === null || score > bestScore) {
      best = parser
      bestScore = score
    }
  }

  if (best === null) return { parser: null, confidence: 0 }
  if (bestScore < MIN_CONFIDENCE) return { parser: null, confidence: bestScore }
  return { parser: best, confidence: bestScore }
}

/** 单个解析器的嗅探，任何异常（含 NaN / Infinity）都吞掉并返回 null */
function safeSniff(parser: Parser, input: ParseInput): number | null {
  try {
    const score = parser.sniff(input)
    return Number.isFinite(score) ? score : null
  } catch {
    return null
  }
}
