import { describe, expect, it } from 'vitest'

import {
  BUILTIN_CATEGORIES,
  MERCHANT_DICT,
  classifyTransaction,
  getCategoryById,
  getChildCategories,
  matchRule,
} from '../src/core/classify'
import type { Rule, RuleScope, Txn } from '../src/core/model/types'

// ============================================================
// 测试数据工厂
// ============================================================

function txn(overrides: Partial<Txn> = {}): Txn {
  return {
    id: 'txn_1',
    batchId: 'batch_1',
    occurredAt: '2026-03-02T12:00:00+08:00',
    date: '2026-03-02',
    amountCents: 3200,
    direction: 'out',
    flowType: 'expense',
    merchant: '星巴克',
    merchantKey: '星巴克',
    tags: [],
    sourceRef: { source: 'wechat', batchId: 'batch_1', rowNo: 2 },
    externalId: null,
    fingerprint: 'fp_1',
    dedupKey: 'wechat|txn_1',
    ...overrides,
  }
}

function rule(scope: RuleScope, overrides: Partial<Rule> = {}): Rule {
  return {
    id: 'rule_1',
    scope,
    action: 'categorize',
    categoryId: 'cat_food',
    origin: 'user',
    hitCount: 0,
    priority: 0,
    enabled: true,
    ...overrides,
  }
}

/** 13 个一级分类 ID（12 支出 + 1 收入），与需求逐字对应，顺序无关。 */
const TOP_IDS = [
  'cat_food',
  'cat_transport',
  'cat_shopping',
  'cat_housing',
  'cat_telecom',
  'cat_entertainment',
  'cat_medical',
  'cat_education',
  'cat_social',
  'cat_pet',
  'cat_travel',
  'cat_other',
  'cat_income',
]

/** 12 个支出大类：内置词典只覆盖这些。 */
const EXPENSE_TOP_IDS = TOP_IDS.filter((id) => id !== 'cat_income')

/** 需求点名的词典关键词，必须全部存在。 */
const REQUIRED_DICT_KEYS = [
  // 外卖
  '美团外卖',
  '饿了么',
  // 咖啡
  '星巴克',
  '瑞幸',
  'manner',
  '库迪',
  // 快餐
  '麦当劳',
  '肯德基',
  '汉堡王',
  '必胜客',
  // 便利店
  '7-11',
  '全家',
  '罗森',
  '美宜佳',
  // 商超
  '盒马',
  '永辉',
  '沃尔玛',
  '山姆',
  '大润发',
  // 电商
  '淘宝',
  '天猫',
  '京东',
  '拼多多',
  '抖音商城',
  // 出行
  '滴滴',
  '高德打车',
  '地铁',
  '公交',
  '12306',
  '携程',
  '飞猪',
  // 加油
  '中石化',
  '中石油',
  // 视频音乐
  '爱奇艺',
  '腾讯视频',
  '优酷',
  'b站',
  '网易云音乐',
  'qq音乐',
  // 通讯
  '中国移动',
  '中国联通',
  '中国电信',
  // 医疗
  '医院',
  '药房',
  '大药房',
  '口腔',
  // 宠物
  '宠物医院',
  '宠物店',
  // 房租物业
  '房租',
  '物业费',
  '水费',
  '电费',
  '燃气费',
]

// ============================================================
// matchRule
// ============================================================

