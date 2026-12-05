/**
 * 管线测试：文件字节 → 归一化 → 去重 → 分类 → Decision → 写库。
 *
 * PARSERS 里只注入 AlipayParser，**不调 createDefaultParsers()**——微信解析器正在被
 * 重写，本文件的红绿不应该跟着它走。唯一例外是「鸩」精确复现：那个用例局部注入
 * WechatParser，因为它要验证的正是微信「交易类型」的判定。
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { strToU8 } from 'fflate'
import { describe, expect, it, vi } from 'vitest'

import { AlipayParser } from '../src/core/ingest/alipay'
import { sniffSource } from '../src/core/ingest/sniff'
import { WechatParser } from '../src/core/ingest/wechat'
import { commitDecisions } from '../src/core/pipeline/commit'
import { importBytes, rawToTxn } from '../src/core/pipeline'
import { tierOf } from '../src/core/review'
import { MemoryRepo } from '../src/core/store/memory-repo'

import type { ImportResult } from '../src/core/pipeline'
import type { Entry, ParseInput, Parser, RawRecord, SourceId, Txn } from '../src/core/model/types'

// ============================================================
// 固定装置
// ============================================================

const BATCH_ID = 'batch-test-001'
const NOW = '2026-03-10T09:00:00+08:00'

const FIXTURE_PATH = fileURLToPath(new URL('./fixtures/alipay-sample.csv', import.meta.url))

/** 只注入支付宝解析器 */
const PARSERS: Parser[] = [new AlipayParser()]

const ALIPAY_HEADER =
  '交易号,商家订单号,交易创建时间,付款时间,交易对方,商品名称,金额（元）,收/支,交易状态,收/付款方式,备注'

function fixtureInput(): ParseInput {
  return {
    fileName: 'alipay_record_20260101_20260331.csv',
    bytes: new Uint8Array(readFileSync(FIXTURE_PATH)),
  }
}

/** 第一行是表头，数据行从物理第 2 行开始 */
function alipayInput(rows: string[]): ParseInput {
  return {
    fileName: 'alipay_record_test.csv',
    bytes: strToU8([ALIPAY_HEADER, ...rows].join('\r\n') + '\r\n'),
  }
}

function importFixture(repo: MemoryRepo): Promise<ImportResult> {
  return importBytes(fixtureInput(), repo, { parsers: PARSERS, now: () => NOW })
}

function rawRecord(fields: Record<string, string>, rowNo = 2): RawRecord {
  return { batchId: BATCH_ID, rowNo, fields, rawText: '' }
}

/**
 * Txn → Entry：模拟「用户审核确认后入库」。
 * importBytes 自己不写 entries（那要等用户确认），所以增量测试得手动补这一步。
 */
function entryOf(txn: Txn): Entry {
  return {
    ...txn,
    id: `entry-${txn.id}`,
    txnId: txn.id,
    fromAccountId: 'acc_alipay',
    accountOrigin: 'fallback',
    createdAt: NOW,
    updatedAt: NOW,
  }
}

function fakeParser(id: SourceId, sniff: () => number): Parser {
  return {
    id,
    sniff,
    parse: async () => ({ source: id, confidence: 0, records: [], warnings: [], failedRows: [] }),
  }
}

/** 手工构造的转账类记录（信用卡还款） */
const TRANSFER_FIELDS: Record<string, string> = {
  交易号: '2026031010000009',
  交易创建时间: '2026-03-10 09:00:00',
  付款时间: '2026-03-10 09:00:00',
  交易对方: '信用卡还款',
  商品名称: '信用卡还款',
  '金额（元）': '5000.00',
  '收/支': '不计收支',
  交易状态: '交易成功',
  '收/付款方式': '招商银行信用卡',
  备注: '',
}

const TRANSFER_ROW =
  '2026031010000009,CC009,2026-03-10 09:00:00,2026-03-10 09:00:00,信用卡还款,信用卡还款,5000.00,不计收支,交易成功,招商银行信用卡,'

// ============================================================
// 1. 首次导入
// ============================================================

describe('首次导入 fixture', () => {
  it('3 条 txn / 3 条 decision，坏行进 failedRows', async () => {
    const repo = new MemoryRepo()
    const res = await importFixture(repo)

    expect(res.txns).toHaveLength(3)
    expect(res.decisions).toHaveLength(3)
    expect(res.failedRows).toEqual([8])
    expect(res.batch.source).toBe('alipay')
    expect(res.batch.fileName).toBe('alipay_record_20260101_20260331.csv')
    expect(res.batch.periodFrom).toBe('2026-03-02')
    expect(res.batch.periodTo).toBe('2026-03-04')
    expect(res.batch.fileHash).toMatch(/^[0-9a-f]{40}$/)
  })

  it('stats 数字自洽（total = parsed + failed）', async () => {
    const repo = new MemoryRepo()
    const res = await importFixture(repo)

    expect(res.stats.total).toBe(4)
    expect(res.stats.parsed).toBe(3)
    expect(res.stats.failed).toBe(1)
    expect(res.stats.accept + res.stats.merge + res.stats.drop + res.stats.unknown).toBe(
      res.stats.parsed,
    )
    expect(res.batch.stats).toEqual({ total: 4, parsed: 3, failed: 1 })
  })

  it('首次导入全部 accept，没有任何 merge/drop', async () => {
    const res = await importFixture(new MemoryRepo())

    expect(res.stats.accept).toBe(3)
    expect(res.stats.merge).toBe(0)
    expect(res.stats.drop).toBe(0)
    expect(res.stats.unknown).toBe(0)
    expect(res.decisions.every((d) => d.action === 'accept')).toBe(true)
    expect(res.decisions.every((d) => d.state === 'pending' && d.locked === false)).toBe(true)
    expect(res.decisions.every((d) => d.origin === 'rule')).toBe(true)
    expect(res.decisions.every((d) => d.candidates === undefined)).toBe(true)
  })

  it('分档：1 green + 2 yellow（京东/美团是包含命中，张三收入兜底置信不足）', async () => {
    const res = await importFixture(new MemoryRepo())

    expect(res.stats.tier).toEqual({ green: 1, orange: 0, yellow: 2, red: 0 })
  })

  it('只写 batch / raw / txn，不写 entries', async () => {
    const repo = new MemoryRepo()
    const res = await importFixture(repo)

    expect(await repo.listBatches()).toHaveLength(1)
    expect(await repo.getRawRecords(res.batch.id)).toHaveLength(3)
    expect(await repo.listTxns(res.batch.id)).toHaveLength(3)
    expect(await repo.listEntries()).toHaveLength(0)
  })

  it('txn 字段归一：分、日期、来源状态、稳定 id', async () => {
    const res = await importFixture(new MemoryRepo())
    const [jd, mt, zs] = res.txns
    const batchId = res.batch.id

    expect(jd!.id).toBe(`${batchId}:5`)
    expect(jd!.batchId).toBe(batchId)
    expect(jd!.sourceRef).toEqual({ source: 'alipay', batchId, rowNo: 5 })
    expect(jd!.amountCents).toBe(12800)
    expect(jd!.direction).toBe('out')
    expect(jd!.flowType).toBe('expense')
    expect(jd!.merchant).toBe('京东商城')
    expect(jd!.merchantKey).toBe('京东商城')
    expect(jd!.description).toBe('鼠标')
    expect(jd!.date).toBe('2026-03-02')
    expect(jd!.externalId).toBe('2026030212310001')
    expect(jd!.dedupKey).toBe('alipay|2026030212310001')
    expect(jd!.fingerprint).toMatch(/^[0-9a-f]{16}$/)
    expect(jd!.sourceStatus).toBe('交易成功')
    expect(jd!.tags).toEqual([])
    expect(jd!.categoryId).toBe('cat_shopping')

    expect(mt!.amountCents).toBe(3550)
    expect(mt!.date).toBe('2026-03-03')

    expect(zs!.direction).toBe('in')
    expect(zs!.flowType).toBe('income')
    expect(zs!.amountCents).toBe(2000)
  })

  it('付款时间优先于交易创建时间', async () => {
    const res = await importFixture(new MemoryRepo())
    // fixture 的付款时间是 12:31:10（交易创建时间 12:31:05）
    expect(res.txns[0]!.occurredAt.startsWith('2026-03-02T12:31:10')).toBe(true)
  })

  it('分类结果写回 txn，decision 置信度取分类置信度', async () => {
    const res = await importFixture(new MemoryRepo())
    const unknown = res.txns.find((txn) => txn.merchant === '张三')!
    const unknownDecision = res.decisions.find((d) => d.txnId === unknown.id)!

    // 张三那笔是**收入**（商品「退款收入」），收入只进收入分类：
    // 认不出具体收入类型时是 cat_income_other（0.8），不再落到支出兜底 cat_other（0.3）。
    // 这属于分类分流带来的规则变更，见 classify.ts 的说明。
    expect(unknown.flowType).toBe('income')
    expect(unknown.categoryId).toBe('cat_income_other')
    expect(unknownDecision.confidence).toBe(0.8)
    expect(unknownDecision.issueGroup).toBeUndefined()
  })

  it('warnings 透传解析器的问题行提示', async () => {
    const res = await importFixture(new MemoryRepo())
    expect(res.warnings.join('\n')).toContain('第 8 行')
  })
})

