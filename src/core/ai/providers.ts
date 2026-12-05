/**
 * AI 服务商注册表与解析。
 *
 * 这一层是纯数据 + 纯函数，不 import obsidian，也不发请求：
 * 设置面板、请求体构造、连通性测试都从这里取「这家用哪个端点、哪个模型、
 * 多长的输出上限、思考参数怎么发」，避免同一件事在几处各写一份。
 *
 * 重点是「按服务商分别存」：密钥、模型、最大输出、思考档位都挂在服务商 id 下，
 * 切换服务商不互相覆盖。账单插件默认只跟 bz Reader 借配置，不强迫用户再填一遍。
 */

import { locale } from '../../i18n/strings'

import type { ChatResponse } from './types'

export type AiProtocol = 'openai' | 'anthropic'

export interface AiThinkingLevel {
  value: string
  label: string
  labelEn: string
  body: Record<string, unknown> | null
}

export interface AiProviderDescriptor {
  id: string
  label: string
  labelEn: string
  protocol?: AiProtocol
  endpoint: string
  model: string
  defaultMaxTokens: number
  maxOutputCap?: number
  /** 旧设置里的单键（只有 DeepSeek 还留着账单的 aiApiKey），其余走 aiApiKeys 表 */
  apiKeyKey?: string
  apiKeyLabel: string
  apiKeyLabelEn: string
  apiKeyDesc?: string
  apiKeyDescEn?: string
  thinking?: { levels: AiThinkingLevel[] }
}

export interface AiSettingsLike {
  aiProvider?: string
  aiApiKeys?: Record<string, string>
  aiCustomEndpoint?: string
  aiCustomApiKey?: string
  aiCustomProtocol?: string
  aiCustomHeaders?: string
  aiModelOverrides?: Record<string, string>
  aiMaxTokensOverrides?: Record<string, number>
  aiThinkingOverrides?: Record<string, string>
  /** 旧版账单的三件套，仅迁移时读 */
  aiEndpoint?: string
  aiApiKey?: string
  aiModel?: string
}

export const DEFAULT_AI_PROVIDER = 'deepseek'
export const DEFAULT_AI_MODEL = 'deepseek-flash'

const THINK_AUTO: AiThinkingLevel = { value: 'auto', label: '跟随模型默认', labelEn: 'Model default', body: null }
const THINK_OFF: AiThinkingLevel = { value: 'off', label: '关闭（省 token）', labelEn: 'Off', body: null }
const THINK_LOW: AiThinkingLevel = { value: 'low', label: '低', labelEn: 'Low', body: null }
const THINK_MEDIUM: AiThinkingLevel = { value: 'medium', label: '中', labelEn: 'Medium', body: null }
const THINK_HIGH: AiThinkingLevel = { value: 'high', label: '高', labelEn: 'High', body: null }
const THINK_MAX: AiThinkingLevel = { value: 'max', label: '最高', labelEn: 'Max', body: null }

const SAFE_DEFAULT_MAX_TOKENS = 32768

/**
 * 18 家常用服务商，顺序即设置页下拉顺序。
 *
 * 端点与默认模型照 bz Reader / bz Review 的同一张表；插件没列出的服务商从
 * 「自定义」接，不必为加一家发一版。
 */
