/**
 * 平台分类兜底。
 *
 * 支付宝 2026 版导出多了一列「交易分类」，是平台自己的一级归类。
 * 真实账单（141 笔）里内置词典只认得 27/89 笔支出——「米线」「绿尚鲜」
 * 「油酥烧饼」这种本地小店，商户名字典根本没收录。平台分类能全覆盖，
 * 所以拿它做**最后兜底**：词典命中就绝不用它。
 */

import { describe, expect, it } from 'vitest'

import { classifyTransaction } from '../src/core/classify/classify'

import type { Txn } from '../src/core/model/types'

function makeTxn(overrides: Partial<Txn> & Pick<Txn, 'merchant'>): Txn {
  const merchant = overrides.merchant
  const base: Txn = {
    id: 'batch:1',
    batchId: 'batch',
    sourceRef: { source: 'alipay', batchId: 'batch', rowNo: 1 },
    externalId: null,
    fingerprint: 'fp',
    dedupKey: 'dk',
    occurredAt: '2026-11-26T12:00:00+08:00',
    date: '2026-11-26',
    amountCents: 1000,
    direction: 'out',
    flowType: 'expense',
    merchant,
    merchantKey: merchant.toLowerCase(),
    tags: [],
  }
  return { ...base, ...overrides, merchant, merchantKey: merchant.toLowerCase() }
}

function categoryOf(txn: Txn): { categoryId: string; subCategoryId?: string; confidence: number } {
  const result = classifyTransaction(txn, [])
  const out: { categoryId: string; subCategoryId?: string; confidence: number } = {
    categoryId: result.categoryId,
    confidence: result.confidence,
  }
  if (result.subCategoryId !== undefined) out.subCategoryId = result.subCategoryId
  return out
}

describe('支付宝交易分类兜底', () => {
  it('餐饮美食 → 餐饮', () => {
    expect(categoryOf(makeTxn({ merchant: '米线', tradeType: '餐饮美食' })).categoryId).toBe(
      'cat_food',
    )
  })

  it('日用百货 → 购物/日用', () => {
    const result = categoryOf(makeTxn({ merchant: '绿尚鲜', tradeType: '日用百货' }))
    expect(result.categoryId).toBe('cat_shopping')
    expect(result.subCategoryId).toBe('cat_shopping_daily')
  })

  it('服饰装扮 → 购物/服饰', () => {
    const result = categoryOf(makeTxn({ merchant: '柯喜**n', tradeType: '服饰装扮' }))
    expect(result.categoryId).toBe('cat_shopping')
    expect(result.subCategoryId).toBe('cat_shopping_clothing')
  })

  it('宠物 → 宠物', () => {
    expect(categoryOf(makeTxn({ merchant: '柒哦**店', tradeType: '宠物' })).categoryId).toBe(
      'cat_pet',
    )
  })

  it('文化休闲 → 娱乐', () => {
    expect(
      categoryOf(
        makeTxn({ merchant: 'Sapphire Entertainment (HK) Co.， Limited', tradeType: '文化休闲' }),
      ).categoryId,
    ).toBe('cat_entertainment')
  })

  it('教育培训 → 教育', () => {
    expect(categoryOf(makeTxn({ merchant: '某培训', tradeType: '教育培训' })).categoryId).toBe(
      'cat_education',
    )
  })

  it('置信度低于词典，界面上能看出这是兜底不是定论', () => {
    const byPlatform = categoryOf(makeTxn({ merchant: '米线', tradeType: '餐饮美食' }))
    const byDict = categoryOf(makeTxn({ merchant: '蜜雪冰城' }))
    expect(byPlatform.confidence).toBeLessThan(byDict.confidence)
    expect(byPlatform.confidence).toBeGreaterThan(0.3)
  })
})

describe('平台分类只做兜底', () => {
  it('词典认得商户时用词典，平台分类不抢', () => {
    const result = categoryOf(makeTxn({ merchant: '蜜雪冰城', tradeType: '餐饮美食' }))
    expect(result.categoryId).toBe('cat_food')
    expect(result.subCategoryId).toBe('cat_food_drink')
  })

  it('用户规则优先于平台分类', () => {
    const txn = makeTxn({ merchant: '米线', tradeType: '餐饮美食' })
    const rule = {
      id: 'r1',
      scope: { type: 'merchant' as const, value: '米线' },
      action: 'categorize' as const,
      categoryId: 'cat_other',
      origin: 'user' as const,
      hitCount: 0,
      priority: 0,
      enabled: true,
    }
    expect(classifyTransaction(txn, [rule]).categoryId).toBe('cat_other')
  })

  it('用户已手工指定分类时，平台分类不动它', () => {
    const txn = makeTxn({ merchant: '米线', tradeType: '餐饮美食', categoryId: 'cat_travel' })
    expect(classifyTransaction(txn, []).categoryId).toBe('cat_travel')
  })
})

describe('不映射的分类保持原样', () => {
  it.each(['充值缴费', '商业服务', '生活服务', '其他', '转账红包', '投资理财', '信用借还'])(
    '「%s」不猜，落回 cat_other',
    (platformCategory) => {
      expect(
        categoryOf(makeTxn({ merchant: '某某', tradeType: platformCategory })).categoryId,
      ).toBe('cat_other')
    },
  )
})

describe('不影响其他来源', () => {
  it('微信的「转账」交易类型不会被当成支付宝分类', () => {
    const txn = makeTxn({
      merchant: '张三',
      tradeType: '转账',
      sourceRef: { source: 'wechat', batchId: 'batch', rowNo: 1 },
    })
    expect(categoryOf(txn).categoryId).toBe('cat_other')
  })

  it('通用来源即使交易类型叫「餐饮美食」也不吃这个兜底', () => {
    const txn = makeTxn({
      merchant: '某某店',
      tradeType: '餐饮美食',
      sourceRef: { source: 'generic', batchId: 'batch', rowNo: 1 },
    })
    expect(categoryOf(txn).categoryId).toBe('cat_other')
  })
})