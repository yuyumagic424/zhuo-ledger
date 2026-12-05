/**
 * 归一化层自己的类型。
 *
 * 契约类型（SourceId / Direction / FlowType / DropReason …）一律从
 * `src/core/model/types.ts` 取，这里只补 model 里没有的入参结构。
 */

import type { Direction, SourceId } from '../model/types'

/**
 * 指纹输入。
 *
 * 对应 `docs/design.md` 第 6 节的公式：
 * `sha1(`${source}|${accountId}|${occurredAt.slice(0,16)}|${amountCents}|${direction}|${merchantKey}`)`
 *
 * `payMethod` 不参与指纹计算，保留只是为了调用方透传。
 */
export interface FingerprintInput {
  source: SourceId
  accountId: string
  /** 交易发生时间，ISO 8601；计算时截到分钟 */
  occurredAt: string
  /** 金额（分），计算时取绝对值整数 */
  amountCents: number
  direction: Direction
  /** 归一化后的商户名；计算时去掉所有空白 */
  merchantKey: string
  payMethod?: string
}