// ============================================================
// 2. 增量：同一文件第二次导入
// ============================================================

describe('第二次导入同一文件', () => {
  it('全部 drop + duplicate，一条都不新增', async () => {
    const repo = new MemoryRepo()
    const first = await importFixture(repo)
    await repo.appendEntries(first.txns.map(entryOf))

    const second = await importFixture(repo)

    expect(second.txns).toHaveLength(3)
    expect(second.decisions).toHaveLength(3)
    expect(second.decisions.every((d) => d.action === 'drop')).toBe(true)
    expect(second.decisions.every((d) => d.dropReason === 'duplicate')).toBe(true)
    expect(second.decisions.every((d) => d.confidence === 0.99)).toBe(true)
    expect(second.decisions.every((d) => d.reasonText === '重复导入')).toBe(true)
    expect(second.decisions.every((d) => d.issueGroup === undefined)).toBe(true)

    expect(second.stats.drop).toBe(3)
    expect(second.stats.accept).toBe(0)
    expect(second.stats.merge).toBe(0)
    expect(await repo.listEntries()).toHaveLength(3)
  })

  it('第二次是新批次，txn id 不与第一次冲突', async () => {
    const repo = new MemoryRepo()
    const first = await importFixture(repo)
    await repo.appendEntries(first.txns.map(entryOf))
    const second = await importFixture(repo)

    expect(second.batch.id).not.toBe(first.batch.id)
    expect(second.txns.map((txn) => txn.id)).not.toEqual(first.txns.map((txn) => txn.id))
    expect(second.batch.fileHash).toBe(first.batch.fileHash)
  })

  it('drop/duplicate 永远不进 green 区', async () => {
    const repo = new MemoryRepo()
    const first = await importFixture(repo)
    await repo.appendEntries(first.txns.map(entryOf))
    const second = await importFixture(repo)

    expect(second.stats.tier.green).toBe(0)
    expect(second.stats.tier.orange).toBe(3)
  })
})

// ============================================================
// 3. transfer（不计收支）
// ============================================================

describe('transfer 记录', () => {
  it('rawToTxn 把「不计收支」判成 transfer', () => {
    const txn = rawToTxn(rawRecord(TRANSFER_FIELDS), 'alipay', { batchId: BATCH_ID })
    expect(txn).not.toBeNull()
    expect(txn!.flowType).toBe('transfer')
  })

  it('收/支 为「不计收支」+ 交易对方含「信用卡还款」→ drop + card_repay', async () => {
    const res = await importBytes(alipayInput([TRANSFER_ROW]), new MemoryRepo(), {
      parsers: PARSERS,
      now: () => NOW,
    })

    expect(res.txns).toHaveLength(1)
    const decision = res.decisions[0]!
    expect(decision.action).toBe('drop')
    expect(decision.dropReason).toBe('card_repay')
    expect(decision.confidence).toBe(0.95)
    expect(decision.reasonText).toBe('信用卡还款，非消费')
    expect(decision.issueGroup).toBeUndefined()
    expect(res.stats.drop).toBe(1)
  })

  it('零钱通/余额宝 → wealth', async () => {
    const row =
      '2026031010000019,CC019,2026-03-10 09:30:00,2026-03-10 09:30:05,余额宝,转入,1000.00,不计收支,交易成功,余额,'
    const res = await importBytes(alipayInput([row]), new MemoryRepo(), { parsers: PARSERS })

    expect(res.decisions[0]!.dropReason).toBe('wealth')
    expect(res.decisions[0]!.reasonText).toBe('理财申赎，非收支')
  })

  it('提现/转账 → transfer', async () => {
    const row =
      '2026031010000020,CC020,2026-03-10 09:40:00,2026-03-10 09:40:05,提现,提现到银行卡,100.00,不计收支,交易成功,余额,'
    const res = await importBytes(alipayInput([row]), new MemoryRepo(), { parsers: PARSERS })

    expect(res.decisions[0]!.dropReason).toBe('transfer')
  })

  it('transfer 优先于状态 dropReason', async () => {
    // 同时是「不计收支」和「交易关闭」：按规则顺序 transfer 先命中
    const row =
      '2026031010000021,CC021,2026-03-10 09:50:00,2026-03-10 09:50:05,信用卡还款,还款,500.00,不计收支,交易关闭,余额,'
    const res = await importBytes(alipayInput([row]), new MemoryRepo(), { parsers: PARSERS })

    expect(res.decisions[0]!.dropReason).toBe('card_repay')
  })
})

