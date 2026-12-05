import { describe, expect, it } from 'vitest'

import {
  aiClassifyTxns,
  applySuggestions,
  buildClassifyPrompt,
  parseClassifyResponse,
  parseSuggestionCache,
  serializeSuggestions,
  suggestionKey,
} from '../src/core/ai'
import type { AiSuggestion, ChatPort, ChatRequest, ChatResponse, MenuEntry } from '../src/core/ai'
import { BUILTIN_CATEGORIES, getCategoryById } from '../src/core/classify'
import type { Decision, Txn } from '../src/core/model/types'

// ============================================================
// 测试数据工厂
// ============================================================

function txn(overrides: Partial<Txn> = {}): Txn {
  return {
    id: 'txn_1',
    batchId: 'batch_1',
    occurredAt: '2026-03-02T12:00:00+08:00',
    date: '2026-03-02',
    amountCents: 1500,
    direction: 'out',
    flowType: 'expense',
    merchant: '天豪',
    merchantKey: '天豪',
    categoryId: 'cat_other',
    tags: [],
    sourceRef: { source: 'wechat', batchId: 'batch_1', rowNo: 2 },
    externalId: null,
    fingerprint: 'fp_1',
    dedupKey: 'wechat|txn_1',
    ...overrides,
  }
}

function acceptUnknown(txnId: string, overrides: Partial<Decision> = {}): Decision {
  return {
    txnId,
    action: 'accept',
    confidence: 0.3,
    origin: 'rule',
    locked: false,
    state: 'pending',
    issueGroup: 'merchant_unknown',
    reasonText: '商户未识别，分类待确认',
    ...overrides,
  }
}

function suggestion(overrides: Partial<AiSuggestion> = {}): AiSuggestion {
  return {
    merchantKey: '天豪',
    flowType: 'expense',
    categoryId: 'cat_food',
    subCategoryId: 'cat_food_dinein',
    confidence: 0.8,
    model: 'test-model',
    createdAt: '2026-03-02T12:00:00.000Z',
    ...overrides,
  }
}

/** 手写菜单，编号与 buildClassifyPrompt 的约定一致：1 起 */
const MENU: MenuEntry[] = [
  { id: 'cat_food', categoryId: 'cat_food', label: '餐饮' },
  { id: 'cat_food_dinein', categoryId: 'cat_food', subCategoryId: 'cat_food_dinein', label: '餐饮>堂食' },
  { id: 'cat_entertainment_game', categoryId: 'cat_entertainment', subCategoryId: 'cat_entertainment_game', label: '娱乐>游戏' },
  { id: 'cat_medical_clinic', categoryId: 'cat_medical', subCategoryId: 'cat_medical_clinic', label: '医疗>门诊' },
]

/** 记录每次请求，按脚本返回响应的假通道 */
function fakePort(
  reply: (req: ChatRequest, callIndex: number) => string | Error,
): ChatPort & { calls: ChatRequest[] } {
  const calls: ChatRequest[] = []
  return {
    calls,
    async chat(req: ChatRequest): Promise<ChatResponse> {
      const index = calls.length
      calls.push(req)
      const out = reply(req, index)
      if (out instanceof Error) throw out
      return { content: out }
    },
  }
}

const NOW = '2026-03-02T12:00:00.000Z'

const ITEMS = [
  { merchantKey: '天豪', merchant: '天豪', flowType: 'expense' as const },
  { merchantKey: 'valve', merchant: 'Valve', flowType: 'expense' as const },
  { merchantKey: '清岗涧卫生室', merchant: '清岗涧卫生室', flowType: 'expense' as const },
]

// ============================================================
// prompt 构造
// ============================================================

