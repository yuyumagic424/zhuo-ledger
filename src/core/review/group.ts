import type { Decision, IssueGroup } from '../model/types'

import { tierOf } from './tier'

/**
 * 黄色区分组。纯函数，无 IO。
 *
 * 只有 yellow 档的 Decision 才可能带分组；red / orange / green 一律返回 null。
 * yellow 且没有 issueGroup（规则归不了类，需问 AI）时返回 null。
 */
export function groupOf(d: Decision): IssueGroup | null {
  if (tierOf(d) !== 'yellow') return null
  return d.issueGroup ?? null
}