// ============================================================
// 3.5 微信个人转账（靠「交易类型」+「商户单号」判定）
// ============================================================

describe('微信个人转账', () => {
  /** 真实样本里「出门记得带雨伞」这类微信昵称的转账行 */
  const WECHAT_BASE: Record<string, string> = {
    交易时间: '2026-11-11 22:46:05',
    交易类型: '转账',
    交易对方: '出门记得带雨伞',
    商品: '转账备注:微信转账',
    '收/支': '收入',
    '金额(元)': '920.00',
    支付方式: '零钱',
    当前状态: '已存入零钱',
    交易单号: '4200001234202611110001',
    商户单号: '/',
    备注: '',
  }

  function wechatTxn(fields: Record<string, string>): Txn {
    const txn = rawToTxn(rawRecord({ ...WECHAT_BASE, ...fields }), 'wechat', {
      batchId: BATCH_ID,
    })
    expect(txn).not.toBeNull()
    return txn as Txn
  }

  it('交易类型「转账」+ 商户单号「/」+ 收支「收入」→ transfer', () => {
    const txn = wechatTxn({})

    expect(txn.flowType).toBe('transfer')
    // 钱确实是进来的，direction 不能跟着 flowType 变 'out'
    expect(txn.direction).toBe('in')
    expect(txn.amountCents).toBe(92000)
    expect(txn.merchant).toBe('出门记得带雨伞')
  })

  it('交易类型「商户消费」+ 商户单号有值 + 收支「支出」→ 保持 expense', () => {
    const txn = wechatTxn({
      交易类型: '商户消费',
      交易对方: '拼多多',
      商品: '拼多多',
      '收/支': '支出',
      '金额(元)': '23.94',
      当前状态: '支付成功',
      商户单号: 'XP1626111009101015420964001248',
    })

    expect(txn.flowType).toBe('expense')
    expect(txn.direction).toBe('out')
  })

  it('收支「收入」+ 状态含「退款」+ 商户单号「/」→ 不算 transfer，flowType 为 refund', () => {
    const txn = wechatTxn({
      交易类型: '拼多多平台商户-退款',
      交易对方: '拼多多平台商户',
      商品: '拼多多平台商户',
      当前状态: '已全额退款',
    })

    // 退款入账要留下来冲销原支出，不能按状态直接 drop（否则净支出虚高）
    expect(txn.flowType).toBe('refund')
    expect(txn.direction).toBe('in')
    expect(txn.sourceStatus).toBe('已全额退款')
  })

  it('交易类型「商户消费」+ 商户单号「/」→ 仍是真实消费 expense，不判个人转账', () => {
    const txn = wechatTxn({
      交易类型: '商户消费',
      交易对方: '楼下小卖部',
      商品: '矿泉水',
      '收/支': '支出',
      '金额(元)': '3.00',
      当前状态: '支付成功',
      商户单号: '/',
    })

    expect(txn.flowType).toBe('expense')
    expect(txn.direction).toBe('out')
  })

  it('交易类型「转账」+ 商户单号有值 → 仍是 transfer（个人转账也带流水号）', () => {
    const txn = wechatTxn({
      交易对方: '鸩',
      商品: '转账备注:微信转账',
      '收/支': '支出',
      '金额(元)': '161.00',
      当前状态: '对方已收钱',
      商户单号: '1000050001202611120025629184988',
    })

    expect(txn.flowType).toBe('transfer')
    expect(txn.direction).toBe('out')
  })

  it('转账用零钱通支付且有商户单号仍待核对，不误判为理财', async () => {
    // 真实样本的关键组合：交易类型是「转账」，但支付方式恰好是「零钱通」。
    // 不能用支付方式（零钱通）推断理财申赎，否则个人转账会被判成 wealth。
    const csv = [
      '微信支付账单明细',
      '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
      '2026-11-12 08:00:00,转账,模拟收款方,转账备注:微信转账,支出,161.00,零钱通,对方已收钱,fixture-transfer-id,fixture-merchant-id,',
    ].join('\n')

    const res = await importBytes(
      {
        fileName: '微信支付账单流水文件(20260101-20261231).csv',
        bytes: strToU8(csv),
      },
      new MemoryRepo(),
      { parsers: [new WechatParser()], now: () => NOW },
    )

    expect(res.txns).toHaveLength(1)
    const txn = res.txns[0]!
    expect(txn.flowType).toBe('transfer')
    expect(txn.payMethod).toBe('零钱通')
    expect(txn.externalId).not.toBeNull()
    expect(txn.dedupKey).not.toBe('')

    const decision = res.decisions[0]!
    expect(decision.action).toBe('unknown')
    expect(decision.issueGroup).toBe('wechat_transfer')
    expect(decision.dropReason).toBeUndefined()
  })

  it('个人收付款的 5 种交易类型都判 transfer', () => {
    for (const type of ['转账', '赞赏码', '微信红包', '群收款', '二维码收款']) {
      expect(wechatTxn({ 交易类型: type }).flowType).toBe('transfer')
    }
  })

  it('交易类型「转账-退款」→ transfer，不是 refund（一年账单 7 笔）', () => {
    // 真实样本：转账被退回。收/支「收入」+ 状态「已全额退款」，
    // 光看这两列会判成 refund（退款入账），但它冲销的是一笔本来就不计收支的转账，
    // 变成 refund 就会凭空多出 8 笔收入。
    const txn = wechatTxn({
      交易类型: '转账-退款',
      交易对方: '/',
      商品: '转账备注:微信转账',
      '收/支': '收入',
      '金额(元)': '18.00',
      当前状态: '已全额退款',
      商户单号: '',
    })

    expect(txn.flowType).toBe('transfer')
    expect(txn.direction).toBe('in')
  })

  it('交易类型「转账-退款」进 decision → drop，理由是不计收支', async () => {
    const csv = [
      '微信支付账单明细',
      '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
      '2026-06-08 16:59:37,转账-退款,/,转账备注:微信转账,收入,18.00,零钱,已全额退款,132100005020111202606080011696349492465,,/',
    ].join('\n')

    const res = await importBytes(
      { fileName: '微信支付账单流水文件(20251101-20261101).csv', bytes: strToU8(csv) },
      new MemoryRepo(),
      { parsers: [new WechatParser()], now: () => NOW },
    )

    expect(res.txns).toHaveLength(1)
    expect(res.txns[0]!.flowType).toBe('transfer')
    const decision = res.decisions[0]!
    expect(decision.action).toBe('drop')
    expect(decision.dropReason).toBe('transfer')
  })

  it('没有商户单号不再作为个人交易判据：交易类型「其他」→ expense', () => {
    const txn = wechatTxn({ 交易类型: '其他', 商户单号: '', '收/支': '支出' })
    expect(txn.flowType).toBe('expense')
  })

  it('支付宝没有这两列，收入行照旧是 income', () => {
    const txn = rawToTxn(
      rawRecord({
        交易号: 'A100',
        交易创建时间: '2026-11-11 22:46:05',
        交易对方: '张三',
        商品名称: '转账',
        '金额（元）': '920.00',
        '收/支': '收入',
        交易状态: '交易成功',
      }),
      'alipay',
      { batchId: BATCH_ID },
    )

    expect(txn!.flowType).toBe('income')
    expect(txn!.direction).toBe('in')
  })
})