export const AI_PROVIDER_REGISTRY: AiProviderDescriptor[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    labelEn: 'DeepSeek',
    endpoint: 'https://api.deepseek.com',
    model: DEFAULT_AI_MODEL,
    defaultMaxTokens: 393216,
    maxOutputCap: 393216,
    apiKeyKey: 'aiApiKey',
    apiKeyLabel: 'DeepSeek 密钥',
    apiKeyLabelEn: 'DeepSeek API key',
    apiKeyDesc: 'DeepSeek 官方的接口密钥',
    apiKeyDescEn: 'API key from DeepSeek',
    thinking: {
      levels: [
        THINK_AUTO,
        { ...THINK_OFF, body: { thinking: { type: 'disabled' } } },
        { ...THINK_LOW, body: { thinking: { type: 'enabled' }, reasoning_effort: 'low' } },
        { ...THINK_HIGH, body: { thinking: { type: 'enabled' }, reasoning_effort: 'high' } },
        { ...THINK_MAX, body: { thinking: { type: 'enabled' }, reasoning_effort: 'max' } },
      ],
    },
  },
  {
    id: 'zhipu-plan',
    label: '智谱 Plan',
    labelEn: 'Zhipu Plan',
    endpoint: 'https://open.bigmodel.cn/api/coding/paas/v4',
    model: 'glm-5.3-flash',
    defaultMaxTokens: 131072,
    maxOutputCap: 131072,
    apiKeyLabel: '智谱 Plan 密钥',
    apiKeyLabelEn: 'Zhipu Plan API key',
    apiKeyDesc: '智谱 Coding 套餐的接口密钥',
    apiKeyDescEn: 'API key for the Zhipu coding plan',
    thinking: {
      levels: [
        THINK_AUTO,
        { ...THINK_LOW, body: { reasoning_effort: 'low' } },
        { ...THINK_HIGH, body: { reasoning_effort: 'high' } },
        { ...THINK_MAX, body: { reasoning_effort: 'max' } },
      ],
    },
  },
  {
    id: 'ollama',
    label: 'Ollama（本地）',
    labelEn: 'Ollama (local)',
    endpoint: 'http://localhost:11434/v1',
    model: 'llama3.1',
    defaultMaxTokens: 8192,
    apiKeyLabel: 'Ollama 密钥',
    apiKeyLabelEn: 'Ollama API key',
    apiKeyDesc: '本地服务无需密钥',
    apiKeyDescEn: 'Not needed for a local server',
    thinking: {
      levels: [
        THINK_AUTO,
        { ...THINK_OFF, body: { reasoning_effort: 'none' } },
        { ...THINK_LOW, body: { reasoning_effort: 'low' } },
        { ...THINK_MEDIUM, body: { reasoning_effort: 'medium' } },
        { ...THINK_HIGH, body: { reasoning_effort: 'high' } },
      ],
    },
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    labelEn: 'Zhipu GLM',
    endpoint: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-5.3-flash',
    defaultMaxTokens: 131072,
    maxOutputCap: 131072,
    apiKeyLabel: '智谱 GLM 密钥',
    apiKeyLabelEn: 'Zhipu GLM API key',
    apiKeyDesc: '智谱开放平台的接口密钥',
    apiKeyDescEn: 'API key from Zhipu',
  },
  {
    id: 'qwen',
    label: '通义千问',
    labelEn: 'Qwen',
    endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen3.8-flash',
    defaultMaxTokens: 131072,
    maxOutputCap: 131072,
    apiKeyLabel: '通义千问密钥',
    apiKeyLabelEn: 'Qwen API key',
    apiKeyDesc: '阿里云百炼的接口密钥',
    apiKeyDescEn: 'API key from Alibaba Cloud Model Studio',
  },
  {
    id: 'kimi',
    label: 'Kimi',
    labelEn: 'Kimi',
    endpoint: 'https://api.moonshot.cn/v1',
    model: 'kimi-k3',
    defaultMaxTokens: SAFE_DEFAULT_MAX_TOKENS,
    maxOutputCap: 1048576,
    apiKeyLabel: 'Kimi 密钥',
    apiKeyLabelEn: 'Kimi API key',
    apiKeyDesc: '月之暗面开放平台的接口密钥',
    apiKeyDescEn: 'API key from Moonshot',
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    labelEn: 'SiliconFlow',
    endpoint: 'https://api.siliconflow.cn/v1',
    model: 'zai-org/GLM-5.3-Flash',
    defaultMaxTokens: 131072,
    maxOutputCap: 131072,
    apiKeyLabel: '硅基流动密钥',
    apiKeyLabelEn: 'SiliconFlow API key',
    apiKeyDesc: '硅基流动的接口密钥',
    apiKeyDescEn: 'API key from SiliconFlow',
  },
  {
    id: 'volcengine',
    label: '火山方舟',
    labelEn: 'Volcengine Ark',
    endpoint: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seed-2-1-pro-260628',
    defaultMaxTokens: SAFE_DEFAULT_MAX_TOKENS,
    maxOutputCap: 256000,
    apiKeyLabel: '火山方舟密钥',
    apiKeyLabelEn: 'Volcengine Ark API key',
    apiKeyDesc: '火山引擎方舟的接口密钥',
    apiKeyDescEn: 'API key from Volcengine Ark',
  },
  {
    id: 'stepfun',
    label: '阶跃星辰',
    labelEn: 'StepFun',
    endpoint: 'https://api.stepfun.com/v1',
    model: 'step-3.7-flash',
    defaultMaxTokens: SAFE_DEFAULT_MAX_TOKENS,
    maxOutputCap: 256000,
    apiKeyLabel: '阶跃星辰密钥',
    apiKeyLabelEn: 'StepFun API key',
    apiKeyDesc: '阶跃星辰开放平台的接口密钥',
    apiKeyDescEn: 'API key from StepFun',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    labelEn: 'OpenAI',
    endpoint: 'https://api.openai.com/v1',
    model: 'gpt-6-luna',
    defaultMaxTokens: 128000,
    maxOutputCap: 128000,
    apiKeyLabel: 'OpenAI 密钥',
    apiKeyLabelEn: 'OpenAI API key',
    apiKeyDesc: 'OpenAI 官方平台的接口密钥',
    apiKeyDescEn: 'API key from OpenAI',
  },
  {
    id: 'anthropic',
    label: 'Claude（Anthropic）',
    labelEn: 'Claude (Anthropic)',
    protocol: 'anthropic',
    endpoint: 'https://api.anthropic.com/v1',
    model: 'claude-haiku-5-5',
    defaultMaxTokens: 128000,
    maxOutputCap: 128000,
    apiKeyLabel: 'Claude 密钥',
    apiKeyLabelEn: 'Claude API key',
    apiKeyDesc: 'Anthropic 官方平台的接口密钥',
    apiKeyDescEn: 'API key from Anthropic',
  },
  {
    id: 'google',
    label: 'Google Gemini',
    labelEn: 'Google Gemini',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-3.8-flash',
    defaultMaxTokens: 65536,
    maxOutputCap: 65536,
    apiKeyLabel: 'Gemini 密钥',
    apiKeyLabelEn: 'Gemini API key',
    apiKeyDesc: 'Google AI Studio 的接口密钥',
    apiKeyDescEn: 'API key from Google AI Studio',
  },
  {
    id: 'xai',
    label: 'xAI Grok',
    labelEn: 'xAI Grok',
    endpoint: 'https://api.x.ai/v1',
    model: 'grok-4.7',
    defaultMaxTokens: SAFE_DEFAULT_MAX_TOKENS,
    maxOutputCap: 500000,
    apiKeyLabel: 'xAI 密钥',
    apiKeyLabelEn: 'xAI API key',
    apiKeyDesc: 'xAI 控制台的接口密钥',
    apiKeyDescEn: 'API key from the xAI console',
  },
  {
    id: 'mistral',
    label: 'Mistral',
    labelEn: 'Mistral',
    endpoint: 'https://api.mistral.ai/v1',
    model: 'mistral-large-4',
    defaultMaxTokens: SAFE_DEFAULT_MAX_TOKENS,
    maxOutputCap: 262144,
    apiKeyLabel: 'Mistral 密钥',
    apiKeyLabelEn: 'Mistral API key',
    apiKeyDesc: 'Mistral 控制台的接口密钥',
    apiKeyDescEn: 'API key from the Mistral console',
  },
  {
    id: 'groq',
    label: 'Groq',
    labelEn: 'Groq',
    endpoint: 'https://api.groq.com/openai/v1',
    model: 'qwen/qwen3.8-27b',
    defaultMaxTokens: 16384,
    maxOutputCap: 16384,
    apiKeyLabel: 'Groq 密钥',
    apiKeyLabelEn: 'Groq API key',
    apiKeyDesc: 'Groq 控制台的接口密钥',
    apiKeyDescEn: 'API key from the Groq console',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    labelEn: 'OpenRouter',
    endpoint: 'https://openrouter.ai/api/v1',
    model: '',
    defaultMaxTokens: 8192,
    apiKeyLabel: 'OpenRouter 密钥',
    apiKeyLabelEn: 'OpenRouter API key',
    apiKeyDesc: 'OpenRouter 开放平台的密钥',
    apiKeyDescEn: 'API key from OpenRouter',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio（本地）',
    labelEn: 'LM Studio (local)',
    endpoint: 'http://127.0.0.1:1234/v1',
    model: '',
    defaultMaxTokens: 8192,
    apiKeyLabel: 'LM Studio 密钥',
    apiKeyLabelEn: 'LM Studio API key',
    apiKeyDesc: '本地服务无需密钥',
    apiKeyDescEn: 'Not needed for a local server',
  },
  {
    id: 'custom',
    label: '自定义（OpenAI 兼容）',
    labelEn: 'Custom (OpenAI compatible)',
    protocol: 'openai',
    endpoint: '',
    model: '',
    defaultMaxTokens: 8192,
    apiKeyKey: 'aiCustomApiKey',
    apiKeyLabel: '自定义 API 密钥',
    apiKeyLabelEn: 'Custom API key',
    apiKeyDesc: '在服务官网获取后填入这里',
    apiKeyDescEn: 'Paste the key from your provider',
  },
]

