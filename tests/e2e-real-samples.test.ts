import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { createDefaultParsers } from '../src/core/ingest/index'
import { tierOf } from '../src/core/review/index'
import { importBytes } from '../src/core/pipeline/index'
import { MemoryRepo } from '../src/core/store/index'

/**
 * 真实账单端到端回归。
 *
 * `samples/` 在 .gitignore 里，CI 上没有样本时会整组跳过——
 * 这仍然比"零断言的 dump"有价值：本地每次跑都能验证真实数据没被改坏。
 */
const SAMPLE = 'samples/wechat-2026-11.xlsx'
const HAS_SAMPLE = existsSync(SAMPLE)

describe.skipIf(!HAS_SAMPLE)('真实微信账单 → 完整管线', () => {
  it('62 笔全部解析，关键判定符合预期', async () => {
    const bytes = new Uint8Array(readFileSync(SAMPLE))
    const repo = new MemoryRepo()
    const result = await importBytes(
      { fileName: 'wechat-2026-11.xlsx', bytes },
      repo,
      { parsers: createDefaultParsers() },
    )

    expect(result.stats.total).toBe(62)
    expect(result.failedRows).toEqual([])

    const byMerchant = (name: string) =>
      result.txns.find((txn) => txn.merchant === name)

    // 个人微信转账必须被判 transfer，不能算成收入或消费
    const personal = byMerchant('出门记得带雨伞')
    expect(personal?.flowType).toBe('transfer')

    // 鸩 -161：交易类型是「转账」，理由不能被支付方式「零钱通」带偏成理财申赎
    const zhen = byMerchant('鸩')
    expect(zhen?.flowType).toBe('transfer')
    const zhenDecision = result.decisions.find((d) => d.txnId === zhen?.id)
    expect(zhenDecision?.dropReason).not.toBe('wealth')

    // 拼多多现金红包是收入，不能分到「购物」
    const redpacket = result.txns.find((txn) =>
      txn.merchant.includes('领更多现金红包'),
    )
    expect(redpacket?.flowType).toBe('income')
    expect(redpacket?.categoryId).toBe('cat_income_redpacket')

    // 删除和合并不允许进绿色区
    for (const decision of result.decisions) {
      if (decision.action === 'drop' || decision.action === 'merge') {
        expect(tierOf(decision)).not.toBe('green')
      }
    }

    // P0-2 回归：成对退款的支出行与退款行都保留，净支出才是真实值。
    // 旧实现删掉 5 笔支出、留下 5 笔退款，净支出少算 181.77 元。
    const refundedExpenses = result.txns.filter(
      (txn) => txn.flowType === 'expense' && txn.sourceStatus === '已全额退款',
    )
    expect(refundedExpenses).toHaveLength(5)
    for (const txn of refundedExpenses) {
      const decision = result.decisions.find((item) => item.txnId === txn.id)
      expect(decision?.action).toBe('accept')
      expect(decision?.dropReason).toBeUndefined()
    }

    const accepted = new Set(
      result.decisions.filter((d) => d.action === 'accept').map((d) => d.txnId),
    )
    const spending = result.txns
      .filter((txn) => accepted.has(txn.id) && txn.flowType === 'expense')
      .reduce((sum, txn) => sum + txn.amountCents, 0)
    const refunded = result.txns
      .filter((txn) => accepted.has(txn.id) && txn.flowType === 'refund')
      .reduce((sum, txn) => sum + txn.amountCents, 0)
    expect(spending - refunded).toBe(90_549)
  })
})