// ============================================================
// 4. 状态为「交易关闭」
// ============================================================

describe('交易关闭', () => {
  const CLOSED_ROW =
    '2026031011000010,CC010,2026-03-10 10:00:00,2026-03-10 10:00:05,京东商城,鼠标,128.00,支出,交易关闭,余额,'

  it('drop + closed，置信度 0.9，reasonText「交易关闭」', async () => {
    const res = await importBytes(alipayInput([CLOSED_ROW]), new MemoryRepo(), {
      parsers: PARSERS,
      now: () => NOW,
    })

    expect(res.txns).toHaveLength(1)
    expect(res.txns[0]!.flowType).toBe('expense')
    expect(res.txns[0]!.sourceStatus).toBe('交易关闭')

    const decision = res.decisions[0]!
    expect(decision.action).toBe('drop')
    expect(decision.dropReason).toBe('closed')
    expect(decision.confidence).toBe(0.9)
    expect(decision.reasonText).toBe('交易关闭')
    expect(res.stats.tier.orange).toBe(1)
  })

  it('已全额退款的原付款仍入账，不制造退款', async () => {
    const row =
      '2026031011000011,CC011,2026-03-10 10:10:00,2026-03-10 10:10:05,京东商城,鼠标,128.00,支出,已全额退款,余额,'
    const res = await importBytes(alipayInput([row]), new MemoryRepo(), { parsers: PARSERS })

    expect(res.decisions[0]!.action).toBe('accept')
    expect(res.decisions[0]!.dropReason).toBeUndefined()
  })
})

// ============================================================
// 4.5 红队回归：负数金额 / 支付宝「成功退款（元）」
// ============================================================

describe('负数金额', () => {
  it('rawToTxn：-100.00 → null（不再 Math.abs 静默转正）', () => {
    const txn = rawToTxn(
      rawRecord({
        交易号: 'NEG1',
        交易创建时间: '2026-03-10 09:00:00',
        交易对方: '京东商城',
        商品名称: '鼠标',
        '金额（元）': '-100.00',
        '收/支': '支出',
        交易状态: '交易成功',
      }),
      'alipay',
      { batchId: BATCH_ID },
    )

    expect(txn).toBeNull()
  })

  it('会计式负数「(100.00)」同样返回 null', () => {
    const txn = rawToTxn(
      rawRecord({
        交易号: 'NEG2',
        交易创建时间: '2026-03-10 09:00:00',
        交易对方: '京东商城',
        '金额（元）': '(100.00)',
        '收/支': '支出',
        交易状态: '交易成功',
      }),
      'alipay',
      { batchId: BATCH_ID },
    )

    expect(txn).toBeNull()
  })

  it('importBytes：负数行进 failedRows、不产出 txn，warning 写明「金额为负」', async () => {
    const row =
      '2026031013000020,CC020,2026-03-10 12:00:00,2026-03-10 12:00:05,京东商城,鼠标,-100.00,支出,交易成功,余额,'
    const res = await importBytes(alipayInput([row]), new MemoryRepo(), {
      parsers: PARSERS,
      now: () => NOW,
    })

    expect(res.txns).toHaveLength(0)
    expect(res.decisions).toHaveLength(0)
    expect(res.failedRows).toEqual([2])
    expect(res.stats.failed).toBe(1)
    expect(res.warnings.join('\n')).toContain('金额为负')
  })
})

describe('退款收入行不能被状态判死（P0-3 端到端）', () => {
  it('支出 128 保留 + 收入退款 20 保留为 refund，净支出不虚高', async () => {
    const spend =
      '2026031011000030,CC030,2026-03-10 09:00:00,2026-03-10 09:00:05,京东商城,鼠标,128.00,支出,交易成功,余额,'
    const refund =
      '2026031011000031,CC031,2026-03-10 09:30:00,2026-03-10 09:30:05,京东商城,退款,20.00,收入,退款成功,余额,'

    const res = await importBytes(alipayInput([spend, refund]), new MemoryRepo(), {
      parsers: PARSERS,
      now: () => NOW,
    })

    expect(res.txns).toHaveLength(2)
    const refundTxn = res.txns.find((txn) => txn.direction === 'in')!
    expect(refundTxn.flowType).toBe('refund')
    // 退款入账是冲销，不是「要删掉的坏行」：status 里带「退款成功」也不能判死
    expect(res.decisions.every((decision) => decision.dropReason !== 'refunded')).toBe(true)
    expect(res.stats.drop).toBe(0)
  })
})

