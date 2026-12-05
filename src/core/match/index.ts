/**
 * 去重匹配模块。
 *
 * 三级：强 ID → 指纹 → 同源模糊。纯逻辑，无 IO、无 obsidian 依赖。
 */

export { merchantSimilarity } from './similarity'
export { matchTxns } from './match'
export type { MatchOptions, MatchCandidate, MatchOutcome } from './match'
