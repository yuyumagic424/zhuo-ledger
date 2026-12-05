/**
 * Obsidian 侧的 AI 通道：两套协议、流式兜底、模型列表、连通性测试。
 *
 * 为什么默认不用 `fetch`：Obsidian 渲染进程有 CORS 限制，直连第三方 API 会被拦；
 * `requestUrl` 走主进程没有这个限制，桌面与移动行为一致。流式只有 fetch 能给增量，
 * 打不通就退回 requestUrl 一次性给全文。
 *
 * 报文构造与响应解析都在 `core/ai/transport`（纯函数、可单测）；这里只负责
 * 发请求、拼 URL、按协议挑解析器。用量字段的 null 防呆也在 core 里。
 */

import { requestUrl } from 'obsidian'

import type { ChatPort, ChatRequest, ChatResponse } from '../core/ai/types'
import {
  buildAnthropicBody,
  buildOpenAiBody,
  parseAnthropicPayload,
  parseOpenAiPayload,
  readAnthropicChunk,
  readOpenAiChunk,
} from '../core/ai/transport'
import type { AiRuntimeConfig } from '../core/ai/providers'
import { t } from '../i18n/strings'

const DEFAULT_TIMEOUT_MS = 60_000
const STREAM_TIMEOUT_MS = 180_000
const MODELS_TIMEOUT_MS = 8_000

function describeFailure(status: number, body: string): string {
  if (status === 401 || status === 403) return t('err.api.badKey', { status })
  if (status === 402) return t('err.api.noBalance', { status })
  if (status === 429) return t('err.api.rateLimit', { status })
  if (status >= 500) return t('err.api.server', { status })
  const detail = body.trim().slice(0, 200)
  return detail === '' ? t('err.api.http', { status }) : t('err.api.httpDetail', { status, detail })
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(t('err.api.timeout', { seconds: Math.round(timeoutMs / 1000) })))
    }, timeoutMs)
    promise.then(
      (value) => {
        window.clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        window.clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}

/** 自定义请求头：一行一个 `Header: value`，空行与没冒号的行忽略 */
export function parseExtraHeaders(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const index = line.indexOf(':')
    if (index <= 0) continue
    const name = line.slice(0, index).trim()
    const value = line.slice(index + 1).trim()
    if (name !== '' && value !== '') out[name] = value
  }
  return out
}

function urlOf(config: AiRuntimeConfig): string {
  const base = config.endpoint.replace(/\/+$/, '')
  return config.protocol === 'anthropic' ? `${base}/messages` : `${base}/chat/completions`
}

function headersOf(config: AiRuntimeConfig): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...parseExtraHeaders(config.customHeaders),
  }
  if (config.protocol === 'anthropic') {
    headers['x-api-key'] = config.apiKey
    headers['anthropic-version'] = '2023-06-01'
  } else if (config.apiKey !== '') {
    headers.Authorization = `Bearer ${config.apiKey}`
  }
  return headers
}

function bodyOf(request: ChatRequest, config: AiRuntimeConfig, stream: boolean): Record<string, unknown> {
  const options = {
    maxTokens: config.maxTokens,
    thinking: config.thinking,
    stream,
  }
  const normalized: ChatRequest = { ...request, model: request.model.trim() !== '' ? request.model : config.model }
  return config.protocol === 'anthropic'
    ? buildAnthropicBody(normalized, options)
    : buildOpenAiBody(normalized, options)
}

function parsePayload(protocol: AiRuntimeConfig['protocol'], text: string): ChatResponse {
  return protocol === 'anthropic' ? parseAnthropicPayload(text) : parseOpenAiPayload(text)
}

function parseChunk(protocol: AiRuntimeConfig['protocol'], payload: string): { delta: string; usage?: ChatResponse['usage'] } {
  return protocol === 'anthropic' ? readAnthropicChunk(payload) : readOpenAiChunk(payload)
}