/**
 * 设置里的原始值 → 本次要用的服务商 id。
 *
 * 空串是**用户主动关掉 AI**，不能兜底成缺省服务商；只有字段缺失才算没设置。
 */
export function resolveProviderId(raw: string | null | undefined): string {
  if (raw === undefined || raw === null) return DEFAULT_AI_PROVIDER
  return String(raw).trim()
}

/** 取注册表描述（未知名回退缺省服务商，保证设置页与解析一致） */
export function getProviderDescriptor(id?: string): AiProviderDescriptor {
  return (
    AI_PROVIDER_REGISTRY.find((provider) => provider.id === id) ||
    AI_PROVIDER_REGISTRY.find((provider) => provider.id === DEFAULT_AI_PROVIDER) ||
    AI_PROVIDER_REGISTRY[0]!
  )
}

export function providerLabelOf(descriptor: AiProviderDescriptor): string {
  return locale() === 'zh' ? descriptor.label : descriptor.labelEn
}

export function providerKeyLabelOf(descriptor: AiProviderDescriptor): string {
  return locale() === 'zh' ? descriptor.apiKeyLabel : descriptor.apiKeyLabelEn
}

export function providerKeyDescOf(descriptor: AiProviderDescriptor): string | undefined {
  return locale() === 'zh' ? descriptor.apiKeyDesc : descriptor.apiKeyDescEn
}

