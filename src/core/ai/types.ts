/**
 * AI 辅助层的契约。
 *
 * 边界：**AI 只产出建议，不写库**（AGENTS.md 硬约束 5）。
 * 这一层只依赖 `ChatPort` 这个网络抽象，不认 HTTP、不认 Obsidian，
 * 所以能在 Node 下用假通道把全部分支跑一遍。
 */

import type { Category, Decision, FlowType, Txn } from '../model/types'

// ============================================================
// 网络通道
// ============================================================

/**
 * 多模态内容块。
 *
 * 只支持 OpenAI 兼容的两种：文本与图片 URL（data URL 也算）。
 * 之所以不引入 SDK：core 层必须零依赖、可在 Node 下用假通道测试。
 */
export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } }

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  /** 纯文本请求传 string；截图识别传内容块数组 */
  content: string | ChatContentPart[]
}

export interface ChatRequest {
  model: string
  messages: ChatMessage[]
  temperature?: number
  maxTokens?: number
  /** 要求模型返回 JSON 对象（OpenAI 兼容的 response_format） */
  json?: boolean
}

export interface ChatUsage {
  promptTokens: number
  completionTokens: number
}

export interface ChatResponse {
  content: string
  usage?: ChatUsage
}

/**
 * 发送一次对话请求。
 *
 * 实现放在 platform 层（Obsidian 用 `requestUrl` 绕开 CORS）；
 * core 只认这个接口，测试里换成假通道。
 */
export interface ChatPort {
  chat(req: ChatRequest): Promise<ChatResponse>
  /**
   * 流式版本，可选：没有实现的通道（测试里的假通道、打不通 SSE 的服务）
   * 会走 `chat()` 回退，调用方不需要判断。
   */
  stream?(req: ChatRequest, onDelta: (delta: string) => void): Promise<ChatResponse>
}

// ============================================================
// 分类建议
// ============================================================

/**
 * 一条商户分类建议。
 *
 * `categoryId: null` 是**有意义的取值**：模型明确表示「这个商户名我判断不了」。
 * 它和「没问过」是两回事——没问过的商户不会出现在结果里。
 */
export interface AiSuggestion {
  /** 归一化商户名，缓存键的一半 */
  merchantKey: string
  flowType: FlowType
  /** 一级分类；null 表示模型弃权 */
  categoryId: string | null
  subCategoryId?: string
  confidence: number
  model: string
  createdAt: string
}

/** 送进 prompt 的一个商户 */
export interface AiPromptItem {
  merchantKey: string
  merchant: string
  description?: string
  tradeType?: string
  flowType: FlowType
}

/**
 * 分类菜单的一项。
 *
 * `id` 是编号对应的分类本身（可能是二级），`categoryId` / `subCategoryId`
 * 是拆开后的落库形态——和 `classifyTransaction` 的返回值同一套语义。
 */
export interface MenuEntry {
  id: string
  categoryId: string
  subCategoryId?: string
  label: string
}

export interface ClassifyPrompt {
  prompt: string
  items: AiPromptItem[]
  menu: MenuEntry[]
}

/** 解析响应得到的中间结果，还没有 model / createdAt */
export interface ParsedSuggestion {
  merchantKey: string
  flowType: FlowType
  categoryId: string | null
  subCategoryId?: string
}

// ============================================================
// 编排
// ============================================================

export interface AiClassifyDeps {
  port: ChatPort
  model: string
  /** 分类树；只取 expense 且未隐藏的 */
  categories: Category[]
  /** 上次跑的结果，命中就不再花钱问 */
  cache?: AiSuggestion[]
  /** 一批问多少个商户，默认 30 */
  batchSize?: number
  /** 同时在飞的请求数，默认 3 */
  concurrency?: number
  now?: () => string
  onProgress?: (done: number, total: number) => void
}

export interface AiClassifyResult {
  suggestions: AiSuggestion[]
  /** 实际发出的请求数 */
  batches: number
  /** 缓存命中的商户数 */
  fromCache: number
  warnings: string[]
}

export interface ApplyInput {
  txns: Txn[]
  decisions: Decision[]
  suggestions: AiSuggestion[]
}

export interface ApplyResult {
  txns: Txn[]
  decisions: Decision[]
}