describe('支付宝「成功退款（元）」列', () => {
  const REFUND_HEADER =
    '交易号,交易创建时间,付款时间,交易对方,商品名称,金额（元）,收/支,交易状态,成功退款（元）'

  function refundInput(rows: string[]): ParseInput {
    return {
      fileName: 'alipay_refund.csv',
      bytes: strToU8([REFUND_HEADER, ...rows].join('\r\n') + '\r\n'),
    }
  }

  it('全额退款（退款金额 = 金额）→ 保留原付款，且不虚构退款行', async () => {
    const row =
      'R1,2026-03-10 10:00:00,2026-03-10 10:00:05,京东商城,鼠标,128.00,支出,交易成功,128.00'
    const res = await importBytes(refundInput([row]), new MemoryRepo(), {
      parsers: PARSERS,
      now: () => NOW,
    })

    expect(res.txns).toHaveLength(1)
    const txn = res.txns[0]!
    expect(txn.sourceStatus).toBe('已全额退款')
    expect(txn.flowType).toBe('expense')
    expect(res.decisions[0]!.action).toBe('accept')
  })

  it('退款金额列不把明确关单或失败的记录改成有效付款', async () => {
    const closed = 'RC,2026-03-10 10:00:00,2026-03-10 10:00:05,京东商城,鼠标,128.00,支出,交易关闭,128.00'
    const failed = 'RF,2026-03-10 10:10:00,2026-03-10 10:10:05,京东商城,鼠标,128.00,支出,支付失败,128.00'
    const result = await importBytes(refundInput([closed, failed]), new MemoryRepo(), { parsers: PARSERS })
    expect(result.decisions.map((d) => d.dropReason)).toEqual(['closed', 'invalid'])
  })

  it('退款金额 > 金额也算全额退款', async () => {
    const row =
      'R2,2026-03-10 10:10:00,2026-03-10 10:10:05,京东商城,鼠标,128.00,支出,交易成功,128.01'
    const res = await importBytes(refundInput([row]), new MemoryRepo(), { parsers: PARSERS })

    expect(res.txns[0]!.sourceStatus).toBe('已全额退款')
    expect(res.decisions[0]!.action).toBe('accept')
  })

  it('部分退款 → tags / note 打标记、保留该行，并给 warning', async () => {
    const row =
      'R3,2026-03-10 11:00:00,2026-03-10 11:00:05,京东商城,鼠标,128.00,支出,交易成功,20.00'
    const res = await importBytes(refundInput([row]), new MemoryRepo(), {
      parsers: PARSERS,
      now: () => NOW,
    })

    expect(res.txns).toHaveLength(1)
    const txn = res.txns[0]!
    expect(txn.flowType).toBe('expense')
    expect(txn.sourceStatus).toBe('交易成功')
    expect(txn.tags).toContain('部分退款')
    expect(txn.note).toContain('部分退款')
    expect(res.decisions[0]!.action).toBe('accept')
    expect(res.warnings.join('\n')).toContain('部分退款')
  })

  it('退款金额为 0 不改变任何字段', async () => {
    const row =
      'R4,2026-03-10 12:00:00,2026-03-10 12:00:05,京东商城,鼠标,128.00,支出,交易成功,0.00'
    const res = await importBytes(refundInput([row]), new MemoryRepo(), { parsers: PARSERS })

    const txn = res.txns[0]!
    expect(txn.sourceStatus).toBe('交易成功')
    expect(txn.tags).toEqual([])
    expect(txn.note).toBeUndefined()
    expect(res.decisions[0]!.action).toBe('accept')
  })
})

// ============================================================
// 5. 分类兜底
// ============================================================

describe('分类兜底', () => {
  it('商户是乱码 → accept + merchant_unknown + 分类置信度 0.3', async () => {
    const row =
      '2026031012000011,CC011,2026-03-10 11:00:00,2026-03-10 11:00:05,zzzz,zzzz,12.00,支出,交易成功,余额,'
    const res = await importBytes(alipayInput([row]), new MemoryRepo(), {
      parsers: PARSERS,
      now: () => NOW,
    })

    const txn = res.txns[0]!
    const decision = res.decisions[0]!

    expect(txn.merchantKey).toBe('zzzz')
    expect(txn.categoryId).toBe('cat_other')
    expect(decision.action).toBe('accept')
    expect(decision.confidence).toBe(0.3)
    expect(decision.issueGroup).toBe('merchant_unknown')
    expect(res.stats.tier.yellow).toBe(1)
  })

  it('陌生商户名是空串时也不炸', async () => {
    const row =
      '2026031012000012,CC012,2026-03-10 11:10:00,2026-03-10 11:10:05,/,,12.00,支出,交易成功,余额,'
    const res = await importBytes(alipayInput([row]), new MemoryRepo(), { parsers: PARSERS })

    expect(res.txns[0]!.merchant).toBe('')
    expect(res.txns[0]!.merchantKey).toBe('')
    expect(res.decisions[0]!.action).toBe('accept')
    expect(res.decisions[0]!.issueGroup).toBe('merchant_unknown')
  })
})

// ============================================================
// 6. 归一化失败
// ============================================================

describe('坏行容错', () => {
  it('金额解析失败 → 进 failedRows，不出 txn，好行照常', async () => {
    const bad = '2026031013000012,CC012,2026-03-10 12:00:00,2026-03-10 12:00:05,京东商城,鼠标,abc,支出,交易成功,余额,'
    const good =
      '2026031014000013,CC013,2026-03-10 13:00:00,2026-03-10 13:00:05,美团外卖,午餐,35.50,支出,交易成功,余额,'

    const res = await importBytes(alipayInput([bad, good]), new MemoryRepo(), {
      parsers: PARSERS,
      now: () => NOW,
    })

    expect(res.txns).toHaveLength(1)
    expect(res.txns[0]!.externalId).toBe('2026031014000013')
    expect(res.failedRows).toEqual([2])
    expect(res.stats.total).toBe(2)
    expect(res.stats.parsed).toBe(1)
    expect(res.stats.failed).toBe(1)
    expect(res.warnings.join('\n')).toContain('第 2 行')
  })

  it('时间解析失败 → 同样进 failedRows', async () => {
    const row = '2026031013000014,CC014,not-a-time,not-a-time,京东商城,鼠标,12.00,支出,交易成功,余额,'
    const res = await importBytes(alipayInput([row]), new MemoryRepo(), { parsers: PARSERS })

    expect(res.txns).toHaveLength(0)
    expect(res.failedRows).toEqual([2])
    expect(res.decisions).toHaveLength(0)
  })
})

// ============================================================
// 7. rawToTxn 字段映射
// ============================================================

