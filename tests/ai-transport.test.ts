import { describe, expect, it } from 'vitest'

import {
  buildAnthropicBody,
  buildOpenAiBody,
  parseAnthropicPayload,
  parseOpenAiPayload,
  readOpenAiChunk,
} from '../src/core/ai/transport'
import type { ChatRequest } from '../src/core/ai/types'

const REQUEST: ChatRequest = {
  model: 'deepseek-flash',
  messages: [
    { role: 'system', content: '你是账本助手' },
    { role: 'user', content: '这个月花了多少' },
  ],
  temperature: 0.3,
}

describe('OpenAI 兼容报文', () => {
  it('把系统提示原样放进 messages，并带上 max_tokens 与思考参数', () => {
    const body = buildOpenAiBody(REQUEST, {
      maxTokens: 2048,
      thinking: { thinking: { type: 'enabled' }, reasoning_effort: 'high' },
      json: false,
    })
    expect(body.messages).toEqual(REQUEST.messages)
    expect(body.max_tokens).toBe(2048)
    expect(body.temperature).toBe(0.3)
    expect(body).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'high' })
  })

  it('json 模式写 response_format', () => {
    const body = buildOpenAiBody({ ...REQUEST, json: true }, { maxTokens: 100 })
    expect(body.response_format).toEqual({ type: 'json_object' })
  })

  it('调用方显式 maxTokens 优先于设置里的上限', () => {
    const body = buildOpenAiBody({ ...REQUEST, maxTokens: 900 }, { maxTokens: 393216 })
    expect(body.max_tokens).toBe(900)
  })
})

describe('Anthropic 报文', () => {
  it('设置上限低于调用方时按设置封顶', () => {
    const body = buildOpenAiBody({ ...REQUEST, maxTokens: 900 }, { maxTokens: 100 })
    expect(body.max_tokens).toBe(100)
  })

  it('system 提到顶层字段，messages 只留对话', () => {
    const body = buildAnthropicBody(REQUEST, { maxTokens: 2048 })
    expect(body.system).toBe('你是账本助手')
    expect(body.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: '这个月花了多少' }] }])
    expect(body.max_tokens).toBe(2048)
  })

  it('多模态内容沿用 image_url 转成 Anthropic 的 image/source 块', () => {
    const body = buildAnthropicBody(
      {
        model: 'claude-haiku-5-5',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: '读这张' },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
            ],
          },
        ],
      },
      { maxTokens: 100 },
    )
    const content = (body.messages as Array<{ content: unknown[] }>)[0]!.content as Array<Record<string, unknown>>
    expect(content[1]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'AAAA' },
    })
  })
})

describe('响应解析', () => {
  it('OpenAI 正常正文与用量', () => {
    const parsed = parseOpenAiPayload(
      JSON.stringify({
        choices: [{ message: { content: '你好' } }],
        usage: { prompt_tokens: 12, completion_tokens: 3 },
      }),
    )
    expect(parsed.content).toBe('你好')
    expect(parsed.usage).toEqual({ promptTokens: 12, completionTokens: 3 })
  })

  it('usage 是 null 时不崩，按没有用量处理', () => {
    const parsed = parseOpenAiPayload(
      JSON.stringify({ choices: [{ message: { content: '你好' } }], usage: null }),
    )
    expect(parsed.content).toBe('你好')
    expect(parsed.usage).toBeUndefined()
  })

  it('Anthropic 非流式正文按分段拼接', () => {
    const parsed = parseAnthropicPayload(
      JSON.stringify({
        content: [
          { type: 'text', text: '这个月' },
          { type: 'text', text: '花了 100' },
        ],
        usage: { input_tokens: 9, output_tokens: 4 },
      }),
    )
    expect(parsed.content).toBe('这个月花了 100')
    expect(parsed.usage).toEqual({ promptTokens: 9, completionTokens: 4 })
  })
})

describe('流式块', () => {
  it('文本增量照常吐出', () => {
    const chunk = readOpenAiChunk(
      JSON.stringify({ choices: [{ delta: { content: '花' } }], usage: null }),
    )
    expect(chunk.delta).toBe('花')
    expect(chunk.usage).toBeUndefined()
  })

  it('最后一帧 usage 为 null 不抛错', () => {
    expect(() => readOpenAiChunk(JSON.stringify({ choices: [], usage: null }))).not.toThrow()
    const chunk = readOpenAiChunk(JSON.stringify({ choices: [], usage: null }))
    expect(chunk.usage).toBeUndefined()
  })

  it('有 usage 时换算成驼峰字段', () => {
    const chunk = readOpenAiChunk(
      JSON.stringify({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 } }),
    )
    expect(chunk.usage).toEqual({ promptTokens: 7, completionTokens: 2 })
  })

  it('坏 JSON 当作空帧，不打断整个流', () => {
    expect(readOpenAiChunk('{oops')).toEqual({ delta: '', usage: undefined })
  })
})
