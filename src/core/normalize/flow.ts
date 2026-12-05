/**
 * 收/支 + 交易状态 → flowType（+ 建议的 dropReason）。
 *
 * 注意：dropReason 只是**建议**，最终删不删由 review 环节决定，
 * 归一化层不落地任何决策。
 */

import type { DropReason, FlowType } from '../model/types'
import { toHalfWidth } from './text'

export interface FlowTypeResult {
  flowType: FlowType
  /** 建议的删除理由；没有把握时省略该键 */
  dropReason?: DropReason
}

/**
 * 表示「这笔钱退回来了」的状态关键词。
 *
 * 不能只用「退款」两个字：「退款关闭」「退款中」都不代表钱真的到账，
 * 混进来会把未完成的退款当成已发生的冲销。
 */
const REFUND_STATUS_KEYWORDS: readonly string[] = ['退款成功', '已全额退款', '已退款']

function isRefundStatus(status: string): boolean {
  return REFUND_STATUS_KEYWORDS.some((keyword) => status.includes(keyword))
}

/**
 * 平台状态文本是否表示「钱已经退回来了」。
 *
 * 变更检测要判「状态从交易成功变成已退款」，但 `resolveFlowType` 只对
 * `收入 + 退款状态` 给 refund：微信的支出行即使标了「已全额退款」，
 * flowType 仍是 expense。只看 flowType 会漏掉这种变更，所以导出这个判定。
 */
export function isRefundedStatus(status: string): boolean {
  return isRefundStatus(typeof status === 'string' ? status.trim() : '')
}

/**
 * 判定流向。
 *
 * - `收入` → income
 * - `支出` → expense
 * - `收入` + 退款状态 → refund（退款入账，冲销原支出，**不**建议删除）
 * - `不计收支` / `/` / 空 / 其他 → transfer（不参与收支统计的安全兜底）
 *
 * 状态命中「关闭」「等待付款」→ closed；
 * 「已全额退款」「退款成功」→ refunded；
 * 「支付失败」→ invalid。
 * 多个状态同时命中时按 closed → refunded → invalid 的优先级取第一个。
 *
 * 退款为什么分方向：`支出 + 退款成功` 是原消费被退款，应该删掉整笔；
 * `收入 + 退款成功` 是钱已经退回来的入账，删掉它会让原支出变成净支出，
 * 统计反而偏高。前者 drop，后者 flowType='refund' 留着配平。
 */
export function resolveFlowType(shouZhi: string, status: string): FlowTypeResult {
  const flowRaw = typeof shouZhi === 'string' ? toHalfWidth(shouZhi).trim() : ''
  const statusText = typeof status === 'string' ? status.trim() : ''

  // 状态判死优先于退款方向：状态同时含「退款」和「关闭/失败」时，
  // 这笔钱根本没真正退回（交易关了 / 支付失败），不能当有效退款冲销支出。
  // 设计 §5.2 的多状态优先级是 closed → refunded → invalid。
  if (statusText.includes('关闭') || statusText.includes('等待付款')) {
    return { flowType: flowRaw === '收入' ? 'income' : flowRaw === '支出' ? 'expense' : 'transfer', dropReason: 'closed' }
  }
  // 只认「支付失败」会漏掉支付宝的「还款失败」「转账失败」：真实账单里
  // 失败的还款和成功的还款金额一模一样，漏判就是凭空多出几笔 523 元的流水。
  // 任何「失败」都代表钱没动，统一按无效处理。
  if (statusText.includes('失败')) {
    return { flowType: flowRaw === '收入' ? 'income' : flowRaw === '支出' ? 'expense' : 'transfer', dropReason: 'invalid' }
  }
  if (flowRaw !== '收入' && isRefundStatus(statusText)) {
    return { flowType: flowRaw === '支出' ? 'expense' : 'transfer', dropReason: 'refunded' }
  }

  // 收入方向的退款入账：保留，冲销支出；不挂 dropReason
  if (flowRaw === '收入' && isRefundStatus(statusText)) {
    return { flowType: 'refund' }
  }

  let flowType: FlowType
  if (flowRaw === '收入') {
    flowType = 'income'
  } else if (flowRaw === '支出') {
    flowType = 'expense'
  } else {
    // 不计收支 / 斜杠 / 空 / 认不出的值
    flowType = 'transfer'
  }

  return { flowType }
}