describe('matchRule', () => {
  it('没有规则时返回 null', () => {
    expect(matchRule(txn(), [])).toBeNull()
  })

  it('只看 enabled 的规则：禁用的高优先级规则不参与命中', () => {
    const disabled = rule(
      { type: 'merchant', value: '星巴克' },
      { id: 'rule_disabled', priority: 100, categoryId: 'cat_shopping', enabled: false },
    )
    const enabled = rule(
      { type: 'merchant', value: '星巴克' },
      { id: 'rule_enabled', priority: 1, categoryId: 'cat_food' },
    )
    expect(matchRule(txn(), [disabled, enabled])).toBe(enabled)
  })

  it('按 priority 降序：高优先级排在数组后面也先命中', () => {
    const low = rule(
      { type: 'merchant', value: '星巴克' },
      { id: 'rule_low', priority: 10, categoryId: 'cat_shopping' },
    )
    const high = rule(
      { type: 'merchant', value: '星巴克' },
      { id: 'rule_high', priority: 20, categoryId: 'cat_food' },
    )
    expect(matchRule(txn(), [low, high])).toBe(high)
    expect(matchRule(txn(), [high, low])).toBe(high)
  })

  it('同 priority 按 id 升序稳定排序', () => {
    const b = rule({ type: 'merchant', value: '星巴克' }, { id: 'rule_b', priority: 5 })
    const a = rule({ type: 'merchant', value: '星巴克' }, { id: 'rule_a', priority: 5 })
    expect(matchRule(txn(), [b, a])).toBe(a)
    expect(matchRule(txn(), [a, b])).toBe(a)
  })

  it('merchant：merchantKey 包含 value（小写比较）', () => {
    const r = rule({ type: 'merchant', value: 'STARBUCKS' })
    expect(matchRule(txn({ merchant: '星巴克咖啡', merchantKey: 'starbucks coffee' }), [r])).toBe(r)
  })

  it('merchant：只看 merchantKey，不看 merchant 原文', () => {
    const r = rule({ type: 'merchant', value: '星巴克' })
    expect(matchRule(txn({ merchant: '星巴克门店', merchantKey: 'starbucks' }), [r])).toBeNull()
  })

  it('keyword：merchant / description / note 拼接后包含 value', () => {
    const byMerchant = rule({ type: 'keyword', value: '美团' })
    expect(
      matchRule(txn({ merchant: '美团外卖', merchantKey: '美团外卖' }), [byMerchant]),
    ).toBe(byMerchant)

    const byDescription = rule({ type: 'keyword', value: '黄焖鸡' })
    expect(
      matchRule(txn({ merchant: '美团', merchantKey: '美团', description: '黄焖鸡米饭' }), [
        byDescription,
      ]),
    ).toBe(byDescription)

    const byNote = rule({ type: 'keyword', value: '团建' })
    expect(matchRule(txn({ note: '公司团建' }), [byNote])).toBe(byNote)
  })

  it('keyword：不包含则不命中', () => {
    const r = rule({ type: 'keyword', value: '不存在的词' })
    expect(matchRule(txn(), [r])).toBeNull()
  })

  it('regex：对拼接文本做正则匹配', () => {
    const r = rule({ type: 'regex', value: '^星巴克.*咖啡$' })
    expect(matchRule(txn({ merchant: '星巴克甄选咖啡' }), [r])).toBe(r)
  })

  it('regex：非法正则跳过该规则且不抛错', () => {
    const bad = rule(
      { type: 'regex', value: '([' },
      { id: 'rule_bad', priority: 100, categoryId: 'cat_other' },
    )
    const good = rule(
      { type: 'merchant', value: '星巴克' },
      { id: 'rule_good', categoryId: 'cat_food' },
    )
    expect(() => matchRule(txn(), [bad, good])).not.toThrow()
    expect(matchRule(txn(), [bad, good])).toBe(good)
  })

  it('amount：minCents / maxCents 为闭区间', () => {
    const r = rule({ type: 'amount', minCents: 1000, maxCents: 3200 }, { categoryId: 'cat_other' })
    expect(matchRule(txn({ amountCents: 1000 }), [r])).toBe(r)
    expect(matchRule(txn({ amountCents: 3200 }), [r])).toBe(r)
    expect(matchRule(txn({ amountCents: 999 }), [r])).toBeNull()
    expect(matchRule(txn({ amountCents: 3201 }), [r])).toBeNull()
  })

  it('amount：单边界与无边界', () => {
    const minOnly = rule({ type: 'amount', minCents: 5000 }, { categoryId: 'cat_other' })
    expect(matchRule(txn({ amountCents: 5000 }), [minOnly])).toBe(minOnly)
    expect(matchRule(txn({ amountCents: 4999 }), [minOnly])).toBeNull()

    const maxOnly = rule({ type: 'amount', maxCents: 100 }, { categoryId: 'cat_other' })
    expect(matchRule(txn({ amountCents: 100 }), [maxOnly])).toBe(maxOnly)
    expect(matchRule(txn({ amountCents: 101 }), [maxOnly])).toBeNull()

    const any = rule({ type: 'amount' }, { categoryId: 'cat_other' })
    expect(matchRule(txn({ amountCents: 0 }), [any])).toBe(any)
  })

  it('全部规则都不命中时返回 null', () => {
    const rules = [
      rule({ type: 'merchant', value: '不存在' }, { id: 'r1' }),
      rule({ type: 'keyword', value: '也不存在' }, { id: 'r2' }),
      rule({ type: 'regex', value: '^nope$' }, { id: 'r3' }),
      rule({ type: 'amount', minCents: 999999 }, { id: 'r4' }),
    ]
    expect(matchRule(txn(), rules)).toBeNull()
  })
})

