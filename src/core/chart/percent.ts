/**
 * 图例百分比。
 *
 * 各自 `Math.round` 会出现 95 + 1 + 5 = 101：同一张图上几块加起来超过整体，
 * 用户会以为金额算错了。这里用最大余数法：先向下取整，再把差额按小数部分
 * 从大到小补回去，保证总和正好 100。
 *
 * 纯函数，不碰 DOM。
 */

export function percentShares(values: number[]): number[] {
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0)
  if (total <= 0) return values.map(() => 0)

  const exact = values.map((value) => (Math.max(0, value) / total) * 100)
  const shares = exact.map((value) => Math.floor(value))
  let rest = 100 - shares.reduce((sum, value) => sum + value, 0)

  const order = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction)

  for (const item of order) {
    if (rest <= 0) break
    shares[item.index] = (shares[item.index] ?? 0) + 1
    rest -= 1
  }
  return shares
}
