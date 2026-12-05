/**
 * 用户规则匹配。纯函数，无 IO。
 *
 * 命中顺序：enabled → priority 降序 → 同 priority 按 id 升序，返回第一条命中的规则。
 */

import type { Rule, RuleScope, Txn } from '../model/types'

/** keyword / regex 的匹配文本：merchant + description + note。 */
function searchableText(txn: Txn): string {
  return [txn.merchant, txn.description, txn.note]
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join(' ')
}

/** 用户规则正则的编译缓存：同一条规则会被每笔 txn 用到，不能每次 new RegExp */
const REGEX_CACHE = new Map<string, RegExp | null>()

/** pattern 长度上限：再长基本不是人写的规则，直接不编译 */
const MAX_REGEX_LENGTH = 200

/**
 * 典型的灾难性回溯写法：`(a+)+`、`(a*)*` 这类嵌套量词。
 * JS 的正则没有超时机制，这种 pattern 遇到长文本会把整个插件卡死，只能拒编译。
 */
const NESTED_QUANTIFIER = /\([^()]*[+*][^()]*\)[+*]/

function regexOf(pattern: string): RegExp | null {
  const cached = REGEX_CACHE.get(pattern)
  if (cached !== undefined) return cached

  let compiled: RegExp | null = null
  if (pattern.length <= MAX_REGEX_LENGTH && !NESTED_QUANTIFIER.test(pattern)) {
    try {
      compiled = new RegExp(pattern)
    } catch {
      compiled = null
    }
  }
  REGEX_CACHE.set(pattern, compiled)
  return compiled
}

function scopeMatches(scope: RuleScope, txn: Txn, text: string): boolean {
  switch (scope.type) {
    // merchantKey 已归一化为小写，规则值同样小写后比较
    case 'merchant':
      return txn.merchantKey.toLowerCase().includes(scope.value.toLowerCase())

    case 'keyword':
      return text.includes(scope.value)

    // 正则非法 / 过长 / 嵌套量词时跳过该规则，绝不抛错，也绝不把主线程卡住
    case 'regex':
      return regexOf(scope.value)?.test(text) ?? false

    // 金额区间为闭区间，边界值算命中
    case 'amount': {
      if (scope.minCents !== undefined && txn.amountCents < scope.minCents) return false
      if (scope.maxCents !== undefined && txn.amountCents > scope.maxCents) return false
      return true
    }

    default:
      return false
  }
}

export function matchRule(txn: Txn, rules: Rule[]): Rule | null {
  const ordered = rules
    .filter((rule) => rule.enabled)
    .sort((a, b) => {
      if (a.priority !== b.priority) return b.priority - a.priority
      if (a.id === b.id) return 0
      return a.id < b.id ? -1 : 1
    })

  const text = searchableText(txn)
  for (const rule of ordered) {
    if (scopeMatches(rule.scope, txn, text)) return rule
  }
  return null
}
