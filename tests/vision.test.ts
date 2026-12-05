/**
 * 截图识别：prompt 稳定性、响应容错、草稿 → 原始行、多图编排。
 *
 * 假通道只回固定文本，不发任何网络请求。
 */

import { describe, expect, it } from 'vitest'

import {
  buildVisionPrompt,
  draftsToRecords,
  parseVisionResponse,
  recognizeScreenshots,
  resolveVisionFlow,
  resolveVisionTime,
} from '../src/core/ai/vision'
import { bytesToBase64 } from '../src/core/util/base64'

import type { ChatPort, ChatRequest } from '../src/core/ai/types'
import type { VisionImage } from '../src/core/ai/vision'

const TODAY = '2026-03-10'

function fakePort(reply: (request: ChatRequest, index: number) => string): ChatPort & {
  requests: ChatRequest[]
} {
  const requests: ChatRequest[] = []
  return {
    requests,
    async chat(request: ChatRequest) {
      requests.push(request)
      return { content: reply(request, requests.length - 1) }
    },
  }
}

describe('buildVisionPrompt', () => {
  it('带今天日期、JSON 样例与「不要合并」规则', () => {
    const prompt = buildVisionPrompt(TODAY)
    expect(prompt).toContain(TODAY)
    expect(prompt).toContain('{"t":')
    expect(prompt).toContain('不要合并')
    expect(prompt).toContain('余额')
  })
})

describe('parseVisionResponse', () => {
  it('解析代码块包裹的 JSON，补全只有时间的日期', () => {
    const content = [
      '```json',
      JSON.stringify({
        t: [
          { t: '12:31', m: '瑞幸咖啡', a: '18.00', d: '支出' },
          { t: '2026-03-02 19:05', m: '美团打车', a: 18, d: '支出', n: '快车' },
        ],
      }),
      '```',
    ].join('\n')

    const result = parseVisionResponse(content, { today: TODAY })
    expect(result.drafts).toHaveLength(2)
    expect(result.drafts[0]?.date).toBe(TODAY)
    expect(result.drafts[0]?.occurredAt.startsWith(`${TODAY}T12:31`)).toBe(true)
    expect(result.drafts[0]?.amountCents).toBe(1800)
    expect(result.drafts[1]?.date).toBe('2026-03-02')
    expect(result.drafts[1]?.note).toBe('快车')
  })

  it('接受裸数组与前后废话', () => {
    const content = '识别结果如下：\n[{"m":"便利店","a":"12.5","d":"支出"}]\n以上。'
    const result = parseVisionResponse(content, { today: TODAY })
    expect(result.drafts).toHaveLength(1)
    expect(result.drafts[0]?.amountCents).toBe(1250)
    // 没有时间：按今天 0 点，并提示
    expect(result.drafts[0]?.date).toBe(TODAY)
    expect(result.warnings.join()).toContain('没有识别到时间')
  })

  it('金额为 0 或缺失的行丢掉，其余保留', () => {
    const content = JSON.stringify({
      t: [
        { m: 'A', a: '0' },
        { m: 'B' },
        { m: 'C', a: '9.90' },
      ],
    })
    const result = parseVisionResponse(content, { today: TODAY })
    expect(result.drafts).toHaveLength(1)
    expect(result.drafts[0]?.merchant).toBe('C')
    expect(result.warnings.join()).toContain('2 行金额缺失')
  })

  it('同图内重复的笔只留一条', () => {
    const content = JSON.stringify({
      t: [
        { t: '2026-03-02 12:31', m: '瑞幸', a: '18.00', d: '支出' },
        { t: '2026-03-02 12:31', m: '瑞幸', a: '18.00', d: '支出' },
      ],
    })
    const result = parseVisionResponse(content, { today: TODAY })
    expect(result.drafts).toHaveLength(1)
    expect(result.warnings.join()).toContain('1 笔重复')
  })

  it('不是 JSON 时返回空结果与提示，不抛错', () => {
    const result = parseVisionResponse('这张图里没有交易', { today: TODAY })
    expect(result.drafts).toEqual([])
    expect(result.warnings[0]).toContain('不是 JSON')
  })

  it('空列表合法', () => {
    expect(parseVisionResponse('{"t":[]}', { today: TODAY }).drafts).toEqual([])
  })
})