// ============================================================
// classifyTransaction
// ============================================================

describe('classifyTransaction', () => {
  it('用户规则带二级分类时一并返回（记住商户要能记到二级）', () => {
    const userRule = rule(
      { type: 'merchant', value: '清岗涧卫生室' },
      { categoryId: 'cat_medical', subCategoryId: 'cat_medical_clinic' },
    )
    const t = txn({ merchant: '清岗涧卫生室', merchantKey: '清岗涧卫生室' })

    const result = classifyTransaction(t, [userRule])
    expect(result.categoryId).toBe('cat_medical')
    expect(result.subCategoryId).toBe('cat_medical_clinic')
    expect(result.confidence).toBe(0.98)
    expect(result.origin).toBe('rule')
  })

  it('用户规则优先于词典，命中 categorize 时置信 0.98', () => {
    const userRule = rule(
      { type: 'merchant', value: '星巴克' },
      { id: 'rule_user', priority: 10, categoryId: 'cat_shopping' },
    )
    expect(classifyTransaction(txn(), [userRule])).toEqual({
      categoryId: 'cat_shopping',
      confidence: 0.98,
      origin: 'rule',
    })
  })

  it('词典精确命中：星巴克 → 餐饮 / 咖啡，置信 0.95', () => {
    expect(classifyTransaction(txn(), [])).toEqual({
      categoryId: 'cat_food',
      subCategoryId: 'cat_food_coffee',
      confidence: 0.95,
      origin: 'dict',
    })
  })

  it('词典包含命中（merchantKey 包含 key）只给 0.82，进黄区复核', () => {
    const t = txn({ merchant: '盒马鲜生(上海店)', merchantKey: '盒马鲜生(上海店)' })
    expect(classifyTransaction(t, [])).toEqual({
      categoryId: 'cat_food',
      subCategoryId: 'cat_food_grocery',
      confidence: 0.82,
      origin: 'dict',
    })
  })

  it('多个 key 同时命中时取最长 key（爱奇艺会员年卡 → 会员订阅）', () => {
    const t = txn({ merchant: '爱奇艺会员年卡', merchantKey: '爱奇艺会员年卡' })
    expect(classifyTransaction(t, [])).toEqual({
      categoryId: 'cat_entertainment',
      subCategoryId: 'cat_entertainment_subscription',
      confidence: 0.82,
      origin: 'dict',
    })
  })

  it('关键词命中（merchantKey 未命中、merchant 原文包含）置信 0.85', () => {
    const t = txn({ merchant: '星巴克咖啡', merchantKey: '' })
    expect(classifyTransaction(t, [])).toEqual({
      categoryId: 'cat_food',
      subCategoryId: 'cat_food_coffee',
      confidence: 0.85,
      origin: 'dict',
    })
  })

  it('merchantKey 与原文不同时仍可走关键词命中', () => {
    const t = txn({ merchant: '星巴克咖啡', merchantKey: '门店消费' })
    expect(classifyTransaction(t, [])).toEqual({
      categoryId: 'cat_food',
      subCategoryId: 'cat_food_coffee',
      confidence: 0.85,
      origin: 'dict',
    })
  })

  it('完全认不出来时兜底 cat_other，置信 0.3', () => {
    expect(classifyTransaction(txn({ merchant: '张三', merchantKey: '张三' }), [])).toEqual({
      categoryId: 'cat_other',
      confidence: 0.3,
      origin: 'fallback',
    })
  })

  it('非法正则不影响分类，继续走词典', () => {
    const bad = rule({ type: 'regex', value: '(' }, { priority: 100, categoryId: 'cat_other' })
    expect(() => classifyTransaction(txn(), [bad])).not.toThrow()
    expect(classifyTransaction(txn(), [bad])).toEqual({
      categoryId: 'cat_food',
      subCategoryId: 'cat_food_coffee',
      confidence: 0.95,
      origin: 'dict',
    })
  })

  it('规则动作不是 categorize 时不参与分类，继续走词典', () => {
    const dropRule = rule(
      { type: 'merchant', value: '星巴克' },
      { action: 'drop', dropReason: 'refunded', categoryId: undefined },
    )
    expect(classifyTransaction(txn(), [dropRule])).toEqual({
      categoryId: 'cat_food',
      subCategoryId: 'cat_food_coffee',
      confidence: 0.95,
      origin: 'dict',
    })
  })

  it('categorize 规则缺 categoryId 时跳过，继续走词典', () => {
    const broken = rule(
      { type: 'merchant', value: '星巴克' },
      { priority: 50, categoryId: undefined },
    )
    expect(classifyTransaction(txn(), [broken])).toEqual({
      categoryId: 'cat_food',
      subCategoryId: 'cat_food_coffee',
      confidence: 0.95,
      origin: 'dict',
    })
  })

  it('用户已指定 categoryId 时直接返回，置信 1.0，origin=rule', () => {
    const t = txn({
      merchant: '星巴克',
      merchantKey: '星巴克',
      categoryId: 'cat_travel',
      subCategoryId: 'cat_travel_hotel',
    })
    const userRule = rule({ type: 'merchant', value: '星巴克' }, { categoryId: 'cat_shopping' })
    expect(classifyTransaction(t, [userRule])).toEqual({
      categoryId: 'cat_travel',
      subCategoryId: 'cat_travel_hotel',
      confidence: 1,
      origin: 'rule',
    })
  })

  it('用户 categoryId 只有空白字符时视为未指定', () => {
    const t = txn({ categoryId: '   ', subCategoryId: undefined })
    expect(classifyTransaction(t, [])).toEqual({
      categoryId: 'cat_food',
      subCategoryId: 'cat_food_coffee',
      confidence: 0.95,
      origin: 'dict',
    })
  })

  it('支持注入自定义词典', () => {
    const custom = [{ key: '测试商户', categoryId: 'cat_other', subCategoryId: 'cat_other_misc' }]
    const t = txn({ merchant: '测试商户', merchantKey: '测试商户' })
    expect(classifyTransaction(t, [], custom)).toEqual({
      categoryId: 'cat_other',
      subCategoryId: 'cat_other_misc',
      confidence: 0.95,
      origin: 'dict',
    })
  })
})

