import type { RefundPair } from './pair'
import type { Repo } from '../model/types'

/**
 * 把配对结果写回条目。
 *
 * 只写 `refundOf`，不动金额：统计口径仍然是「退款冲减总支出」，
 * 配对只是补归属，方便详情页和异常检测引用原消费。
 */
export async function applyRefundPairs(repo: Repo, pairs: RefundPair[]): Promise<number> {
  let applied = 0
  for (const pair of pairs) {
    const current = await repo.getEntry(pair.refundId)
    if (current === null) continue
    if (current.refundOf === pair.expenseId) continue
    await repo.updateEntry(pair.refundId, { refundOf: pair.expenseId })
    applied += 1
  }
  return applied
}
