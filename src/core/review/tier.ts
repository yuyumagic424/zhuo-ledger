import type { Decision, ReviewTier } from '../model/types'

/**
 * 审核分档。纯函数，无 IO。
 *
 * 判定顺序即优先级，不可调换：
 * 1. conflict 为真 → red（与已入库数据硬冲突，最高优先）
 * 2. unknown → yellow（AI 拿不准）
 * 3. confidence < 0.75 → yellow（置信不足）
 * 4. merge → orange（合并会动金额，无论置信多高都必须看见）
 * 5. drop → orange（删除会丢数据，无论置信多高都必须看见）
 * 6. confidence >= 0.9 且无候选 → green（新增录入且无需展开对比）
 * 7. 其余 → yellow
 *
 * 注意：merge / drop 的判定在 green 之前，因此 drop/merge 永远不会变成 green。
 */
export function tierOf(d: Decision): ReviewTier {
  if (d.conflict) return 'red'
  if (d.action === 'unknown') return 'yellow'
  if (d.confidence < 0.75) return 'yellow'
  if (d.action === 'merge') return 'orange'
  if (d.action === 'drop') return 'orange'
  if (d.confidence >= 0.9 && !d.candidates?.length) return 'green'
  return 'yellow'
}
