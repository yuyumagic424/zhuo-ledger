/**
 * 读 bz Reader 的 AI 配置（带 5 秒缓存）。
 *
 * 只读：借来的配置只用于本次解析，不写回账单设置、不修改 Reader 文件。
 * Reader 没装 / 文件正在写 / JSON 坏了 / 配置不完整，都安静返回 null，
 * 不让一次读盘把账单的 AI 调用崩掉。
 */

import type { App } from 'obsidian'

import type { AiSettingsLike } from '../core/ai/providers'
import { borrowAiFromReader, readerDataPath, READER_PLUGIN_ID } from '../core/ai/share'

const TTL_MS = 5_000

let cached: Partial<AiSettingsLike> | null = null
let cachedAt = 0
let inFlight: Promise<Partial<AiSettingsLike> | null> | null = null

/** 测试 / 设置变更后清缓存 */
export function resetReaderAiCache(): void {
  cached = null
  cachedAt = 0
  inFlight = null
}

function pluginDirOf(app: App, id: string): string {
  const manifests = (app as unknown as {
    plugins?: { manifests?: Record<string, { dir?: string }> }
  }).plugins?.manifests
  return String(manifests?.[id]?.dir ?? id)
}

/** 上次读到的 Reader 配置（未过期也照给，供界面同步显示；没读过就是 null） */
export function cachedReaderAi(): Partial<AiSettingsLike> | null {
  return cached
}

export async function ensureReaderAi(app: App, force = false): Promise<Partial<AiSettingsLike> | null> {
  const now = Date.now()
  if (!force && now - cachedAt < TTL_MS) return cached
  if (inFlight !== null) return inFlight

  const path = readerDataPath(app.vault.configDir, pluginDirOf(app, READER_PLUGIN_ID))
  inFlight = (async () => {
    let next: Partial<AiSettingsLike> | null = null
    try {
      if (await app.vault.adapter.exists(path)) {
        next = borrowAiFromReader(JSON.parse(await app.vault.adapter.read(path)))
      }
    } catch {
      next = null
    }
    cached = next
    cachedAt = Date.now()
    inFlight = null
    return next
  })()
  return inFlight
}
