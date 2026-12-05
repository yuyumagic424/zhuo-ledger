/**
 * 旧版账单 AI 设置的迁移。
 *
 * 0.0.1 只有「一个地址 + 一个密钥 + 一个模型」，现在按服务商分存。
 * 迁移只做一次性换算，不改已选过服务商的用户；换算完删掉旧键，
 * 避免界面上出现两套互相打架的真相。
 */

import type { AiSettingsLike } from './providers'

const LEGACY_KEYS = ['aiEndpoint', 'aiApiKey', 'aiModel'] as const

export function migrateLegacyAi(
  stored: Record<string, unknown>,
): Record<string, unknown> & Partial<AiSettingsLike> {
  if (stored.aiProvider !== undefined) return stored

  const endpoint = typeof stored.aiEndpoint === 'string' ? stored.aiEndpoint.trim() : ''
  const key = typeof stored.aiApiKey === 'string' ? stored.aiApiKey.trim() : ''
  const model = typeof stored.aiModel === 'string' ? stored.aiModel.trim() : ''
  if (endpoint === '' && key === '' && model === '') return stored

  const next: Record<string, unknown> & Partial<AiSettingsLike> = { ...stored }
  for (const legacy of LEGACY_KEYS) delete next[legacy]

  const isDeepSeek = endpoint === '' || endpoint.toLowerCase().includes('deepseek')
  if (isDeepSeek) {
    next.aiProvider = 'deepseek'
    if (key !== '') next.aiApiKeys = { deepseek: key }
    if (model !== '') next.aiModelOverrides = { deepseek: model }
    return next
  }

  next.aiProvider = 'custom'
  next.aiCustomEndpoint = endpoint
  if (key !== '') next.aiCustomApiKey = key
  next.aiCustomProtocol = 'openai'
  if (model !== '') next.aiModelOverrides = { custom: model }
  return next
}
