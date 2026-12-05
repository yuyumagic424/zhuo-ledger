import type { Decision, FlowType, Txn } from '../model/types'
import { resolveFlowType } from '../normalize/flow'

export function isWechatTransferReview(txn: Txn): boolean {
  return txn.sourceRef.source === 'wechat' &&
    txn.flowType === 'transfer' &&
    txn.tradeType?.trim() === '转账' &&
    resolveFlowType('', txn.sourceStatus ?? '').dropReason === undefined &&
    !txn.sourceStatus?.includes('退款')
}

export function reviewedWechatTransferFlow(txn: Txn): Extract<FlowType, 'expense' | 'income'> {
  return txn.direction === 'out' ? 'expense' : 'income'
}

export function chooseWechatTransfer(decision: Decision, action: 'accept' | 'drop' | 'unknown'): void {
  if (decision.issueGroup !== 'wechat_transfer') return
  decision.action = action
  decision.state = action === 'unknown' ? 'pending' : 'confirmed'
  decision.origin = 'user'
  decision.locked = action !== 'unknown'
  decision.confidence = action === 'unknown' ? 0.5 : 1
}