// ============================================================
// 按 flowType 分流（收入不碰支出词典）
// ============================================================

describe('按 flowType 分流', () => {
  function incomeTxn(overrides: Partial<Txn> = {}): Txn {
    return txn({ flowType: 'income', direction: 'in', ...overrides })
  }

  it('收入 + 商户含「拼多多」+ 商品含「现金红包」→ 红包收入，绝不是购物', () => {
    const t = incomeTxn({ merchant: '拼多多', merchantKey: '拼多多', description: '打开拼多多，领更多现金红包' })
    const result = classifyTransaction(t, [])

    expect(result.categoryId).toBe('cat_income_redpacket')
    expect(result.categoryId).not.toBe('cat_shopping')
    expect(result.confidence).toBe(0.9)
    expect(result.origin).toBe('dict')
  })

  it('真实形态：商户名本身就是「打开拼多多，领更多现金红包」→ 红包收入', () => {
    const t = incomeTxn({
      merchant: '打开拼多多，领更多现金红包',
      merchantKey: '打开拼多多，领更多现金红包',
    })

    expect(classifyTransaction(t, []).categoryId).toBe('cat_income_redpacket')
  })

  it('收入 + 商户「某公司」+ 商品「工资」→ 工资收入', () => {
    const t = incomeTxn({ merchant: '某公司', merchantKey: '某公司', description: '工资' })

    expect(classifyTransaction(t, [])).toEqual({
      categoryId: 'cat_income_salary',
      confidence: 0.9,
      origin: 'dict',
    })
  })

  it('收入关键词各自归位：奖金 / 收益 / 返利 / 利息', () => {
    const cases: [string, string][] = [
      ['年终奖金', 'cat_income_bonus'],
      ['理财收益', 'cat_income_invest'],
      ['返利到账', 'cat_income_redpacket'],
      ['活期利息', 'cat_income_invest'],
    ]
    for (const [text, expected] of cases) {
      const t = incomeTxn({ merchant: '某平台', merchantKey: '某平台', description: text })
      expect(classifyTransaction(t, []).categoryId).toBe(expected)
    }
  })

  it('收入什么都认不出 → 其他收入，置信 0.8', () => {
    const t = incomeTxn({ merchant: '张三', merchantKey: '张三' })

    expect(classifyTransaction(t, [])).toEqual({
      categoryId: 'cat_income_other',
      confidence: 0.8,
      origin: 'dict',
    })
  })

  it('收入分类不设二级分类', () => {
    const result = classifyTransaction(
      incomeTxn({ merchant: '某公司', merchantKey: '某公司', description: '工资' }),
      [],
    )

    expect('subCategoryId' in result).toBe(false)
    expect(result.subCategoryId).toBeUndefined()
  })

  it('支出行为完全不变：支出 + 拼多多 → 购物', () => {
    const t = txn({
      merchant: '拼多多',
      merchantKey: '拼多多',
      description: '打开拼多多，领更多现金红包',
    })

    expect(classifyTransaction(t, [])).toEqual({
      categoryId: 'cat_shopping',
      confidence: 0.95,
      origin: 'dict',
    })
  })

  it('transfer 不分类：空 categoryId，不碰支出词典', () => {
    const t = txn({
      flowType: 'transfer',
      direction: 'out',
      merchant: '拼多多',
      merchantKey: '拼多多',
    })

    expect(classifyTransaction(t, [])).toEqual({
      categoryId: '',
      confidence: 0,
      origin: 'fallback',
    })
  })

  it('收入也先走用户规则（显式分类最优先）', () => {
    const userRule = rule({ type: 'merchant', value: '拼多多' }, { categoryId: 'cat_income_bonus' })
    const t = incomeTxn({ merchant: '拼多多', merchantKey: '拼多多', description: '现金红包' })

    expect(classifyTransaction(t, [userRule])).toEqual({
      categoryId: 'cat_income_bonus',
      confidence: 0.98,
      origin: 'rule',
    })
  })

  it('收入 + 用户已指定 categoryId → 直接返回，置信 1', () => {
    const t = incomeTxn({
      merchant: '拼多多',
      merchantKey: '拼多多',
      categoryId: 'cat_income_redpacket',
    })

    expect(classifyTransaction(t, [])).toEqual({
      categoryId: 'cat_income_redpacket',
      confidence: 1,
      origin: 'rule',
    })
  })
})