describe('buildClassifyPrompt', () => {
  const cats = BUILTIN_CATEGORIES.filter((c) => c.kind === 'expense')

  it('菜单按编号列出，编号从 1 开始连续，数量等于支出分类数', () => {
    const built = buildClassifyPrompt(
      [{ merchantKey: '天豪', merchant: '天豪', flowType: 'expense' }],
      cats,
    )

    const menuLines = built.prompt.split('\n').filter((line) => /^\d+\. /.test(line))
    expect(menuLines).toHaveLength(cats.length)
    expect(menuLines[0]).toMatch(/^1\. /)
    expect(menuLines[cats.length - 1]).toMatch(new RegExp(`^${cats.length}\\. `))
    expect(built.menu).toHaveLength(cats.length)
  })

  it('二级分类进菜单时拆成一级 + 二级', () => {
    const built = buildClassifyPrompt([], cats)
    const takeout = built.menu.find((e) => e.id === 'cat_food_takeout')

    expect(takeout?.categoryId).toBe('cat_food')
    expect(takeout?.subCategoryId).toBe('cat_food_takeout')
    expect(takeout?.label).toBe('餐饮>外卖')
  })

  it('菜单含新增的四个分类', () => {
    const built = buildClassifyPrompt([], cats)
    const labels = built.menu.map((e) => e.label)

    expect(labels).toContain('其他>税费')
    expect(labels).toContain('其他>社保')
    expect(labels).toContain('其他>软件服务')
    expect(labels).toContain('居住>装修建材')
  })

  it('商户逐行编号，带上商户名与备注', () => {
    const built = buildClassifyPrompt(
      [
        {
          merchantKey: '清岗涧卫生室',
          merchant: '清岗涧卫生室',
          description: '收款方备注:二维码收款',
          flowType: 'expense',
        },
        { merchantKey: 'valve', merchant: 'Valve', description: 'Steam Purchase', flowType: 'expense' },
      ],
      cats,
    )

    expect(built.prompt).toContain('1|清岗涧卫生室|收款方备注:二维码收款')
    expect(built.prompt).toContain('2|Valve|Steam Purchase')
    expect(built.items).toHaveLength(2)
    expect(built.items[0]!.merchantKey).toBe('清岗涧卫生室')
  })

  it('交易类型也进 prompt（红包只靠名字认不出）', () => {
    const built = buildClassifyPrompt(
      [
        {
          merchantKey: '发给冰玉',
          merchant: '发给冰玉',
          tradeType: '微信红包（单发）',
          flowType: 'expense',
        },
      ],
      cats,
    )
    expect(built.prompt).toContain('微信红包（单发）')
  })

  it('商户名里的竖线与换行不破坏行格式', () => {
    const built = buildClassifyPrompt(
      [{ merchantKey: 'a|b', merchant: 'a|b\nc', flowType: 'expense' }],
      cats,
    )
    expect(built.prompt).toContain('1|a b c|')
    expect(built.prompt).not.toContain('|a|b|')
  })

  it('要求模型只输出 JSON，判不出来填 0', () => {
    const built = buildClassifyPrompt([], cats)
    expect(built.prompt).toContain('填 0')
    expect(built.prompt).toContain('JSON')
  })

  it('点明「公司全称看不出业务」也要填 0', () => {
    // 真实错例：「许昌中新瑞林网络科技有限公司」被分成了「医疗>体检」。
    // 模型看到「公司」就想给个分类，必须单独把它按住。
    const built = buildClassifyPrompt([], cats)
    expect(built.prompt).toContain('公司全称')
  })

  it('不含收入分类（收入由确定性规则处理）', () => {
    const built = buildClassifyPrompt([], BUILTIN_CATEGORIES)
    expect(built.menu.some((e) => e.id.startsWith('cat_income'))).toBe(false)
  })
})

// ============================================================
// 响应解析
// ============================================================

