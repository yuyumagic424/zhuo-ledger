/**
 * 账本格式版本（纯函数，不碰 IO）。
 *
 * 账本是 `txns/YYYY-MM.jsonl` 这类分片：字段加删都落在行上，旧版插件读到新版
 * 写的行只会认自己那几个字段，一旦重写整月分片（改一笔 / 删一笔），不认识的
 * 字段就被抹掉，且没有任何报错。manifest 只做一件事：把「这份账本是第几版写的」
 * 留在盘上，让旧版至少能提示一句「建议升级」。
 */

/** 当前代码会写的账本格式版本。加字段不加版本；改语义 / 删字段才 +1 */
export const STORE_SCHEMA = 1

const MANIFEST_FILE = 'manifest.json'

export interface StoreManifest {
  app: 'bz-bill'
  schema: number
  updatedAt: number
}

/** manifest 文件名（仓库内部用） */
export const STORE_MANIFEST_FILE = MANIFEST_FILE

/** 解析盘上的 manifest；不是自己的 / 形状不对 / 坏 JSON 一律 null */
export function parseManifest(raw: string | null): StoreManifest | null {
  if (raw === null || raw.trim() === '') return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const item = value as Record<string, unknown>
  if (item.app !== 'bz-bill') return null
  if (typeof item.schema !== 'number' || !Number.isFinite(item.schema)) return null
  return {
    app: 'bz-bill',
    schema: item.schema,
    updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
      ? item.updatedAt
      : 0,
  }
}

export function formatManifest(manifest: StoreManifest): string {
  return JSON.stringify(manifest, null, 2) + '\n'
}

/** 盘上的账本比本插件支持的版本新（用户降级回了旧版） */
export function isNewerSchema(manifest: StoreManifest | null): boolean {
  return manifest !== null && manifest.schema > STORE_SCHEMA
}