// ============================================================
// 交易类型直出分类（微信红包）
// ============================================================

describe('交易类型直出分类', () => {
  /**
   * 微信红包的商户名是「发给某某」，光看名字只会落进「商户未识别」。
   * 真正说明它是什么的是「交易类型」那一列。
   */
  it('微信红包（单发）→ 人情>红包', () => {
    const result = classifyTransaction(
      txn({
        merchant: '发给冰玉 (不困.)',
        merchantKey: '发给冰玉(不困.)',
        tradeType: '微信红包（单发）',
        amountCents: 8800,
      }),
      [],
    )

    expect(result.categoryId).toBe('cat_social')
    expect(result.subCategoryId).toBe('cat_social_redpacket')
    expect(result.origin).toBe('rule')
  })

  it('微信红包（群红包）→ 人情>红包', () => {
    const result = classifyTransaction(
      txn({
        merchant: '群红包',
        merchantKey: '群红包',
        tradeType: '微信红包（群红包）',
      }),
      [],
    )

    expect(result.subCategoryId).toBe('cat_social_redpacket')
  })

  it('微信红包-退款 → 人情>红包（退款继承原消费的分类）', () => {
    const result = classifyTransaction(
      txn({
        merchant: '发给某某',
        merchantKey: '发给某某',
        tradeType: '微信红包-退款',
        flowType: 'refund',
        direction: 'in',
      }),
      [],
    )

    expect(result.subCategoryId).toBe('cat_social_redpacket')
  })

  it('「转账-退款」不出分类：转账本来就不分类', () => {
    const result = classifyTransaction(
      txn({
        merchant: '',
        merchantKey: '',
        tradeType: '转账-退款',
        flowType: 'transfer',
        direction: 'in',
      }),
      [],
    )

    expect(result.categoryId).toBe('')
  })

  it('交易类型对不上时不影响原有词典路径', () => {
    const result = classifyTransaction(
      txn({ merchant: '星巴克', merchantKey: '星巴克', tradeType: '商户消费' }),
      [],
    )

    expect(result.categoryId).toBe('cat_food')
    expect(result.subCategoryId).toBe('cat_food_coffee')
    expect(result.origin).toBe('dict')
  })

  it('用户规则仍然优先于交易类型', () => {
    const userRule = rule({ type: 'merchant', value: '发给冰玉' }, { categoryId: 'cat_social_gift' })
    const result = classifyTransaction(
      txn({
        merchant: '发给冰玉',
        merchantKey: '发给冰玉',
        tradeType: '微信红包（单发）',
      }),
      [userRule],
    )

    expect(result.categoryId).toBe('cat_social_gift')
    expect(result.origin).toBe('rule')
    expect(result.confidence).toBe(0.98)
  })
})