describe('rawToTxn 字段映射', () => {
  const BASE: Record<string, string> = {
    交易号: 'A1',
    交易创建时间: '2026-03-02 12:31:05',
    交易对方: '京东商城',
    商品名称: '鼠标',
    '收/支': '支出',
    交易状态: '交易成功',
  }

  function txnOf(fields: Record<string, string>): Txn {
    const txn = rawToTxn(rawRecord(fields), 'alipay', { batchId: BATCH_ID })
    expect(txn).not.toBeNull()
    return txn as Txn
  }

  it('全角括号「金额（元）」能取到金额', () => {
    expect(txnOf({ ...BASE, '金额（元）': '128.00' }).amountCents).toBe(12800)
  })

  it('半角括号「金额(元)」能取到金额', () => {
    expect(txnOf({ ...BASE, '金额(元)': '128.00' }).amountCents).toBe(12800)
  })

  it('无括号「金额」也能取到，且三种写法结果一致', () => {
    const full = txnOf({ ...BASE, '金额（元）': '128.00' })
    const half = txnOf({ ...BASE, '金额(元)': '128.00' })
    const bare = txnOf({ ...BASE, 金额: '128.00' })

    expect(bare.amountCents).toBe(12800)
    expect(half.fingerprint).toBe(full.fingerprint)
    expect(bare.fingerprint).toBe(full.fingerprint)
  })

  it('金额带 ¥ / 千分位也能解析', () => {
    expect(txnOf({ ...BASE, '金额（元）': '¥ 1,280.50' }).amountCents).toBe(128050)
  })

  it('微信映射：金额无 ¥ 前缀也能解析', () => {
    const fields: Record<string, string> = {
      交易时间: '2026-03-05 08:30:00',
      交易类型: '商户消费',
      交易对方: '美团外卖',
      商品: '午餐',
      '收/支': '支出',
      '金额(元)': '35.50',
      支付方式: '零钱',
      当前状态: '支付成功',
      交易单号: '4200001234202603051234',
      商户单号: 'MT001',
      备注: '',
    }
    const txn = rawToTxn(rawRecord(fields), 'wechat', { batchId: BATCH_ID })!

    expect(txn.amountCents).toBe(3550)
    expect(txn.merchant).toBe('美团外卖')
    expect(txn.merchantKey).toBe('美团外卖')
    expect(txn.description).toBe('午餐')
    expect(txn.externalId).toBe('4200001234202603051234')
    expect(txn.dedupKey).toBe('wechat|4200001234202603051234')
    expect(txn.sourceStatus).toBe('支付成功')
    expect(txn.payMethod).toBe('零钱')
    expect(txn.flowType).toBe('expense')
    expect(txn.date).toBe('2026-03-05')
  })

  it('微信表头改名「交易日期」时也能取到时间', () => {
    const txn = rawToTxn(
      rawRecord({
        交易日期: '2026-03-05 08:30:00',
        交易类型: '商户消费',
        交易对方: '美团外卖',
        商品: '午餐',
        '收/支': '支出',
        '金额(元)': '35.50',
        支付方式: '零钱',
        当前状态: '支付成功',
        交易单号: '4200001234202603051235',
        商户单号: 'MT002',
        备注: '',
      }),
      'wechat',
      { batchId: BATCH_ID },
    )

    expect(txn).not.toBeNull()
    expect(txn!.occurredAt.startsWith('2026-03-05T08:30:00')).toBe(true)
    expect(txn!.date).toBe('2026-03-05')
  })

  it('merchant 占位符「/」→ 空串，merchantKey 也为空', () => {
    const txn = txnOf({ ...BASE, '金额（元）': '1.00', 交易对方: '/', 商品名称: '' })
    expect(txn.merchant).toBe('')
    expect(txn.merchantKey).toBe('')
  })

  it('全角「／」占位的支付方式与备注不写入 txn', () => {
    const txn = txnOf({
      ...BASE,
      '金额（元）': '1.00',
      '收/付款方式': '／',
      备注: '／',
    })

    expect(txn.payMethod).toBeUndefined()
    expect(txn.note).toBeUndefined()
  })

  it('没单号时 externalId 为 null、dedupKey 为空串，但指纹仍可用', () => {
    const txn = txnOf({ ...BASE, '金额（元）': '1.00', 交易号: '' })
    expect(txn.externalId).toBeNull()
    expect(txn.dedupKey).toBe('')
    expect(txn.fingerprint).toMatch(/^[0-9a-f]{16}$/)
  })

  it('没有的列取空，不抛错；时间/金额都缺 → null', () => {
    expect(rawToTxn(rawRecord({ 交易号: 'A1' }), 'alipay', { batchId: BATCH_ID })).toBeNull()
  })

  it('未支持来源（非支付宝/微信）→ null', () => {
    const fields = { ...BASE, '金额（元）': '1.00' }
    expect(rawToTxn(rawRecord(fields), 'meituan', { batchId: BATCH_ID })).toBeNull()
  })

  it('id 用 `${batchId}:${rowNo}`，可重现', () => {
    const fields = { ...BASE, '金额（元）': '1.00' }
    const a = rawToTxn(rawRecord(fields, 7), 'alipay', { batchId: 'b1' })!
    const b = rawToTxn(rawRecord(fields, 7), 'alipay', { batchId: 'b1' })!
    expect(a.id).toBe('b1:7')
    expect(a.id).toBe(b.id)
    expect(a.fingerprint).toBe(b.fingerprint)
  })

  it('accountId 参与指纹：不同账户 → 不同指纹', () => {
    const fields = { ...BASE, '金额（元）': '1.00' }
    const a = rawToTxn(rawRecord(fields, 7), 'alipay', { batchId: 'b1', accountId: 'acc_1' })!
    const b = rawToTxn(rawRecord(fields, 7), 'alipay', { batchId: 'b1', accountId: 'acc_2' })!
    expect(a.fingerprint).not.toBe(b.fingerprint)
  })
})

// ============================================================
// 8. sniffSource
// ============================================================

describe('sniffSource', () => {
  it('支付宝 fixture → AlipayParser（0.95）', () => {
    const res = sniffSource(fixtureInput(), PARSERS)
    expect(res.parser).toBeInstanceOf(AlipayParser)
    expect(res.parser?.id).toBe('alipay')
    expect(res.confidence).toBe(0.95)
  })

  it('乱码字节 → parser 为 null', () => {
    const bytes = new Uint8Array([0xff, 0x00, 0xfe, 0x81, 0x82, 0x83, 0x0a])
    const res = sniffSource({ fileName: 'garbage.bin', bytes }, PARSERS)
    expect(res.parser).toBeNull()
    expect(res.confidence).toBe(0)
  })

  it('普通文本 CSV 也不认', () => {
    const res = sniffSource({ fileName: 'a.csv', bytes: strToU8('a,b,c\n1,2,3\n') }, PARSERS)
    expect(res.parser).toBeNull()
  })

  it('同分取 parsers 里靠前的', () => {
    const first = fakeParser('alipay', () => 0.8)
    const second = fakeParser('wechat', () => 0.8)
    const res = sniffSource(fixtureInput(), [first, second])
    expect(res.parser).toBe(first)
    expect(res.confidence).toBe(0.8)
  })

  it('最高分 < 0.5 视为认不出，但保留最高分', () => {
    const res = sniffSource(fixtureInput(), [fakeParser('alipay', () => 0.4)])
    expect(res.parser).toBeNull()
    expect(res.confidence).toBe(0.4)
  })

  it('某个 parser 抛错只跳过它，不中断整体', () => {
    const boom = fakeParser('wechat', () => {
      throw new Error('boom')
    })
    const ok = fakeParser('alipay', () => 0.9)
    const res = sniffSource(fixtureInput(), [boom, ok])
    expect(res.parser).toBe(ok)
    expect(res.confidence).toBe(0.9)
  })

  it('全部抛错 → confidence 0', () => {
    const boom = fakeParser('alipay', () => {
      throw new Error('boom')
    })
    expect(sniffSource(fixtureInput(), [boom])).toEqual({ parser: null, confidence: 0 })
  })

  it('空 parsers 列表 → 认不出', () => {
    expect(sniffSource(fixtureInput(), [])).toEqual({ parser: null, confidence: 0 })
  })
})

