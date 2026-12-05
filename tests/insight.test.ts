/**
 * 统计与对话：确定性摘要必须算得准（AI 说什么都救不回算错的数字）。
 */

import { describe, expect, it } from 'vitest'

import {
  askLedger,
  buildAskMessages,
  buildLedgerDigest,
  suggestQuestions,
  summarizeEntries,
} from '../src/core/insight'

import type { Entry, FlowType } from '../src/core/model/types'
import type { ChatPort } from '../src/core/ai/types'

const NOW = '2026-03-10T09:00:00+08:00'

const CATEGORY_NAMES: Record<string, string> = {
  cat_food: '餐饮',
  cat_transport: '交通',
  cat_income_salary: '工资',
}

let seq = 0

function entry(
  date: string,
  amountCents: number,
  flowType: FlowType,
  merchant: string,
  categoryId: string,
): Entry {
  seq += 1
  return {
    id: `e_${seq}`,
    batchId: 'b1',
    date,
    occurredAt: `${date}T12:00:00+08:00`,
    amountCents,
    direction: flowType === 'income' || flowType === 'refund' ? 'in' : 'out',
    flowType,
    merchant,
    merchantKey: merchant,
    categoryId,
    tags: [],
    fromAccountId: 'external',
    accountOrigin: 'fallback',
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: seq },
    externalId: null,
    fingerprint: `fp_${seq}`,
    dedupKey: '',
    createdAt: NOW,
    updatedAt: NOW,
  }
}

function sample(): Entry[] {
  return [
    entry('2026-02-03', 10_000, 'expense', '老乡鸡', 'cat_food'),
    entry('2026-02-04', 5_000, 'expense', '地铁', 'cat_transport'),
    entry('2026-03-02', 30_000, 'expense', '星巴克', 'cat_food'),
    entry('2026-03-03', 30_000, 'expense', '星巴克', 'cat_food'),
    entry('2026-03-04', 30_000, 'expense', '星巴克', 'cat_food'),
    entry('2026-03-05', 30_000, 'expense', '星巴克', 'cat_food'),
    entry('2026-03-06', 30_000, 'expense', '星巴克', 'cat_food'),
    entry('2026-03-07', 6_000, 'expense', '地铁', 'cat_transport'),
    entry('2026-03-08', 5_000, 'refund', '星巴克', 'cat_food'),
    entry('2026-03-01', 800_000, 'income', '公司', 'cat_income_salary'),
  ]
}

describe('summarizeEntries', () => {
  const summary = summarizeEntries(sample(), { now: NOW, categoryNames: CATEGORY_NAMES })

  it('收支与净额按分计算', () => {
    expect(summary.expenseCents).toBe(171_000)
    expect(summary.refundCents).toBe(5_000)
    expect(summary.incomeCents).toBe(800_000)
    expect(summary.netExpenseCents).toBe(166_000)
  })

  it('区间与日均只按有支出的日子算', () => {
    expect(summary.range).toEqual({ from: '2026-02-03', to: '2026-03-08' })
    expect(summary.activeDays).toBe(9)
    expect(summary.avgDailyCents).toBe(Math.round(166_000 / 9))
  })

  it('分类净额已冲减退款，占比基于净支出', () => {
    const food = summary.categories.find((item) => item.categoryId === 'cat_food')
    expect(food?.amountCents).toBe(155_000)
    expect(food?.share).toBeCloseTo(155_000 / 166_000, 5)

    const transport = summary.categories.find((item) => item.categoryId === 'cat_transport')
    expect(transport?.amountCents).toBe(11_000)
  })

  it('按月聚合、本月/上月与环比', () => {
    expect(summary.months.map((month) => month.month)).toEqual(['2026-02', '2026-03'])
    expect(summary.currentMonth?.netCents).toBe(151_000)
    expect(summary.previousMonth?.netCents).toBe(15_000)
    expect(summary.momRatio).toBeGreaterThan(9)
  })

  it('商户榜按净额排序', () => {
    expect(summary.merchants[0]?.merchant).toBe('星巴克')
    expect(summary.merchants[0]?.netCents).toBe(145_000)
    expect(summary.merchants[0]?.count).toBe(6)
  })

  it('退款能找到同商户消费时不报「无主退款」', () => {
    expect(summary.anomalies.some((item) => item.kind === 'refund_unpaired')).toBe(false)
  })

  it('respects a linked payment in the prior month without pulling its amount into the selected month', () => {
    const payment = entry('2026-02-28', 6000, 'expense', '拼多多', 'cat_food')
    const refund = { ...entry('2026-03-01', 6000, 'refund', '拼多多平台商户', 'cat_food'), refundOf: payment.id }
    const range = { from: '2026-03-01', to: '2026-03-31', now: NOW }
    const linked = summarizeEntries([payment, refund], range)
    expect(linked.netExpenseCents).toBe(-6000)
    expect(linked.entryCount).toBe(1)
    expect(linked.anomalies.some((item) => item.kind === 'refund_unpaired')).toBe(false)
    expect(summarizeEntries([refund], range).anomalies.some((item) => item.kind === 'refund_unpaired')).toBe(true)
  })

  it('大额集中与分类占比会进异常', () => {
    const kinds = summary.anomalies.map((item) => item.kind)
    expect(kinds).toContain('merchant_concentration')
    expect(kinds).toContain('category_spike')
  })

  it('单笔异常大额：超过中位数 5 倍且 ≥300 元', () => {
    const data = [
      entry('2026-03-01', 1_000, 'expense', '早餐', 'cat_food'),
      entry('2026-03-02', 1_200, 'expense', '早餐', 'cat_food'),
      entry('2026-03-03', 1_100, 'expense', '早餐', 'cat_food'),
      entry('2026-03-04', 100_000, 'expense', '电器城', 'cat_shopping'),
    ]
    const result = summarizeEntries(data, { now: NOW, categoryNames: CATEGORY_NAMES })
    const outlier = result.anomalies.find((item) => item.kind === 'amount_outlier')
    expect(outlier?.text).toContain('电器城')
    expect(outlier?.text).toContain('1000.00')
  })

  it('无主退款会单独提示', () => {
    const data = [
      entry('2026-03-01', 5_000, 'refund', '某商户', 'cat_food'),
      entry('2026-03-02', 2_000, 'expense', '另一商户', 'cat_food'),
    ]
    const result = summarizeEntries(data, { now: NOW })
    expect(result.anomalies.some((item) => item.kind === 'refund_unpaired')).toBe(true)
  })

  it('空账本不炸，区间用今天兜底', () => {
    const result = summarizeEntries([], { now: NOW })
    expect(result.entryCount).toBe(0)
    expect(result.range.from).toBe('2026-03-10')
    expect(result.avgDailyCents).toBe(0)
    expect(result.anomalies).toEqual([])
  })

  it('from/to 是闭区间', () => {
    const result = summarizeEntries(sample(), {
      from: '2026-03-01',
      to: '2026-03-31',
      now: NOW,
    })
    expect(result.expenseCents).toBe(156_000)
    expect(result.entryCount).toBe(8)
  })
})

