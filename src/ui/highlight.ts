/**
 * 下拉里把命中的字标出来。
 *
 * 只算区间、不碰 DOM：`appendHighlighted` 拿到区间再拼 mark，
 * 这里就能在 Node 下把「哪些字该亮」测清楚。
 */

export interface HighlightRange {
  /** 起点下标，含 */
  start: number
  /** 终点下标，不含 */
  end: number
}

/**
 * 不区分大小写找出所有命中，区间互不重叠。
 *
 * 空关键词返回空数组——搜索框没输入时不该全亮。
 */
export function highlightRanges(text: string, needle: string): HighlightRange[] {
  // 用户可能从别处粘进来带空格的词，先裁掉，否则永远命不中
  const key = needle.trim().toLowerCase()
  if (key === '') return []

  const haystack = text.toLowerCase()
  const ranges: HighlightRange[] = []

  let from = 0
  while (from <= haystack.length - key.length) {
    const at = haystack.indexOf(key, from)
    if (at === -1) break
    ranges.push({ start: at, end: at + key.length })
    // 从命中末尾继续，避免把同一个位置重复标两次
    from = at + key.length
  }

  return ranges
}