// ============================================================
// 9. 分档统计
// ============================================================

describe('stats.tier', () => {
  it('加总等于 decisions.length', async () => {
    const repo = new MemoryRepo()
    const res = await importFixture(repo)
    const { green, orange, yellow, red } = res.stats.tier

    expect(green + orange + yellow + red).toBe(res.decisions.length)
  })

  it('首次导入的 fixture 没有重复 → 不出现 unknown', async () => {
    const res = await importFixture(new MemoryRepo())
    expect(res.decisions.every((d) => d.action !== 'unknown')).toBe(true)
    expect(res.stats.unknown).toBe(0)
  })
})

// ============================================================
// 11. 去重与增量回归（红队复现用例，P0/P1）
// ============================================================

/**
 * 本节的账目全部走「用户确认」路径：importBytes 只出 Decision，
 * 把 state 改成 confirmed 再 commitDecisions 才是真正入库。
 */
function importRows(repo: MemoryRepo, rows: string[]): Promise<ImportResult> {
  return importBytes(alipayInput(rows), repo, { parsers: PARSERS, now: () => NOW })
}

function confirmAll(decisions: ImportResult['decisions']): void {
  for (const decision of decisions) decision.state = 'confirmed'
}

/** 第一笔先入库，模拟「上一批已经确认过」 */
async function commitFirst(repo: MemoryRepo, result: ImportResult): Promise<void> {
  confirmAll(result.decisions)
  const committed = await commitDecisions(result.txns, result.decisions, repo, () => NOW)
  expect(committed.added).toBe(result.txns.length)
}

const HOTPOT_FIRST =
  '2025123123580001,HD001,2025-12-31 23:58:00,2025-12-31 23:58:00,海底捞,火锅,58.00,支出,交易成功,余额,'
const HOTPOT_SECOND =
  '2026010100050001,HD002,2026-01-01 00:05:00,2026-01-01 00:05:00,海底捞,火锅,58.00,支出,交易成功,余额,'

describe('P0-1 同商户同金额的第二笔不能被静默合并', () => {
  it('同商户同金额、交易号不同 → 第二笔 unknown（不是 merge），显式确认后两条账', async () => {
    const repo = new MemoryRepo()

    const first = await importRows(repo, [HOTPOT_FIRST])
    expect(first.txns).toHaveLength(1)
    await commitFirst(repo, first)
    expect(await repo.listEntries()).toHaveLength(1)

    const second = await importRows(repo, [HOTPOT_SECOND])
    expect(second.txns).toHaveLength(1)

    const decision = second.decisions[0]!
    expect(decision.action).not.toBe('merge')
    expect(decision.action).toBe('unknown')
    expect(decision.issueGroup).toBe('dup_suspect')
    expect(tierOf(decision)).toBe('yellow')
    expect(decision.confidence).toBeGreaterThan(0)
    // commitDecisions 写库时 entry id 是 `e_${txn.id}`
    expect(decision.candidates).toEqual([`e_${first.txns[0]!.id}`])
    expect(second.stats.merge).toBe(0)
    expect(second.stats.unknown).toBe(1)

    // 黄色区必须由用户显式处理：这里模拟用户判定「这是另一笔真实消费」
    decision.action = 'accept'
    confirmAll(second.decisions)
    const committed = await commitDecisions(second.txns, second.decisions, repo, () => NOW)

    expect(committed.added).toBe(1)
    expect(await repo.listEntries()).toHaveLength(2)
  })

  it('同额消费（咖啡/早餐/停车）第二次导入不会被默认 merge 吃掉', async () => {
    const repo = new MemoryRepo()
    const day1 =
      '2026031008000001,CF001,2026-03-10 08:00:00,2026-03-10 08:00:05,星巴克,拿铁,32.00,支出,交易成功,余额,'
    const day2 =
      '2026031108000001,CF002,2026-03-11 08:00:00,2026-03-11 08:00:05,星巴克,拿铁,32.00,支出,交易成功,余额,'

    const first = await importRows(repo, [day1])
    await commitFirst(repo, first)

    const second = await importRows(repo, [day2])
    expect(second.decisions[0]!.action).toBe('unknown')
    expect(second.decisions[0]!.reasonText).toBe('疑似重复，待确认')

    // 用户不处理（保持 unknown）时 commit 不写：这才是「不静默丢账」的正确形态——
    // 它留在黄色区等用户决定，而不是被判 merge 后无声消失。
    confirmAll(second.decisions)
    const silent = await commitDecisions(second.txns, second.decisions, repo, () => NOW)
    expect(silent.added).toBe(0)
    expect(await repo.listEntries()).toHaveLength(1)
  })
})

describe('P0-2 指纹分钟粒度碰撞不能硬判重复', () => {
  it('12:31:05 与 12:31:40 同额同商户、交易号不同 → 第二笔不是 duplicate', async () => {
    const repo = new MemoryRepo()
    const firstRow =
      '2026030212310501,SB001,2026-03-02 12:31:05,2026-03-02 12:31:05,星巴克,拿铁,32.00,支出,交易成功,余额,'
    const secondRow =
      '2026030212314001,SB002,2026-03-02 12:31:40,2026-03-02 12:31:40,星巴克,拿铁,32.00,支出,交易成功,余额,'

    const first = await importRows(repo, [firstRow])
    await commitFirst(repo, first)

    const second = await importRows(repo, [secondRow])
    const firstTxn = first.txns[0]!
    const secondTxn = second.txns[0]!

    // 分钟粒度下两笔指纹确实相同——这正是红队复现的碰撞
    expect(secondTxn.fingerprint).toBe(firstTxn.fingerprint)
    expect(secondTxn.dedupKey).not.toBe(firstTxn.dedupKey)

    const decision = second.decisions[0]!
    expect(decision.action).not.toBe('drop')
    expect(decision.dropReason).toBeUndefined()
    expect(decision.action).toBe('unknown')
    expect(decision.issueGroup).toBe('dup_suspect')

    decision.action = 'accept'
    confirmAll(second.decisions)
    const committed = await commitDecisions(second.txns, second.decisions, repo, () => NOW)
    expect(committed.added).toBe(1)
    expect(await repo.listEntries()).toHaveLength(2)
  })
})