// ============================================================
// 内置分类树
// ============================================================

describe('内置分类树', () => {
  const tops = BUILTIN_CATEGORIES.filter((c) => c.parentId === undefined)

  it('恰好 13 个一级分类（12 支出 + 1 收入），ID 与需求一致', () => {
    expect(tops).toHaveLength(13)
    expect(tops.map((c) => c.id).sort()).toEqual([...TOP_IDS].sort())
  })

  it('一级 order 为 1..13', () => {
    expect(tops.map((c) => c.order).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 13 }, (_, i) => i + 1),
    )
  })

  it('全部是内置、可见分类，ID 唯一、name 非空', () => {
    const ids = BUILTIN_CATEGORIES.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)

    for (const c of BUILTIN_CATEGORIES) {
      expect(c.builtin).toBe(true)
      expect(c.hidden).toBe(false)
      expect(['expense', 'income']).toContain(c.kind)
      expect(c.name.trim().length).toBeGreaterThan(0)
      expect(Number.isInteger(c.order)).toBe(true)
    }
  })

  it('原有 59 个支出分类保持不变', () => {
    const expenses = BUILTIN_CATEGORIES.filter((c) => c.kind === 'expense')
    expect(expenses).toHaveLength(63)
  })

  it('2026-11 补的四个二级分类：税费 / 社保 / 软件服务 / 装修建材', () => {
    const expected: Array<[string, string, string]> = [
      ['cat_other_tax', '税费', 'cat_other'],
      ['cat_other_social_insurance', '社保', 'cat_other'],
      ['cat_other_software', '软件服务', 'cat_other'],
      ['cat_housing_renovation', '装修建材', 'cat_housing'],
    ]
    for (const [id, name, parentId] of expected) {
      const cat = getCategoryById(id)
      expect(cat, `${id} 应存在`).toBeDefined()
      expect(cat?.name).toBe(name)
      expect(cat?.parentId).toBe(parentId)
      expect(cat?.kind).toBe('expense')
    }
  })

  it('二级分类的 parentId 都指向存在的一级大类', () => {
    for (const c of BUILTIN_CATEGORIES) {
      if (c.parentId === undefined) continue
      expect(TOP_IDS).toContain(c.parentId)
      const parent = getCategoryById(c.parentId)
      expect(parent).toBeDefined()
      expect(parent?.parentId).toBeUndefined()
    }
  })

  it('每个一级大类至少 2 个二级分类', () => {
    for (const top of tops) {
      expect(getChildCategories(top.id).length).toBeGreaterThanOrEqual(2)
    }
  })

  it('餐饮 / 交通 / 购物 / 娱乐 满足最低二级分类要求', () => {
    expect(getChildCategories('cat_food').map((c) => c.name)).toEqual(
      expect.arrayContaining(['外卖', '堂食', '咖啡', '零食', '买菜']),
    )
    expect(getChildCategories('cat_transport').map((c) => c.name)).toEqual(
      expect.arrayContaining(['公交地铁', '打车', '加油', '停车', '火车飞机']),
    )
    expect(getChildCategories('cat_shopping').map((c) => c.name)).toEqual(
      expect.arrayContaining(['日用', '数码', '服饰', '美妆']),
    )
    expect(getChildCategories('cat_entertainment').map((c) => c.name)).toEqual(
      expect.arrayContaining(['影视', '游戏', '会员订阅', '运动']),
    )
  })

  it('其余支出类各 2~5 个二级分类', () => {
    const detailed = new Set([
      'cat_food',
      'cat_transport',
      'cat_shopping',
      'cat_entertainment',
      'cat_income',
    ])
    for (const top of tops) {
      if (detailed.has(top.id)) continue
      const count = getChildCategories(top.id).length
      expect(count).toBeGreaterThanOrEqual(2)
      expect(count).toBeLessThanOrEqual(5)
    }
  })

  it('getChildCategories 按 order 升序，未知 ID 安全返回', () => {
    const children = getChildCategories('cat_food')
    expect(children.map((c) => c.order)).toEqual(
      children.map((c) => c.order).slice().sort((a, b) => a - b),
    )
    expect(getCategoryById('cat_nope')).toBeUndefined()
    expect(getChildCategories('cat_nope')).toEqual([])
  })
})

