import type { SubmitItem } from '../model/types'

/**
 * 提交闸门。纯函数，无 IO。
 *
 * 只看数据状态，不看 UI 状态：
 * - red    → 必须 state === 'confirmed'；skipped 无效（红色是硬冲突，跳过等于带着错误入库）
 * - yellow → state === 'confirmed' 或 skipped === true
 * - orange → 必须 state === 'confirmed'
 * - green  → 不需要确认（导入时就是 pending），撤销过的（reverted）除外。
 *            要求 green 先点一遍确认的话，全绿批次的提交按钮永远是灰的，
 *            而 footer 同时显示「0 笔待确认」。
 *
 * 「橙色区必须展开过」「绿色区必须滚到底」属于 UI 约束，是「把 state 改成 confirmed」
 * 那一次操作的前置条件，不进入核心判定。否则刷新页面丢 UI 状态，会导致数据都确认了却提交不了。
 */
export function canSubmit(items: SubmitItem[]): boolean {
  for (const item of items) {
    // green 不需要人工确认——这一档的定义就是「新增录入 + 分类高置信 + 无候选」。
    // 但撤销过的除外：reverted 是明确回收的决策，必须重新确认才能提交，
    // 否则全绿批次会绕过一次撤销。
    if (item.tier === 'green' && item.state !== 'reverted') continue

    if (item.tier === 'yellow') {
      // yellow 允许显式跳过，其余状态一律要求 confirmed
      if (item.state !== 'confirmed' && item.skipped !== true) return false
      continue
    }

    // red / orange：必须 confirmed
    // red 的 skipped 不构成豁免：「跳过」等于带着硬冲突入库
    if (item.state !== 'confirmed') return false
  }

  return true
}