describe('parseClassifyResponse', () => {
  it('标准 JSON 映射回商户，编号换成分类', () => {
    const out = parseClassifyResponse(
      '{"r":[{"i":1,"c":2},{"i":2,"c":3},{"i":3,"c":4}]}',
      ITEMS,
      MENU,
    )

    expect(out).toHaveLength(3)
    expect(out[0]).toMatchObject({
      merchantKey: '天豪',
      categoryId: 'cat_food',
      subCategoryId: 'cat_food_dinein',
    })
    expect(out[1]).toMatchObject({
      merchantKey: 'valve',
      categoryId: 'cat_entertainment',
      subCategoryId: 'cat_entertainment_game',
    })
    expect(out[2]).toMatchObject({
      merchantKey: '清岗涧卫生室',
      categoryId: 'cat_medical',
      subCategoryId: 'cat_medical_clinic',
    })
  })

  it('c=0 记为弃权（categoryId 为 null），不是缺项', () => {
    const out = parseClassifyResponse('{"r":[{"i":1,"c":0},{"i":2,"c":3}]}', ITEMS, MENU)

    expect(out).toHaveLength(3)
    expect(out.find((s) => s.merchantKey === '天豪')?.categoryId).toBeNull()
    expect(out.find((s) => s.merchantKey === 'valve')?.categoryId).toBe('cat_entertainment')
    // 模型没提到的商户也按弃权处理，不能凭空补分类
    expect(out.find((s) => s.merchantKey === '清岗涧卫生室')?.categoryId).toBeNull()
  })

  it('编号越界记弃权，不抛错', () => {
    const out = parseClassifyResponse('{"r":[{"i":1,"c":999},{"i":2,"c":-3}]}', ITEMS, MENU)
    expect(out.every((s) => s.categoryId === null)).toBe(true)
  })

  it('容忍 markdown 代码块包裹', () => {
    const out = parseClassifyResponse('```json\n{"r":[{"i":1,"c":2}]}\n```', ITEMS, MENU)
    expect(out[0]!.subCategoryId).toBe('cat_food_dinein')
  })

  it('容忍裸数组（模型没套 r 键）', () => {
    const out = parseClassifyResponse('[{"i":1,"c":2}]', ITEMS, MENU)
    expect(out[0]!.subCategoryId).toBe('cat_food_dinein')
  })

  it('完全不是 JSON 时全部弃权，不抛错', () => {
    const out = parseClassifyResponse('我不知道该怎么分类', ITEMS, MENU)
    expect(out).toHaveLength(3)
    expect(out.every((s) => s.categoryId === null)).toBe(true)
  })

  it('缺 i 或 c 的项跳过，不影响其他项', () => {
    const out = parseClassifyResponse('{"r":[{"i":1},{"c":3},{"i":2,"c":3}]}', ITEMS, MENU)
    expect(out.find((s) => s.merchantKey === 'valve')?.categoryId).toBe('cat_entertainment')
    expect(out.find((s) => s.merchantKey === '天豪')?.categoryId).toBeNull()
  })

  it('一级分类不带 subCategoryId', () => {
    const out = parseClassifyResponse('{"r":[{"i":1,"c":1}]}', ITEMS, MENU)
    expect(out[0]!.categoryId).toBe('cat_food')
    expect(out[0]!.subCategoryId).toBeUndefined()
  })
})

// ============================================================
// 缓存序列化
// ============================================================

describe('缓存序列化', () => {
  it('往返一致；弃权不落缓存', () => {
    const kept = suggestion()
    const abstained = suggestion({ merchantKey: 'valve', categoryId: null })
    const text = serializeSuggestions([kept, abstained])

    // 弃权是「模型不知道」，不是结论：写进缓存会让新增分类对老商户永不生效
    expect(parseSuggestionCache(text)).toEqual([kept])
  })

  it('缓存键带版本号，旧版缓存不会顶替新结果', () => {
    expect(suggestionKey('expense', '天豪')).toBe('v2\u0000expense\u0000天豪')
  })

  it('坏行跳过，不影响好行', () => {
    const good = JSON.stringify(suggestion())
    const text = [good, '{坏行', '', 'null', '123'].join('\n')

    expect(parseSuggestionCache(text)).toHaveLength(1)
  })

  it('空文本返回空数组', () => {
    expect(parseSuggestionCache('')).toEqual([])
  })

  it('缺字段的旧记录不吞（避免拿到 undefined 分类）', () => {
    const text = JSON.stringify({ merchantKey: 'x' })
    expect(parseSuggestionCache(text)).toEqual([])
  })
})

