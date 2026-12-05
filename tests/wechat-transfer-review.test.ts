import { describe, expect, it } from 'vitest'
import { WechatParser } from '../src/core/ingest/wechat'
import { importBytes } from '../src/core/pipeline/import'
import { commitDecisions } from '../src/core/pipeline/commit'
import { chooseWechatTransfer } from '../src/core/review/wechat-transfer'
import { MemoryRepo } from '../src/core/store/index'

const csv = [
  '微信支付账单明细',
  '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
  '2026-01-01 10:00:00,转账,测试对方甲,,支出,2000,零钱,对方已收钱,transfer-1,/,/',
  '2026-01-02 10:00:00,转账,测试商家甲,,支出,10,零钱,对方已收钱,transfer-2,/,/',
  '2026-01-03 10:00:00,转账,测试对方乙,,收入,800,零钱,已存入零钱,transfer-3,/,/',
  '2026-01-04 10:00:00,转账,测试对方乙,,收入,800,零钱,已存入零钱,transfer-4,/,/',
  '2026-01-05 10:00:00,转账,测试商家乙,,支出,100,零钱,对方员工已收钱,transfer-5,/,/',
  '2026-01-06 10:00:00,转账,测试对方乙,,收入,800,零钱,已存入零钱,transfer-6,/,/',
  '2026-01-07 10:00:00,零钱充值,测试银行,,/,100,零钱,充值完成,recharge-1,/,/',
  '2026-01-08 10:00:00,转账,测试对方丙,,支出,100,零钱,交易关闭,closed-1,/,/',
].join('\n')

const input = { fileName: 'wechat-test.csv', bytes: new TextEncoder().encode(csv) }
const parsers = [new WechatParser()]

describe('ordinary WeChat transfer review', () => {
  it('leaves transfers pending, records only the two chosen expenses, and does not duplicate them', async () => {
    const repo = new MemoryRepo()
    const first = await importBytes(input, repo, { parsers })
    expect(first.stats).toMatchObject({ parsed: 8, unknown: 6, drop: 2 })
    const transfers = first.decisions.filter((row) => row.issueGroup === 'wechat_transfer')
    expect(transfers).toHaveLength(6)
    expect(transfers.map((row) => row.action)).toEqual(Array(6).fill('unknown'))
    const unreviewed = transfers.map((row) => ({ ...row, action: 'accept' as const, state: 'confirmed' as const }))
    expect(await commitDecisions(first.txns, unreviewed, repo)).toMatchObject({ added: 0 })

    for (const [index, row] of transfers.entries()) {
      const accept = index === 1 || index === 4
      chooseWechatTransfer(row, accept ? 'accept' : 'drop')
      const txn = first.txns.find((t) => t.id === row.txnId)
      if (accept && txn) txn.categoryId = 'teaching'
    }
    expect(await commitDecisions(first.txns, first.decisions, repo)).toMatchObject({ added: 2 })
    const entries = await repo.listEntries()
    expect(entries.map((row) => row.flowType)).toEqual(['expense', 'expense'])
    expect(entries.map((row) => row.categoryId)).toEqual(['teaching', 'teaching'])
    expect(entries.reduce((n, row) => n + row.amountCents, 0)).toBe(11000)
    expect(await commitDecisions(first.txns, first.decisions, repo)).toMatchObject({ added: 0 })

    const again = await importBytes(input, repo, { parsers })
    expect(again.changes ?? []).toHaveLength(0)
    expect(again.decisions.filter((row) => row.dropReason === 'duplicate')).toHaveLength(2)
    expect(await commitDecisions(again.txns, again.decisions, repo)).toMatchObject({ added: 0 })
  })
})
