/**
 * 规则分类模块。
 *
 * 纯函数，无 IO：用户规则 > 内置商户词典 > 兜底「其他」。
 * 分类只是建议，写库永远走确定性代码。
 */

export { BUILTIN_CATEGORIES, getCategoryById, getChildCategories } from './builtin-categories'
export { MERCHANT_DICT } from './dict'
export type { MerchantDictEntry } from './dict'
export { matchRule } from './rules'
export { classifyTransaction } from './classify'
export type { ClassifyResult } from './classify'