export function createAiChatPort(config: AiRuntimeConfig): ChatPort {
  const ensureConfigured = (): void => {
    if (config.endpoint === '') throw new Error(t('err.api.noEndpoint'))
    if (config.model.trim() === '') throw new Error(t('err.api.noModel'))
    if (config.providerId !== 'ollama' && config.providerId !== 'lmstudio' && config.apiKey === '') {
      throw new Error(t('err.api.noKey'))
    }
  }

  async function chat(request: ChatRequest): Promise<ChatResponse> {
    ensureConfigured()
    const response = await withTimeout(
      requestUrl({
        url: urlOf(config),
        method: 'POST',
        headers: headersOf(config),
        body: JSON.stringify(bodyOf(request, config, false)),
        throw: false,
      }),
      DEFAULT_TIMEOUT_MS,
    )
    if (response.status < 200 || response.status >= 300) {
      throw new Error(describeFailure(response.status, response.text))
    }
    const parsed = parsePayload(config.protocol, response.text)
    if (parsed.content.trim() === '') throw new Error(t('err.api.empty'))
    return parsed
  }

  async function stream(request: ChatRequest, onDelta: (delta: string) => void): Promise<ChatResponse> {
    ensureConfigured()
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), Math.max(DEFAULT_TIMEOUT_MS, STREAM_TIMEOUT_MS))

    let response: Response
    try {
      response = await window.fetch(urlOf(config), {
        method: 'POST',
        headers: headersOf(config),
        body: JSON.stringify(bodyOf(request, config, true)),
        signal: controller.signal,
      })
    } catch {
      window.clearTimeout(timer)
      const fallback = await chat(request)
      onDelta(fallback.content)
      return fallback
    }
    window.clearTimeout(timer)

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(describeFailure(response.status, text))
    }
    if (response.body === null) {
      const fallback = await chat(request)
      onDelta(fallback.content)
      return fallback
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let content = ''
    let usage: ChatResponse['usage']

    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, '').trim()
          buffer = buffer.slice(newline + 1)
          newline = buffer.indexOf('\n')
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (payload === '' || payload === '[DONE]') continue
          const chunk = parseChunk(config.protocol, payload)
          if (chunk.delta !== '') {
            content += chunk.delta
            onDelta(chunk.delta)
          }
          if (chunk.usage !== undefined) usage = chunk.usage
        }
      }
    } finally {
      reader.releaseLock()
    }

    if (content.trim() === '') {
      const fallback = await chat(request)
      onDelta(fallback.content)
      return fallback
    }
    return usage === undefined ? { content } : { content, usage }
  }

  return { chat, stream }
}

// ============================================================
// 模型列表与连通性测试
// ============================================================

export interface ModelOption {
  id: string
  detail?: string
}

function modelIdsOf(providerId: string, raw: unknown): string[] {
  if (typeof raw !== 'object' || raw === null) return []
  const record = raw as { data?: unknown; models?: unknown }
  if (providerId === 'ollama') {
    const list = record.models
    if (!Array.isArray(list)) return []
    return list
      .map((item) => (typeof item === 'object' && item !== null ? typeof (item as { name?: unknown }).name === 'string' ? (item as { name: string }).name : '' : ''))
      .filter((id) => id !== '')
  }
  const list = record.data
  if (!Array.isArray(list)) return []
  return list
    .map((item) => (typeof item === 'object' && item !== null ? typeof (item as { id?: unknown }).id === 'string' ? (item as { id: string }).id : '' : ''))
    .filter((id) => id !== '')
}

/** 拉某家的模型列表：Ollama 读 /api/tags，其余走 OpenAI 兼容 /models */
export async function fetchProviderModels(config: AiRuntimeConfig): Promise<ModelOption[]> {
  const base = config.endpoint.replace(/\/+$/, '')
  const url =
    config.providerId === 'ollama'
      ? `${base.replace(/\/v1$/, '')}/api/tags`
      : config.protocol === 'anthropic'
        ? `${base}/models`
        : `${base}/models`

  const response = await withTimeout(
    requestUrl({ url, method: 'GET', headers: headersOf(config), throw: false }),
    MODELS_TIMEOUT_MS,
  )
  if (response.status < 200 || response.status >= 300) {
    throw new Error(describeFailure(response.status, response.text))
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(response.text)
  } catch {
    throw new Error(t('err.api.notJson'))
  }
  const ids = modelIdsOf(config.providerId, parsed)
  if (ids.length === 0) throw new Error(t('err.api.noModels'))
  return ids.sort((a, b) => a.localeCompare(b)).map((id) => ({ id, detail: config.label }))
}

/** 发一次极小请求确认地址、密钥、模型都通；成功返回模型回复 */
export async function testAiConnection(config: AiRuntimeConfig): Promise<string> {
  const port = createAiChatPort(config)
  const reply = await port.chat({
    model: config.model,
    messages: [{ role: 'user', content: '这是一次连通性测试。请只回复两个字母：OK' }],
    maxTokens: 256,
    temperature: 0,
  })
  return reply.content.trim()
}
