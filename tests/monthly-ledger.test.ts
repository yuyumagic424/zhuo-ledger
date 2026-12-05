import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

import { toMarkdown } from '../src/core/export'
import { totalsOf } from '../src/core/export/format'
import { createDefaultParsers } from '../src/core/ingest'
import { commitDecisions, importBytes } from '../src/core/pipeline'
import { JsonlRepo } from '../src/core/store/jsonl-repo'
import { NodeFilePort } from './helpers/node-file-port'

const alipay = [
  '支付宝交易明细',
  '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注,',
  '2026-11-10 11:00:00,餐饮美食,示例商户,/,午餐,支出,24.00,账户余额,交易成功,202611100000000001,,,',
].join('\n')
const wechat = [
  '微信支付账单明细',
  '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
  '2026-11-10 12:00:00,商户消费,拼多多,纸巾,支出,60.00,零钱,已全额退款,420000000000100001,,',
  '2026-11-10 12:05:00,拼多多平台商户-退款,拼多多,纸巾,收入,60.00,零钱,已退款,420000000000100002,,',
  '2026-11-12 08:00:00,转账,示例对象,转账备注:微信转账,支出,100.00,零钱,对方已收钱,420000000000100003,,',
].join('\n')

it('imports two local files, confirms, reopens, deduplicates, and exports the month', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-finance-month-'))
  const reopen = () => new JsonlRepo(root, new NodeFilePort())
  const inputs = [
    { fileName: '支付宝交易明细.csv', bytes: new TextEncoder().encode(alipay) },
    { fileName: '微信支付账单.csv', bytes: new TextEncoder().encode(wechat) },
  ]
  const review = async (repo: JsonlRepo, input: (typeof inputs)[number]) => {
    const preview = await importBytes(input, repo, { parsers: createDefaultParsers() })
    expect(preview.failedRows).toEqual([])
    const confirmed = preview.decisions.map((decision) => ({
      ...decision,
      state: 'confirmed' as const,
    }))
    return { preview, result: await commitDecisions(preview.txns, confirmed, repo) }
  }

  try {
    const repo = reopen()
    expect((await review(repo, inputs[0]!)).result.added).toBe(1)
    const wx = await review(repo, inputs[1]!)
    expect(wx.preview.txns.map((txn) => txn.flowType).sort()).toEqual(['expense', 'refund', 'transfer'])

    const reopened = reopen()
    const entries = await reopened.listEntries()
    expect(entries.filter((entry) => entry.flowType === 'refund')).toHaveLength(1)
    expect(totalsOf(entries)).toMatchObject({ expense: 8400, refund: 6000, income: 0, net: 2400 })
    const month = toMarkdown(entries, { monthFiles: true }).get('账单/2026-11.md')
    expect(month).toContain('净支出：24.00')

    for (const input of inputs) expect((await review(reopened, input)).result.added).toBe(0)
    expect(toMarkdown(await reopen().listEntries(), { monthFiles: true }).get('账单/2026-11.md')).toBe(month)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
