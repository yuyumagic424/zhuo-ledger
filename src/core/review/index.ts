/**
 * 审核分档模块。
 *
 * 纯函数，无 IO。分档结果只是 UI 建议，不写库；写库永远走确定性代码。
 */

export { tierOf } from './tier'
export { groupOf } from './group'
export { groupByMerchant } from './merchant-groups'
export type { MerchantGroup } from './merchant-groups'
export { canSubmit } from './gate'
