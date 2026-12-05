/**
 * 增量导入里的「同一笔变了」（design §8.5）。
 *
 * 只看强 ID 命中的记录：L1 的 dedupKey 一样，说明是平台同一笔交易，
 * 差别只可能在金额、方向、状态。指纹候选不算——那是「疑似重复」，不是「同一笔」。
 *
 * 产出的 ChangeRecord 只记录，不改数据；应用由用户点。
 */

import { isRefundedStatus } from '../normalize/flow'
import { isWechatTransferReview, reviewedWechatTransferFlow } from '../review/wechat-transfer'

import type { ChangeKind, ChangeRecord, Entry, Txn } from '../model/types'

/**
 * 一笔最多产一条变更。
 *
 * 顺序不是「影响大小」而是「会不会丢账」：
 * 状态变成退款必须单独产 `status_changed`——金额同时变了也一样。旧实现
 * 金额优先，于是「退款且金额改了」只记 amount_changed，apply 走 updateEntry
 * 改写原支出，退款永远不会有冲销条目。
 */
function kindOf(entry: Entry, txn: Txn): ChangeKind | null {
  const wasRefunded = isRefundedStatus(entry.sourceStatus ?? '')
  const nowRefunded = isRefundedStatus(txn.sourceStatus ?? '')
  if (nowRefunded && !wasRefunded) return 'status_changed'

  if (entry.amountCents !== txn.amountCents) return 'amount_changed'
  if (entry.direction !== txn.direction) return 'direction_changed'
  if (
    (entry.flowType !== txn.flowType &&
      !(isWechatTransferReview(txn) && entry.flowType === reviewedWechatTransferFlow(txn))) ||
    (entry.sourceStatus ?? '') !== (txn.sourceStatus ?? '')
  ) {
    return 'status_changed'
  }
  return null
}

export function detectChanges(
  txns: Txn[],
  matched: Map<string, Entry>,
  batchId: string,
  now: string = new Date().toISOString(),
): ChangeRecord[] {
  const changes: ChangeRecord[] = []

  for (const txn of txns) {
    const entry = matched.get(txn.id)
    if (entry === undefined) continue

    const kind = kindOf(entry, txn)
    if (kind === null) continue

    changes.push({
      id: `chg_${batchId}_${txn.sourceRef.rowNo}`,
      entryId: entry.id,
      batchId,
      kind,
      before: {
        amountCents: entry.amountCents,
        direction: entry.direction,
        flowType: entry.flowType,
        sourceStatus: entry.sourceStatus ?? '',
        merchant: entry.merchant,
      },
      after: {
        amountCents: txn.amountCents,
        direction: txn.direction,
        flowType: txn.flowType,
        sourceStatus: txn.sourceStatus ?? '',
        merchant: txn.merchant,
        txnId: txn.id,
        fingerprint: txn.fingerprint,
        date: txn.date,
        occurredAt: txn.occurredAt,
      },
      detectedAt: now,
      state: 'detected',
    })
  }

  return changes
}