// ============================================================
// 收入分类（12 个支出大类之外的收入树）
// ============================================================

describe('收入分类', () => {
  it('cat_income 是一级收入分类，order 13', () => {
    const income = getCategoryById('cat_income')
    expect(income).toBeDefined()
    expect(income?.kind).toBe('income')
    expect(income?.parentId).toBeUndefined()
    expect(income?.order).toBe(13)
    expect(getChildCategories('cat_income')).toHaveLength(5)
  })

  it('getChildCategories(cat_income) 返回工资/奖金/红包收入/理财收益/其他收入', () => {
    const children = getChildCategories('cat_income')
    expect(children.map((c) => c.id)).toEqual([
      'cat_income_salary',
      'cat_income_bonus',
      'cat_income_redpacket',
      'cat_income_invest',
      'cat_income_other',
    ])
    expect(children.map((c) => c.name)).toEqual(['工资', '奖金', '红包收入', '理财收益', '其他收入'])
    expect(children.map((c) => c.order)).toEqual([1, 2, 3, 4, 5])
    for (const child of children) {
      expect(child.parentId).toBe('cat_income')
      expect(child.kind).toBe('income')
    }
  })

  it('收入类至少 5 个，且 kind 全是 income', () => {
    const incomes = BUILTIN_CATEGORIES.filter((c) => c.kind === 'income')
    expect(incomes.length).toBeGreaterThanOrEqual(5)
    for (const income of incomes) {
      expect(income.id.startsWith('cat_income')).toBe(true)
      expect(income.builtin).toBe(true)
      expect(income.hidden).toBe(false)
    }
  })

  it('不为退款单独设分类（退款走 flowType=refund）', () => {
    const refundLike = BUILTIN_CATEGORIES.filter(
      (c) => c.name.includes('退款') || c.id.includes('refund'),
    )
    expect(refundLike).toEqual([])
  })
})

// ============================================================
// MERCHANT_DICT 一致性校验
// ============================================================

describe('MERCHANT_DICT 一致性', () => {
  it('至少 100 条', () => {
    expect(MERCHANT_DICT.length).toBeGreaterThanOrEqual(100)
  })

  it('key 唯一、非空、小写、无空白', () => {
    const keys = MERCHANT_DICT.map((e) => e.key)
    expect(new Set(keys).size).toBe(keys.length)

    for (const entry of MERCHANT_DICT) {
      expect(entry.key.length).toBeGreaterThan(0)
      expect(entry.key).toBe(entry.key.toLowerCase())
      expect(entry.key).not.toMatch(/\s/)
    }
  })

  it('每个 categoryId 都是已存在的一级大类', () => {
    for (const entry of MERCHANT_DICT) {
      const category = getCategoryById(entry.categoryId)
      expect(category).toBeDefined()
      expect(category?.parentId).toBeUndefined()
    }
  })

  it('每个 subCategoryId 都存在且挂对父级', () => {
    for (const entry of MERCHANT_DICT) {
      if (entry.subCategoryId === undefined) continue
      const sub = getCategoryById(entry.subCategoryId)
      expect(sub).toBeDefined()
      expect(sub?.parentId).toBe(entry.categoryId)
    }
  })

  it('覆盖需求点名的常见商户 / 关键词', () => {
    const keys = new Set(MERCHANT_DICT.map((e) => e.key))
    const missing = REQUIRED_DICT_KEYS.filter((key) => !keys.has(key))
    expect(missing).toEqual([])
  })

  it('12 个支出大类都有词典条目，词典不碰收入分类', () => {
    const covered = new Set(MERCHANT_DICT.map((e) => e.categoryId))
    const missing = EXPENSE_TOP_IDS.filter((id) => !covered.has(id))
    expect(missing).toEqual([])
    expect(covered.has('cat_income')).toBe(false)
  })
})
