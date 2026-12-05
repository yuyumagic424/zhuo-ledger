/**
 * 借用 bz Reader 的 AI 配置。
 *
 * 用户通常只在 Reader 里填过一次密钥。账单是同一个人的账，没必要再填一遍：
 * 默认读 Reader 的 data.json，只读不写回、不修改对方文件；读不到就安静放弃。
 *
 * 这一层只做纯映射与判定，真正读盘在 platform 层。
 */

import { isAiConfigured, type AiSettingsLike } from './providers'

/** bz Reader 的插件 id（目录名可以改，id 不会） */
export const READER_PLUGIN_ID = 'bz-reader'

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function textMap(value: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (typeof value !== 'object' || value === null) return out
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const item = text(raw)
    if (key !== '' && item !== '') out[key] = item
  }
  return out
}

function numberMap(value: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (typeof value !== 'object' || value === null) return out
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const item = Number(raw)
    if (key !== '' && Number.isFinite(item) && item > 0) out[key] = item
  }
  return out
}

/**
 * Reader 的 data.json → 账单的 AI 字段。
 *
 * 兼容两种形态：Reader 顶层 `ai`，以及被包在 `settings.ai` 里的存量数据。
 * 映射后如果「借了也用不了」（云端缺密钥、自定义缺地址），返回 null——
 * 半成品比没有更让人困惑。
 */
export function borrowAiFromReader(raw: unknown): Partial<AiSettingsLike> | null {
  if (typeof raw !== 'object' || raw === null) return null
  const root = raw as { ai?: unknown; settings?: { ai?: unknown } }
  const ai = root.settings?.ai ?? root.ai
  if (typeof ai !== 'object' || ai === null) return null
  const source = ai as Record<string, unknown>

  const provider = text(source.provider)
  const endpoint = text(source.baseUrl)
  const apiKey = text(source.apiKey)
  const model = text(source.model)
  const modelOverrides = textMap(source.modelOverrides)
  const id = provider !== '' ? provider : endpoint !== '' ? 'custom' : ''
  if (id === '') return null

  const patch: Partial<AiSettingsLike> = {
    aiProvider: id,
    aiApiKeys: textMap(source.apiKeys),
    aiCustomEndpoint: endpoint,
    aiCustomApiKey: apiKey,
    aiCustomProtocol: text(source.customProtocol) === 'anthropic' ? 'anthropic' : 'openai',
    aiCustomHeaders: text(source.customHeaders),
    aiModelOverrides:
      model !== '' ? { ...modelOverrides, [id === 'custom' ? 'custom' : id]: model } : modelOverrides,
    aiMaxTokensOverrides: numberMap(source.maxTokensOverrides),
    aiThinkingOverrides: textMap(source.thinkingOverrides),
  }
  return isUsableAiPatch(patch) ? patch : null
}

/** 借来的这一份能不能真的发请求（只看本地能判的部分） */
export function isUsableAiPatch(patch: Partial<AiSettingsLike>): boolean {
  return isAiConfigured(patch)
}

/**
 * Reader 的 data.json 路径。
 *
 * 真机踩过：manifest.dir 有些版本已是全路径，再拼一遍 configDir/plugins 会双重前缀。
 */
export function readerDataPath(configDir: string, pluginDir: string): string {
  const config = configDir.replace(/^\/+|\/+$/g, '')
  const dir = pluginDir.replace(/^[/\\]+|[/\\]+$/g, '')
  const full = dir.includes('/') || dir.includes('\\') ? dir : `${config !== '' ? `${config}/` : ''}plugins/${dir}`
  return `${full.replace(/\\/g, '/')}/data.json`
}