describe('P0-3 批内查重', () => {
  const X =
    '2026031012000001,CC001,2026-03-10 12:00:00,2026-03-10 12:00:05,美团外卖,午餐,35.50,支出,交易成功,余额,'
  const Y =
    '2026031012000002,CC002,2026-03-10 12:10:00,2026-03-10 12:10:05,滴滴出行,打车,18.00,支出,交易成功,余额,'

  it('同一批 [X, Y, X] → 只有 2 条 entry', async () => {
    const repo = new MemoryRepo()
    const result = await importRows(repo, [X, Y, X])

    expect(result.txns).toHaveLength(3)
    expect(result.decisions).toHaveLength(3)
    expect(result.decisions[0]!.action).toBe('accept')
    expect(result.decisions[1]!.action).toBe('accept')
    expect(result.decisions[2]!.action).toBe('drop')
    expect(result.decisions[2]!.dropReason).toBe('duplicate')

    confirmAll(result.decisions)
    const committed = await commitDecisions(result.txns, result.decisions, repo, () => NOW)

    expect(committed.added).toBe(2)
    expect(await repo.listEntries()).toHaveLength(2)
  })

  it('同批无单号重复 → 第二条 unknown，整批确认后仍是 2 条', async () => {
    const repo = new MemoryRepo()
    // 交易号列为空 → dedupKey 为空，只能靠指纹
    const noIdX = ',,2026-03-10 12:00:00,2026-03-10 12:00:05,美团外卖,午餐,35.50,支出,交易成功,余额,'
    const noIdY = ',,2026-03-10 12:10:00,2026-03-10 12:10:05,滴滴出行,打车,18.00,支出,交易成功,余额,'

    const result = await importRows(repo, [noIdX, noIdY, noIdX])
    expect(result.txns.map((txn) => txn.dedupKey)).toEqual(['', '', ''])
    expect(result.decisions[2]!.action).toBe('unknown')
    expect(result.decisions[2]!.issueGroup).toBe('dup_suspect')

    confirmAll(result.decisions)
    const committed = await commitDecisions(result.txns, result.decisions, repo, () => NOW)

    // unknown 不会因为「整批确认状态」而被当成 accept 入库
    expect(committed.added).toBe(2)
    expect(await repo.listEntries()).toHaveLength(2)
  })
})

describe('P1-2 commit 前复核 dedupKey', () => {
  const row =
    '2026031013000001,CC003,2026-03-10 13:00:00,2026-03-10 13:00:05,京东商城,鼠标,128.00,支出,交易成功,余额,'

  it('同一 dedupKey 提交两次 → 第二次 skipped，entries 只有 1 条', async () => {
    const repo = new MemoryRepo()
    const result = await importRows(repo, [row])
    confirmAll(result.decisions)

    const first = await commitDecisions(result.txns, result.decisions, repo, () => NOW)
    expect(first.added).toBe(1)
    expect(first.skipped).toBe(0)

    const second = await commitDecisions(result.txns, result.decisions, repo, () => NOW)
    expect(second.added).toBe(0)
    expect(second.skipped).toBe(1)
    expect(await repo.listEntries()).toHaveLength(1)
  })

  it('同一批里出现两条同 dedupKey 的 accept 也不会写两条 entry', async () => {
    const repo = new MemoryRepo()
    const result = await importRows(repo, [row, row])
    // 批内查重已经把第二条判 drop；这里强行改回 accept 模拟用户手滑
    result.decisions[1]!.action = 'accept'
    result.decisions[1]!.state = 'confirmed'
    result.decisions[0]!.state = 'confirmed'

    const committed = await commitDecisions(result.txns, result.decisions, repo, () => NOW)
    expect(committed.added).toBe(1)
    expect(committed.skipped).toBe(1)
    expect(await repo.listEntries()).toHaveLength(1)
  })
})

describe('P1-5 removeEntries 后重导可以补回来', () => {
  const row =
    '2026031014000001,CC004,2026-03-10 14:00:00,2026-03-10 14:00:05,美团外卖,午餐,35.50,支出,交易成功,余额,'

  it('删掉账目后重导同一笔 → 不再判重复，能正常写入', async () => {
    const repo = new MemoryRepo()
    const first = await importRows(repo, [row])
    await commitFirst(repo, first)
    expect(await repo.listEntries()).toHaveLength(1)

    const fingerprint = first.txns[0]!.fingerprint
    await repo.removeEntries((await repo.listEntries()).map((entry) => entry.id))
    expect(await repo.hasFingerprint(fingerprint)).toBe(false)

    const again = await importRows(repo, [row])
    expect(again.decisions[0]!.action).toBe('accept')
    confirmAll(again.decisions)

    const committed = await commitDecisions(again.txns, again.decisions, repo, () => NOW)
    expect(committed.added).toBe(1)
    expect(await repo.listEntries()).toHaveLength(1)
  })
})

describe('P1-7 commit 原子性', () => {
  const row =
    '2026031015000001,CC005,2026-03-10 15:00:00,2026-03-10 15:00:05,京东商城,鼠标,128.00,支出,交易成功,余额,'

  it('addFingerprints 失败时账已写入，返回成功并带 warnings', async () => {
    const repo = new MemoryRepo()
    const result = await importRows(repo, [row])
    confirmAll(result.decisions)

    const spy = vi.spyOn(repo, 'addFingerprints').mockRejectedValue(new Error('disk full'))

    const committed = await commitDecisions(result.txns, result.decisions, repo, () => NOW)
    spy.mockRestore()

    expect(committed.added).toBe(1)
    expect(committed.warnings).toBeDefined()
    expect(committed.warnings!.join(' ')).toContain('指纹')
    expect(await repo.listEntries()).toHaveLength(1)
    // 索引可以从 entries 重建，所以同一实例仍能识别
    expect(await repo.hasFingerprint(result.txns[0]!.fingerprint)).toBe(true)
  })
})

// ============================================================
// 10. 认不出来时抛错
// ============================================================

describe('无法识别', () => {
  it('乱码文件 → 抛错且信息含「无法识别」', async () => {
    const input: ParseInput = {
      fileName: 'garbage.bin',
      bytes: new Uint8Array([0xff, 0x00, 0xfe, 0x81, 0x82]),
    }
    await expect(
      importBytes(input, new MemoryRepo(), { parsers: PARSERS }),
    ).rejects.toThrow(/无法识别/)
  })

  it('认不出时什么都不写库', async () => {
    const repo = new MemoryRepo()
    const input: ParseInput = { fileName: 'x.csv', bytes: strToU8('hello,world\n1,2\n') }

    await expect(importBytes(input, repo, { parsers: PARSERS })).rejects.toThrow()
    expect(await repo.listBatches()).toHaveLength(0)
  })
})