export function thinkingLevelsOf(providerId?: string): AiThinkingLevel[] {
  return getProviderDescriptor(providerId).thinking?.levels ?? []
}

/** 输出上限护栏：先按当前模型查官方档，再回退该家的注册表硬上限 */
export function maxOutputCapOf(providerId?: string, modelName?: string): number | undefined {
  const byModel = resolveModelLimits(modelName)?.maxOutput
  if (byModel !== undefined) return byModel
  return getProviderDescriptor(providerId).maxOutputCap
}

export function resolveModel(settings: AiSettingsLike, providerId?: string): string {
  const id = resolveProviderId(providerId ?? settings.aiProvider)
  const override = settings.aiModelOverrides?.[id]
  if (typeof override === 'string' && override.trim() !== '') return override.trim()
  return getProviderDescriptor(id).model
}

export function resolveEndpoint(settings: AiSettingsLike, providerId?: string): string {
  const id = resolveProviderId(providerId ?? settings.aiProvider)
  if (id === 'custom') return String(settings.aiCustomEndpoint ?? '').trim().replace(/\/+$/, '')
  return getProviderDescriptor(id).endpoint.replace(/\/+$/, '')
}

export function resolveProtocol(settings: AiSettingsLike, providerId?: string): AiProtocol {
  const id = resolveProviderId(providerId ?? settings.aiProvider)
  if (id === 'custom') {
    return String(settings.aiCustomProtocol ?? '').toLowerCase() === 'anthropic' ? 'anthropic' : 'openai'
  }
  return getProviderDescriptor(id).protocol === 'anthropic' ? 'anthropic' : 'openai'
}

