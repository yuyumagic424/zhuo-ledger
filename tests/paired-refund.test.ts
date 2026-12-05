/**
 * 微信成对退款（P0-2）。
 *
 * 真实账单里一笔全额退款会导出两行：支出行（`当前状态 = 已全额退款`）
 * 和退款行（`收/支 = 收入`）。旧逻辑删支出、留退款，净支出被扣两次——
 * 真实样本 62 笔里差了 181.77 元。
 */

import { describe, expect, it } from 'vitest'

import { importRecords } from '../src/core/pipeline'
import { MemoryRepo } from '../src/core/store/memory-repo'

import type { RawRecord } from '../src/core/model/types'

function raw(rowNo: number, fields: Record<string, string>): RawRecord {
  return { batchId: 'batch', rowNo, fields, rawText: '' }
}

function wechatRow(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    交易时间: '2026-11-10 12:00:00',
    交易类型: '商户消费',
    交易对方: '拼多多',
    商品: '纸巾',
    '收/支': '支出',
    '金额(元)': '50.00',
    支付方式: '零钱',
    当前状态: '已全额退款',
    交易单号: '1001',
    商户单号: '',
    备注: '',
    ...overrides,
  }
}

async function run(records: RawRecord[]) {
  const repo = new MemoryRepo()
  return importRecords(
    { source: 'wechat', fileName: '微信支付账单.csv', records },
    repo,
    { parsers: [] },
  )
}

describe('成对退款', () => {
  it('支出行与退款行同时存在时，支出行不删', async () => {
    const result = await run([
      raw(1, wechatRow()),
      raw(
        2,
        wechatRow({
          交易类型: '拼多多平台商户-退款',
          '收/支': '收入',
          交易单号: '1002',
        }),
      ),
    ])

    expect(result.txns.map((txn) => txn.flowType).sort()).toEqual(['expense', 'refund'])

    const expense = result.txns.find((txn) => txn.flowType === 'expense')
    const refund = result.txns.find((txn) => txn.flowType === 'refund')
    expect(refund).toBeDefined()

    const expenseDecision = result.decisions.find((decision) => decision.txnId === expense?.id)
    const refundDecision = result.decisions.find((decision) => decision.txnId === refund?.id)

    expect(expenseDecision?.action).toBe('accept')
    expect(expenseDecision?.dropReason).toBeUndefined()
    expect(refundDecision?.action).toBe('accept')

    // 两行都进账，净额为 0
    const net =
      result.txns.reduce(
        (sum, txn) => sum + (txn.flowType === 'expense' ? txn.amountCents : 0),
        0,
      ) -
      result.txns.reduce(
        (sum, txn) => sum + (txn.flowType === 'refund' ? txn.amountCents : 0),
        0,
      )
    expect(net).toBe(0)
  })

  it('只有支出行时保留原付款，不猜退款日期', async () => {
    const result = await run([raw(1, wechatRow())])
    const expense = result.txns[0]
    const decision = result.decisions.find((item) => item.txnId === expense?.id)
    expect(decision?.action).toBe('accept')
    expect(decision?.dropReason).toBeUndefined()
  })

  it('同商户不同金额且无付款关联时待核对', async () => {
    const result = await run([
      raw(1, wechatRow()),
      raw(
        2,
        wechatRow({
          交易类型: '拼多多平台商户-退款',
          '收/支': '收入',
          '金额(元)': '30.00',
          交易单号: '1003',
        }),
      ),
    ])
    const expense = result.txns.find((txn) => txn.flowType === 'expense')
    const decision = result.decisions.find((item) => item.txnId === expense?.id)
    expect(decision?.action).toBe('accept')
    const unmatched = result.txns.find((txn) => txn.flowType === 'refund')
    expect(result.decisions.find((d) => d.txnId === unmatched?.id)).toMatchObject({ action: 'unknown', issueGroup: 'refund_unpaired' })
    expect(decision?.dropReason).toBeUndefined()
  })

  it('不同商户不配对', async () => {
    const result = await run([
      raw(1, wechatRow()),
      raw(
        2,
        wechatRow({
          交易对方: '淘宝',
          '收/支': '收入',
          交易类型: '淘宝退款',
          交易单号: '1004',
        }),
      ),
    ])
    const expense = result.txns.find((txn) => txn.merchant === '拼多多')
    const decision = result.decisions.find((item) => item.txnId === expense?.id)
    expect(decision?.action).toBe('accept')
    const unmatched = result.txns.find((txn) => txn.flowType === 'refund')
    expect(result.decisions.find((d) => d.txnId === unmatched?.id)).toMatchObject({ action: 'unknown', issueGroup: 'refund_unpaired' })
  })
})
