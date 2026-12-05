/**
 * 对话报文构造与响应解析。
 *
 * 两套协议收在同一处：OpenAI 兼容（绝大多数服务商）与 Anthropic Messages。
 * 这里只做纯数据变换，不碰网络；平台层拿到结果后自己发请求。
 *
 * 用量字段一律按「可能是 null」处理——DeepSeek 等服务的流式最后一帧会发
 * `usage: null`，以前直接读属性会把整条已经成功的回答判成失败。
 */

import type {
  ChatContentPart,
  ChatMessage,
  ChatRequest,
  ChatResponse,
  ChatUsage,
} from './types'

export interface TransportOptions {
  maxTokens?: number
  thinking?: Record<string, unknown> | null
  json?: boolean
  stream?: boolean
}

type Json = Record<string, unknown>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 用量：null / 缺字段都当没有，绝不抛错 */
export function usageOf(raw: unknown): ChatUsage | undefined {
  if (!isRecord(raw)) return undefined
  const prompt = raw.prompt_tokens ?? raw.input_tokens
  const completion = raw.completion_tokens ?? raw.output_tokens
  if (typeof prompt !== 'number' && typeof completion !== 'number') return undefined
  return {
    promptTokens: typeof prompt === 'number' ? prompt : 0,
    completionTokens: typeof completion === 'number' ? completion : 0,
  }
}

function textOfMessageContent(content: ChatMessage['content']): string {
  if (typeof content === 'string') return content
  return content
    .filter((part): part is Extract<ChatContentPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

function openAiContent(content: ChatMessage['content']): unknown {
  return content
}

export function buildOpenAiBody(request: ChatRequest, options: TransportOptions): Json {
  const body: Json = {
    model: request.model,
    messages: request.messages.map((message) => ({
      role: message.role,
      content: openAiContent(message.content),
    })),
  }
  if (request.temperature !== undefined) body.temperature = request.temperature
  const maxTokens =
    request.maxTokens !== undefined && options.maxTokens !== undefined
      ? Math.min(request.maxTokens, options.maxTokens)
      : (request.maxTokens ?? options.maxTokens)
  if (maxTokens !== undefined && maxTokens > 0) body.max_tokens = maxTokens
  if (request.json === true || options.json === true) body.response_format = { type: 'json_object' }
  if (options.thinking !== null && options.thinking !== undefined) Object.assign(body, options.thinking)
  if (options.stream === true) {
    body.stream = true
    body.stream_options = { include_usage: true }
  }
  return body
}

function anthropicPart(part: ChatContentPart): Record<string, unknown> {
  if (part.type === 'text') return { type: 'text', text: part.text }
  const url = part.image_url.url
  const dataUrl = /^data:([^;,]+);base64,(.*)$/i.exec(url)
  if (dataUrl !== null) {
    return {
      type: 'image',
      source: { type: 'base64', media_type: dataUrl[1], data: dataUrl[2] },
    }
  }
  return { type: 'image', source: { type: 'url', url } }
}

function anthropicMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  return messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content:
        typeof message.content === 'string'
          ? [{ type: 'text', text: message.content }]
          : message.content.map(anthropicPart),
    }))
}

export function buildAnthropicBody(request: ChatRequest, options: TransportOptions): Json {
  const system = request.messages
    .filter((message) => message.role === 'system')
    .map((message) => textOfMessageContent(message.content))
    .filter((text) => text !== '')
    .join('\n\n')

  const requested = request.maxTokens ?? options.maxTokens ?? 4096
  const body: Json = {
    model: request.model,
    messages: anthropicMessages(request.messages),
    max_tokens:
      options.maxTokens !== undefined ? Math.min(requested, options.maxTokens) : requested,
  }
  if (system !== '') body.system = system
  if (request.temperature !== undefined) body.temperature = request.temperature
  if (options.thinking !== null && options.thinking !== undefined) Object.assign(body, options.thinking)
  if (options.stream === true) body.stream = true
  return body
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function parseOpenAiPayload(text: string): ChatResponse {
  const parsed = parseJson(text)
  if (!isRecord(parsed)) return { content: '' }
  const choices = parsed.choices
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- choices 来自 any[]，Tree 已用 Array.isArray 守卫
  const choice = Array.isArray(choices) ? choices[0] : undefined
  const message = isRecord(choice) && isRecord(choice.message) ? choice.message : undefined
  const content = message?.content
  return {
    content: typeof content === 'string' ? content : '',
    ...(usageOf(parsed.usage) === undefined ? {} : { usage: usageOf(parsed.usage) }),
  }
}

export function parseAnthropicPayload(text: string): ChatResponse {
  const parsed = parseJson(text)
  if (!isRecord(parsed)) return { content: '' }
  const blocks = parsed.content
  const content = Array.isArray(blocks)
    ? blocks
        .filter((block): block is Json => isRecord(block) && block.type === 'text')
        .map((block) => (typeof block.text === 'string' ? block.text : ''))
        .join('')
    : ''
  const usage = usageOf(parsed.usage)
  return { content, ...(usage === undefined ? {} : { usage }) }
}

export interface StreamChunkResult {
  delta: string
  usage?: ChatUsage
}

/** OpenAI 兼容的一帧 SSE：坏 JSON 当空帧，usage 为 null 当没有 */
export function readOpenAiChunk(payload: string): StreamChunkResult {
  const parsed = parseJson(payload)
  if (!isRecord(parsed)) return { delta: '', usage: undefined }
  const choices = parsed.choices
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- choices 来自 any[]，Tree 已用 Array.isArray 守卫
  const choice = Array.isArray(choices) ? choices[0] : undefined
  const deltaBlock = isRecord(choice) && isRecord(choice.delta) ? choice.delta : undefined
  const delta = typeof deltaBlock?.content === 'string' ? deltaBlock.content : ''
  const usage = usageOf(parsed.usage)
  return { delta, ...(usage === undefined ? {} : { usage }) }
}

/** Anthropic 流帧：正文在 content_block_delta.delta.text，用量分散在 message_start / message_delta */
export function readAnthropicChunk(payload: string): StreamChunkResult {
  const parsed = parseJson(payload)
  if (!isRecord(parsed)) return { delta: '', usage: undefined }
  let delta = ''
  let usage: ChatUsage | undefined
  if (parsed.type === 'content_block_delta' && isRecord(parsed.delta)) {
    if (typeof parsed.delta.text === 'string') delta = parsed.delta.text
  }
  if (parsed.type === 'message_start' && isRecord(parsed.message)) {
    usage = usageOf(parsed.message.usage)
  }
  if (parsed.type === 'message_delta') {
    const next = usageOf(parsed.usage)
    if (next !== undefined) usage = { ...(usage ?? { promptTokens: 0, completionTokens: 0 }), ...next }
  }
  return { delta, ...(usage === undefined ? {} : { usage }) }
}
