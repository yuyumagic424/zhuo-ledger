/**
 * 账单按月折叠的纯状态。
 *
 * 为什么单独拿出来：折叠是「哪些月份收起了」这一份集合，既要在渲染时读，
 * 又要在「全部展开 / 全部收起」时整批改，还要能从本地存储里恢复。
 * 这些判断和 DOM 无关，放在这里就能在 Node 下直接测。
 */

/** 一份折叠集合，顺序无所谓，重复会在写回前被清掉 */
export function toggleMonth(collapsed: readonly string[], key: string): string[] {
  return collapsed.includes(key)
    ? collapsed.filter((month) => month !== key)
    : [...collapsed, key]
}

/** 「全部收起」传 true，返回所有月份；「全部展开」传 false，返回空 */
export function setAllCollapsed(months: readonly string[], collapsed: boolean): string[] {
  return collapsed ? [...months] : []
}

/** 没有月份时算全展开：列表是空的，就不该出现「收起」这种操作 */
export function allExpanded(months: readonly string[], collapsed: readonly string[]): boolean {
  return months.every((month) => !collapsed.includes(month))
}

/** 至少有一个月份，且每个都收起了 */
export function allCollapsed(months: readonly string[], collapsed: readonly string[]): boolean {
  return months.length > 0 && months.every((month) => collapsed.includes(month))
}

/**
 * 从本地存储读回来的东西不可信：可能是上个版本留下的月份、可能被手改坏。
 * 只保留当前账本真有的月份，顺手去重。
 */
export function parseCollapsed(raw: string | null, months: readonly string[]): string[] {
  if (raw === null) return []

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []

  const known = new Set(months)
  const kept: string[] = []
  for (const item of parsed) {
    // 数组里混了数字或 null 时只丢那一项，不整份作废
    if (typeof item !== 'string' || !known.has(item) || kept.includes(item)) continue
    kept.push(item)
  }
  return kept
}

/** 写进本地存储之前去重；顺序保持，方便调试时肉眼比对 */
export function serializeCollapsed(collapsed: readonly string[]): string {
  return JSON.stringify([...new Set(collapsed)])
}