export function resolveApiKey(settings: AiSettingsLike, providerId?: string): string {
  const id = resolveProviderId(providerId ?? settings.aiProvider)
  const descriptor = getProviderDescriptor(id)
  if (id === 'custom') return String(settings.aiCustomApiKey ?? '').trim()
  if (id === 'ollama' || id === 'lmstudio') return ''
  const fromTable = String(settings.aiApiKeys?.[id] ?? '').trim()
  if (fromTable !== '') return fromTable
  const legacy = descriptor.apiKeyKey
    ? // eslint-disable-next-line @typescript-eslint/no-base-to-string -- 旧版设置字段，运行时必为字符串
      String((settings as unknown as Record<string, unknown>)[descriptor.apiKeyKey] ?? '').trim()
    : ''
  return legacy
}

export function isAiConfigured(settings: AiSettingsLike, providerId?: string): boolean {
  const id = resolveProviderId(providerId ?? settings.aiProvider)
  if (id === '') return false
  if (id === 'custom') {
    return resolveEndpoint(settings, id) !== '' && resolveApiKey(settings, id) !== ''
  }
  if (id === 'ollama' || id === 'lmstudio') return true
  return resolveApiKey(settings, id) !== ''
}

/**
 * 单次请求的输出上限。
 *
 * 面板按服务商存的覆盖值 > 当前模型官方最大档 > 该家注册表兜底档；
 * 任何一档都不越过该家的硬护栏。0 / 空 = 没填。
 */
export function resolveMaxTokens(
  settings: AiSettingsLike,
  modelName?: string,
  providerId?: string,
): number {
  const id = resolveProviderId(providerId ?? settings.aiProvider)
  const descriptor = getProviderDescriptor(id)
  const model = modelName ?? resolveModel(settings, id)
  const cap = maxOutputCapOf(id, model)

  const override = Number(settings.aiMaxTokensOverrides?.[id] ?? 0)
  if (Number.isFinite(override) && override > 0) {
    return cap === undefined ? override : Math.min(override, cap)
  }

  const byModel = resolveModelLimits(model)
  const fallback = byModel?.maxOutput ?? descriptor.defaultMaxTokens
  return cap === undefined ? fallback : Math.min(fallback, cap)
}

/** 思考档位 → 请求体片段；auto / 未登记 / 自定义一律 null（不注入） */
export function resolveThinkingBody(
  settings: AiSettingsLike,
  providerId?: string,
): Record<string, unknown> | null {
  const id = resolveProviderId(providerId ?? settings.aiProvider)
  const levels = thinkingLevelsOf(id)
  if (levels.length === 0) return null
  const value = String(settings.aiThinkingOverrides?.[id] ?? '')
  const hit = levels.find((level) => level.value === value)
  return hit?.body ?? null
}

/**
 * 解析一次请求要用的完整配置。
 *
 * 模型留空时（自定义 / OpenRouter / LM Studio 没选模型）直接报人话，
 * 不拿空模型名去打服务端换一个难懂的 400。
 */
export interface AiRuntimeConfig {
  providerId: string
  label: string
  protocol: AiProtocol
  endpoint: string
  apiKey: string
  model: string
  maxTokens: number
  thinking: Record<string, unknown> | null
  customHeaders: string
}