describe('时间与方向归一', () => {
  it('只有月日时补今年', () => {
    const time = resolveVisionTime('03-02', TODAY)
    expect(time?.slice(0, 10)).toBe('2026-03-02')
  })

  it('认不出的时间返回 null', () => {
    expect(resolveVisionTime('昨天下午', TODAY)).toBeNull()
  })

  it('收支词映射', () => {
    expect(resolveVisionFlow('支出')).toBe('expense')
    expect(resolveVisionFlow('收入')).toBe('income')
    expect(resolveVisionFlow('退款')).toBe('refund')
    expect(resolveVisionFlow('转账')).toBe('transfer')
    expect(resolveVisionFlow('')).toBe('expense')
  })
})

describe('draftsToRecords', () => {
  it('字段名与通用来源对齐，退款带状态，行号连续不撞车', () => {
    const records = draftsToRecords(
      [
        {
          occurredAt: '2026-03-02T12:31:00',
          date: '2026-03-02',
          merchant: '瑞幸',
          merchantKey: '瑞幸',
          amountCents: 1800,
          flowType: 'expense',
          rawText: '{}',
        },
        {
          occurredAt: '2026-03-03T09:00:00',
          date: '2026-03-03',
          merchant: '某店',
          merchantKey: '某店',
          amountCents: 5000,
          flowType: 'refund',
          rawText: '{}',
        },
      ],
      7,
    )

    expect(records.map((record) => record.rowNo)).toEqual([7, 8])
    expect(records[0]?.fields['金额(元)']).toBe('18.00')
    expect(records[0]?.fields['收/支']).toBe('支出')
    expect(records[1]?.fields['收/支']).toBe('收入')
    expect(records[1]?.fields['交易状态']).toBe('已退款')
  })
})

describe('recognizeScreenshots', () => {
  const images: VisionImage[] = [
    { dataUrl: 'data:image/png;base64,AAA', name: 'a.png' },
    { dataUrl: 'data:image/png;base64,BBB', name: 'b.png' },
  ]

  it('逐张请求，多图结果合并去重', async () => {
    const port = fakePort(() =>
      JSON.stringify({
        t: [{ t: '2026-03-02 12:31', m: '瑞幸', a: '18.00', d: '支出' }],
      }),
    )

    const result = await recognizeScreenshots(images, {
      port,
      model: 'vision-model',
      now: () => `${TODAY}T10:00:00+08:00`,
    })

    expect(port.requests).toHaveLength(2)
    expect(result.drafts).toHaveLength(1)
    expect(result.warnings.join()).toContain('重复')

    const content = port.requests[0]?.messages[0]?.content
    expect(Array.isArray(content)).toBe(true)
    if (Array.isArray(content)) {
      expect(content[0]?.type).toBe('text')
      expect(content[1]?.type).toBe('image_url')
    }
  })

  it('单张失败不影响另一张', async () => {
    const port = fakePort((_request, index) => {
      if (index === 0) throw new Error('图片过大')
      return JSON.stringify({ t: [{ m: '便利店', a: '3.00' }] })
    })

    const result = await recognizeScreenshots(images, {
      port,
      model: 'vision-model',
      now: () => `${TODAY}T10:00:00+08:00`,
    })

    expect(result.drafts).toHaveLength(1)
    expect(result.warnings.some((warning) => warning.includes('图片过大'))).toBe(true)
  })

  it('空图片列表不发请求', async () => {
    const port = fakePort(() => '{"t":[]}')
    const result = await recognizeScreenshots([], { port, model: 'm' })
    expect(result.batches).toBe(0)
    expect(port.requests).toHaveLength(0)
  })
})

describe('bytesToBase64', () => {
  it('与 Buffer 输出一致（含填充）', () => {
    for (const text of ['', 'a', 'ab', 'abc', '账单截图']) {
      const bytes = new TextEncoder().encode(text)
      expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'))
    }
  })
})
