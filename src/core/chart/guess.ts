/**
 * 问题 → 该配哪张图。
 *
 * 兜底用：模型不一定会乖乖输出 `chart` 块，而用户问「钱花哪了」却只拿到
 * 一段文字，是最常见的失望。这里按问题里的词猜一张。
 *
 * 猜不准就返回 null——**宁可不画**。猜错比不画更糟：用户会以为图回答了问题。
 */

import type { ChartKind } from './types'

interface Rule {
  kind: ChartKind
  pattern: RegExp
}

/**
 * 顺序即优先级。
 *
 * 「和上个月比，哪一类涨得最多」同时命中「月比」和「哪类」，
 * 问的是变化，趋势图比分类占比更能回答，所以 months 排在前面。
 */
const RULES: readonly Rule[] = [
  { kind: 'months', pattern: /走势|趋势|按月|每月|环比|月比|涨了|跌了|变化/ },
  { kind: 'merchants', pattern: /商户|哪家|花给谁|店铺|店里/ },
  { kind: 'flow', pattern: /收支|结余|存下|收入|亏|赚/ },
  { kind: 'categories', pattern: /分类|花在|花哪|都花|哪类|哪一类|类目/ },
]

export function guessChartKind(question: string): ChartKind | null {
  if (typeof question !== 'string') return null
  const text = question.trim()
  if (text === '') return null

  for (const rule of RULES) {
    if (rule.pattern.test(text)) return rule.kind
  }
  return null
}
