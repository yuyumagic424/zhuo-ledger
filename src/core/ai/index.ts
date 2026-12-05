/**
 * AI 辅助分类模块。
 *
 * 纯函数 + 注入式网络通道，无 IO：prompt 构造、响应解析、缓存序列化、结果应用
 * 全部可在 Node 下测；真正发请求的 `ChatPort` 由 platform 层实现。
 *
 * 对外只暴露「问一批商户」和「把建议落到草稿上」两个动作，
 * 中间的分批、缓存、容错都在模块内部收掉。
 */

export { buildMenu } from './menu'
export { buildClassifyPrompt } from './prompt'
export { parseClassifyResponse } from './parse'
export {
  parseSuggestionCache,
  serializeSuggestions,
  suggestionKey,
} from './cache'
export { aiClassifyTxns } from './classify'
export { applySuggestions } from './apply'
export {
  buildVisionPrompt,
  draftsToRecords,
  imageOfBytes,
  parseVisionResponse,
  recognizeScreenshots,
  resolveVisionFlow,
  resolveVisionTime,
} from './vision'
export type {
  VisionDeps,
  VisionDraft,
  VisionImage,
  VisionParseResult,
  VisionResult,
} from './vision'

export type {
  AiClassifyDeps,
  AiClassifyResult,
  AiPromptItem,
  AiSuggestion,
  ApplyInput,
  ApplyResult,
  ChatContentPart,
  ChatMessage,
  ChatPort,
  ChatRequest,
  ChatResponse,
  ChatUsage,
  ClassifyPrompt,
  MenuEntry,
  ParsedSuggestion,
} from './types'