// ============================================================
// 编排
// ============================================================

describe('aiClassifyTxns', () => {
  const cats = BUILTIN_CATEGORIES

  it('同一商户名只问一次（4 笔 2 个商户 → 1 次请求 2 个条目）', async () => {
    const txns = [
      txn({ id: 't1' }),
      txn({ id: 't2' }),
      txn({ id: 't3' }),
      txn({ id: 't4', merchant: 'Valve', merchantKey: 'valve' }),
    ]
    const port = fakePort(() => '{"r":[{"i":1,"c":2},{"i":2,"c":3}]}')

    const result = await aiClassifyTxns(txns, {
      port,
      model: 'test-model',
      categories: cats,
      now: () => NOW,
    })

    expect(port.calls).toHaveLength(1)
    expect(result.suggestions).toHaveLength(2)
    expect(result.suggestions.map((s) => s.merchantKey).sort()).toEqual(['valve', '天豪'])
  })

  it('缓存命中的商户不再发请求', async () => {
    const port = fakePort(() => '{"r":[{"i":1,"c":2}]}')

    const result = await aiClassifyTxns([txn()], {
      port,
      model: 'test-model',
      categories: cats,
      cache: [suggestion()],
      now: () => NOW,
    })

    expect(port.calls).toHaveLength(0)
    expect(result.suggestions[0]!.categoryId).toBe('cat_food')
    expect(result.fromCache).toBe(1)
    expect(result.batches).toBe(0)
  })

  it('转账与空商户名不送 AI', async () => {
    const port = fakePort(() => '{"r":[]}')

    const result = await aiClassifyTxns(
      [
        txn({ id: 't1', flowType: 'transfer', merchant: '某人', merchantKey: '某人' }),
        txn({ id: 't2', merchant: '', merchantKey: '' }),
        txn({ id: 't3' }),
      ],
      { port, model: 'test-model', categories: cats, now: () => NOW },
    )

    expect(result.suggestions).toHaveLength(1)
    expect(result.suggestions[0]!.merchantKey).toBe('天豪')
  })

  it('超过 batchSize 时按批切分', async () => {
    const txns = Array.from({ length: 7 }, (_, i) =>
      txn({ id: `t${i}`, merchant: `商户${i}`, merchantKey: `商户${i}` }),
    )
    const port = fakePort(() => '{"r":[]}')

    const result = await aiClassifyTxns(txns, {
      port,
      model: 'test-model',
      categories: cats,
      batchSize: 3,
      now: () => NOW,
    })

    expect(port.calls).toHaveLength(3)
    expect(result.batches).toBe(3)
  })

  it('一批失败不影响其他批（warning 记录，不抛错）', async () => {
    const txns = Array.from({ length: 4 }, (_, i) =>
      txn({ id: `t${i}`, merchant: `商户${i}`, merchantKey: `商户${i}` }),
    )
    const port = fakePort((_req, index) => {
      if (index === 0) return new Error('网络炸了')
      return '{"r":[{"i":1,"c":2}]}'
    })

    const result = await aiClassifyTxns(txns, {
      port,
      model: 'test-model',
      categories: cats,
      batchSize: 2,
      now: () => NOW,
    })

    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain('网络炸了')
    // 第二批照常解析（菜单编号 2 = 餐饮>外卖）
    expect(result.suggestions.some((s) => s.subCategoryId === 'cat_food_takeout')).toBe(true)
  })

  it('模型回了不存在的分类编号 → 弃权，不写分类', async () => {
    const port = fakePort(() => '{"r":[{"i":1,"c":999}]}')

    const result = await aiClassifyTxns([txn()], {
      port,
      model: 'test-model',
      categories: cats,
      now: () => NOW,
    })

    expect(result.suggestions[0]!.categoryId).toBeNull()
  })

  it('进度回调按批推进，最后一批等于总数', async () => {
    const seen: Array<[number, number]> = []
    const txns = Array.from({ length: 5 }, (_, i) =>
      txn({ id: `t${i}`, merchant: `商户${i}`, merchantKey: `商户${i}` }),
    )

    await aiClassifyTxns(txns, {
      port: fakePort(() => '{"r":[]}'),
      model: 'test-model',
      categories: cats,
      batchSize: 2,
      now: () => NOW,
      onProgress: (done, total) => seen.push([done, total]),
    })

    expect(seen).toHaveLength(3)
    expect(seen[seen.length - 1]).toEqual([5, 5])
  })

  it('同一个商户名在不同 flowType 下分开问（支出和退款是两回事）', async () => {
    const txns = [
      txn({ id: 't1' }),
      txn({ id: 't2', flowType: 'refund', direction: 'in' }),
    ]
    const port = fakePort(() => '{"r":[]}')

    const result = await aiClassifyTxns(txns, {
      port,
      model: 'test-model',
      categories: cats,
      now: () => NOW,
    })

    expect(result.suggestions).toHaveLength(2)
    expect(port.calls).toHaveLength(1)
  })

  it('请求里带上模型名与 JSON 约束', async () => {
    const port = fakePort(() => '{"r":[]}')
    await aiClassifyTxns([txn()], { port, model: 'deepseek-flash', categories: cats, now: () => NOW })

    const req = port.calls[0]!
    expect(req.model).toBe('deepseek-flash')
    expect(req.json).toBe(true)
    expect(req.messages).toHaveLength(1)
  })

  it('AI 对退款弃权时，继承同商户支出的分类', async () => {
    // 真实数据里 Valve 的 3 笔支出被判成「娱乐>游戏」，
    // 同名的 3 笔退款模型却给了 0。退款冲销的是同一笔消费，分类必须一致，
    // 退回到「其他」会让支出和退款落到两个分类里，统计直接对不上。
    const txns = [
      txn({ id: 'spend', merchant: 'Valve', merchantKey: 'valve' }),
      txn({
        id: 'refund',
        merchant: 'Valve',
        merchantKey: 'valve',
        flowType: 'refund',
        direction: 'in',
      }),
    ]
    const port = fakePort(() => '{"r":[{"i":1,"c":3},{"i":2,"c":0}]}')

    const result = await aiClassifyTxns(txns, {
      port,
      model: 'test-model',
      categories: cats,
      now: () => NOW,
    })

    const spend = result.suggestions.find((s) => s.flowType === 'expense')
    const refund = result.suggestions.find((s) => s.flowType === 'refund')

    expect(spend?.categoryId).toBe('cat_food')
    expect(refund?.categoryId).toBe('cat_food')
    expect(refund?.subCategoryId).toBe('cat_food_dinein')
  })

  it('AI 自己给了退款分类时不覆盖', async () => {
    const txns = [
      txn({ id: 'spend', merchant: '星巴克', merchantKey: '星巴克' }),
      txn({
        id: 'refund',
        merchant: '星巴克',
        merchantKey: '星巴克',
        flowType: 'refund',
        direction: 'in',
      }),
    ]
    // 支出选 2（餐饮>外卖），退款选 4（娱乐>游戏）——模型自相矛盾，但它明确给了答案
    const port = fakePort(() => '{"r":[{"i":1,"c":3},{"i":2,"c":4}]}')

    const result = await aiClassifyTxns(txns, {
      port,
      model: 'test-model',
      categories: cats,
      now: () => NOW,
    })

    expect(result.suggestions.find((s) => s.flowType === 'refund')?.subCategoryId).toBe(
      'cat_food_coffee',
    )
  })
})