describe('buildLedgerDigest', () => {
  it('含关键数字，不含条目 ID', () => {
    const summary = summarizeEntries(sample(), { now: NOW, categoryNames: CATEGORY_NAMES })
    const digest = buildLedgerDigest(summary, CATEGORY_NAMES)

    expect(digest).toContain('1660.00')
    expect(digest).toContain('餐饮')
    expect(digest).toContain('2026-03')
    expect(digest).not.toContain('e_1')
    expect(digest.length).toBeLessThan(3000)
  })
})

describe('buildAskMessages', () => {
  const summary = summarizeEntries(sample(), { now: NOW, categoryNames: CATEGORY_NAMES })

  it('system 带摘要，最后一条是用户问题', () => {
    const messages = buildAskMessages('这个月花了多少？', summary, {
      categoryNames: CATEGORY_NAMES,
    })
    expect(messages[0]?.role).toBe('system')
    expect(String(messages[0]?.content)).toContain('账本统计')
    expect(String(messages[0]?.content)).toContain('1660.00')
    expect(messages[messages.length - 1]?.content).toBe('这个月花了多少？')
  })

  it('只带最近的历史', () => {
    const history = Array.from({ length: 10 }, (_unused, index) => ({
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: `第 ${index} 条`,
    }))
    const messages = buildAskMessages('继续', summary, { history, maxHistory: 3 })
    expect(messages).toHaveLength(1 + 3 + 1)
    expect(messages[1]?.content).toBe('第 7 条')
  })
})

describe('askLedger', () => {
  it('把摘要与问题发给模型，返回原文', async () => {
    const requests: unknown[] = []
    const port: ChatPort = {
      async chat(request) {
        requests.push(request)
        return { content: '本月主要花在餐饮，占九成。' }
      },
    }

    const result = await askLedger('钱花哪了？', sample(), {
      port,
      model: 'deepseek-flash',
      now: NOW,
      categoryNames: CATEGORY_NAMES,
    })

    expect(result.answer).toContain('餐饮')
    expect(result.summary.netExpenseCents).toBe(166_000)
    expect(requests).toHaveLength(1)
    const request = requests[0] as { messages: Array<{ role: string; content: string }> }
    expect(request.messages[0]?.content).toContain('账本统计')
    expect(request.messages[request.messages.length - 1]?.content).toBe('钱花哪了？')
  })
})

describe('suggestQuestions', () => {
  it('有异常时先问异常', () => {
    const summary = summarizeEntries(sample(), { now: NOW })
    const questions = suggestQuestions(summary)
    expect(questions[0]).toContain('异常')
    expect(questions.length).toBeLessThanOrEqual(4)
  })

  it('没有数据也能给出问题', () => {
    const questions = suggestQuestions(summarizeEntries([], { now: NOW }))
    expect(questions.length).toBeGreaterThan(0)
  })
})