export function resolveAiRuntime(settings: AiSettingsLike, providerId?: string): AiRuntimeConfig {
  const id = resolveProviderId(providerId ?? settings.aiProvider)
  const descriptor = getProviderDescriptor(id)
  return {
    providerId: id,
    label: providerLabelOf(descriptor),
    protocol: resolveProtocol(settings, id),
    endpoint: resolveEndpoint(settings, id),
    apiKey: resolveApiKey(settings, id),
    model: resolveModel(settings, id),
    maxTokens: resolveMaxTokens(settings, undefined, id),
    thinking: resolveThinkingBody(settings, id),
    customHeaders: String(settings.aiCustomHeaders ?? '').trim(),
  }
}

// ============================================================
// 模型档位表
// ============================================================

export interface ModelLimits {
  maxOutput: number
  contextWindow: number
}

interface ModelLimitEntry extends ModelLimits {
  id: string
  aliases?: string[]
}

/**
 * 模型 → 官方最大输出与上下文窗口。
 *
 * 只收录有据可查的模型；未收录的留给该家注册表兜底档，宁可保守也不猜大数。
 */
export const MODEL_LIMITS: ModelLimitEntry[] = [
  {
    id: 'deepseek-flash',
    aliases: ['deepseek-v4-flash', 'deepseek-v4-flash-vision-exp', 'deepseek-flash-latest', 'deepseek-v4.1-flash'],
    maxOutput: 393216,
    contextWindow: 1048576,
  },
  {
    id: 'deepseek-v4-pro',
    aliases: ['deepseek-pro', 'deepseek-pro-latest'],
    maxOutput: 393216,
    contextWindow: 1048576,
  },
  { id: 'qwen3.7-plus', aliases: ['qwen-plus'], maxOutput: 131072, contextWindow: 1000000 },
  { id: 'qwen3.7-max', aliases: ['qwen-max'], maxOutput: 65536, contextWindow: 1000000 },
  { id: 'qwen3.7-flash', aliases: ['qwen-flash', 'qwen-turbo'], maxOutput: 16384, contextWindow: 1000000 },
  { id: 'glm-5.3-flash', aliases: ['glm-5.3-flashx', 'glm-5.3'], maxOutput: 131072, contextWindow: 1000000 },
  { id: 'claude-sonnet-4-5', aliases: ['claude-sonnet-4.5'], maxOutput: 64000, contextWindow: 200000 },
  { id: 'gpt-4o-mini', maxOutput: 16384, contextWindow: 128000 },
  { id: 'gemini-2.0-flash', maxOutput: 8192, contextWindow: 1048576 },
  { id: 'kimi-k2-0711-preview', aliases: ['kimi-k2'], maxOutput: 131072, contextWindow: 131072 },
  { id: 'glm-4-flash', maxOutput: 8192, contextWindow: 131072 },
]

export function normalizeModelId(model: string): string {
  return String(model || '')
    .trim()
    .toLowerCase()
    .split(':')[0]!
    .split('/')
    .pop()!
    .trim()
}

/** 按模型名解析官方档位：精确命中优先，其次取最长包含匹配；未收录返回 null */
export function resolveModelLimits(model?: string): ModelLimits | null {
  const key = normalizeModelId(model ?? '')
  if (key === '') return null
  let best: { entry: ModelLimitEntry; len: number } | null = null
  for (const entry of MODEL_LIMITS) {
    for (const candidate of [entry.id, ...(entry.aliases ?? [])]) {
      if (key === candidate) {
        return { maxOutput: entry.maxOutput, contextWindow: entry.contextWindow }
      }
      if (key.includes(candidate) && (best === null || candidate.length > best.len)) {
        best = { entry, len: candidate.length }
      }
    }
  }
  return best === null
    ? null
    : { maxOutput: best.entry.maxOutput, contextWindow: best.entry.contextWindow }
}

/** 给测试与 UI 用的类型转发 */
export type { ChatResponse }