// ============================================================
// 结果应用
// ============================================================

describe('applySuggestions', () => {
  it('给「商户未识别」的行填上分类，仍是黄区（置信 0.8）', () => {
    const t = txn()
    const d = acceptUnknown(t.id)

    const out = applySuggestions([t], [d], [suggestion()])

    expect(out.txns[0]!.categoryId).toBe('cat_food')
    expect(out.txns[0]!.subCategoryId).toBe('cat_food_dinein')
    expect(out.decisions[0]!.origin).toBe('ai')
    expect(out.decisions[0]!.confidence).toBe(0.8)
    expect(out.decisions[0]!.reasonText).toContain('堂食')
  })

  it('AI 弃权时不动分类，只把理由说清楚', () => {
    const t = txn()
    const d = acceptUnknown(t.id)

    const out = applySuggestions([t], [d], [suggestion({ categoryId: null, subCategoryId: undefined })])

    expect(out.txns[0]!.categoryId).toBe('cat_other')
    expect(out.decisions[0]!.origin).toBe('rule')
    expect(out.decisions[0]!.confidence).toBe(0.3)
    expect(out.decisions[0]!.reasonText).toContain('认不出')
  })

  it('只改 accept 的行：drop / merge / unknown 一律不碰', () => {
    const t = txn()
    for (const action of ['drop', 'merge', 'unknown'] as const) {
      const out = applySuggestions(
        [t],
        [acceptUnknown(t.id, { action, issueGroup: undefined })],
        [suggestion()],
      )
      expect(out.txns[0]!.categoryId).toBe('cat_other')
      expect(out.decisions[0]!.action).toBe(action)
    }
  })

  it('用户已锁定的行不覆盖', () => {
    const t = txn()
    const out = applySuggestions([t], [acceptUnknown(t.id, { locked: true })], [suggestion()])

    expect(out.txns[0]!.categoryId).toBe('cat_other')
  })

  it('不是「商户未识别」组的行不碰（例如疑似重复）', () => {
    const t = txn()
    const out = applySuggestions(
      [t],
      [acceptUnknown(t.id, { issueGroup: 'dup_suspect' })],
      [suggestion()],
    )

    expect(out.txns[0]!.categoryId).toBe('cat_other')
  })

  it('来源与商户都对不上时静默跳过', () => {
    const t = txn({ merchantKey: '别的商户' })
    const out = applySuggestions([t], [acceptUnknown(t.id)], [suggestion()])

    expect(out.txns[0]!.categoryId).toBe('cat_other')
  })

  it('分类名从分类树取，二级分类带父级路径', () => {
    const out = applySuggestions(
      [txn()],
      [acceptUnknown('txn_1')],
      [
        suggestion({
          categoryId: 'cat_housing',
          subCategoryId: 'cat_housing_renovation',
        }),
      ],
    )

    expect(out.txns[0]!.subCategoryId).toBe('cat_housing_renovation')
    expect(out.decisions[0]!.reasonText).toContain('装修建材')
    expect(getCategoryById('cat_housing_renovation')?.name).toBe('装修建材')
  })

  it('AI 给的分类 ID 不在分类树里时忽略（防模型编造）', () => {
    const t = txn()
    const out = applySuggestions(
      [t],
      [acceptUnknown(t.id)],
      [suggestion({ categoryId: 'cat_made_up', subCategoryId: undefined })],
    )

    expect(out.txns[0]!.categoryId).toBe('cat_other')
    expect(out.decisions[0]!.origin).toBe('rule')
  })

  it('返回新对象，不改入参（导入结果要能回滚）', () => {
    const t = txn()
    const d = acceptUnknown(t.id)
    const out = applySuggestions([t], [d], [suggestion()])

    expect(t.categoryId).toBe('cat_other')
    expect(d.origin).toBe('rule')
    expect(out.txns[0]).not.toBe(t)
    expect(out.decisions[0]).not.toBe(d)
  })
})
