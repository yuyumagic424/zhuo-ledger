/**
 * 插件数据在库内的位置。
 *
 * 容器默认是库根的 `zhuo-ledger/`（用户可以在设置里换成别的文件夹）。
 * 插件自己在容器里分配四个子目录，不再往库根散落 `bz-bill-inbox` /
 * `bz-bill-attachments`：
 *
 *   账本 JSONL / 索引 / manifest 直接写在容器根
 *   backup/      账本备份 zip（用户可单独拷走）
 *   inbox/       自动导入的账单文件 + 已导入/
 *   attachments/ 截图与票据原图
 *
 * 为什么放库根而不是 `.obsidian/plugins/zhuo-ledger/`：同步方案默认跳过配置目录；
 * 重装插件容易连目录一起清掉；手机端看不见 `.obsidian`，出事没法自救。
 *
 * 这一层只算路径字符串，不碰 Obsidian——桌面和手机同一套口径。
 */

/** 默认数据容器（库根相对路径） */
export const DEFAULT_DATA_ROOT = 'zhuo-ledger'
export const LEGACY_DATA_ROOT = 'ob-personal-finance'

/** 容器内的固定子目录名 */
export const SUB_STORAGE = 'storage'
export const SUB_BACKUP = 'backup'
export const SUB_INBOX = 'inbox'
export const SUB_ATTACHMENTS = 'attachments'

/** 默认容器下的路径，供迁移与文案兜底；运行路径一律走 *DirOf */
export const DATA_ROOT = DEFAULT_DATA_ROOT
export const STORE_DIR = DATA_ROOT
export const BACKUP_DIR = `${DATA_ROOT}/${SUB_BACKUP}`

/** 旧版账本目录：0.0.1 之前写在插件目录里 */
export function legacyStoreDirOf(configDir: string): string {
  return `${configDir}/plugins/bz-bill/store`
}

/** 一次性布局迁移的完成标记；旧目录被同步工具复活时靠它兜底 */
export const LAYOUT_MARKER = `${DATA_ROOT}/.layout-v1`

/** 旧版散在库根的两个目录；归一化时当作「跟随数据容器」处理 */
export function isScatteredLegacyDir(dir: string): boolean {
  return dir === 'bz-bill-inbox' || dir === 'bz-bill-attachments'
}

/**
 * 收口径：反斜杠转正、去首尾斜杠、拒绝绝对路径 / 上跳 / 点目录 / 重复斜杠。
 * 空值回默认容器——监听库根或写到库外都是拿用户数据冒险。
 */
export function normalizeDataRoot(raw: string, fallback = DEFAULT_DATA_ROOT): string {
  const source = String(raw || '').trim()
  /* 绝对路径先挡掉：去首尾斜杠会把 /abs 变成合法的 abs */
  if (source.startsWith('/') || source.startsWith('\\') || /^[A-Za-z]:/.test(source)) {
    return fallback
  }
  const text = source
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .trim()
  if (text === '') return fallback
  const parts = text.split('/')
  if (parts.some((p) => p === '..' || p === '.' || p.startsWith('.') || p === '')) {
    return fallback
  }
  const normalized = parts.join('/')
  if (/^(bz-bill|bz-bill-inbox|bz-bill-attachments)(\/|$)/i.test(normalized)) return fallback
  return normalized
}

/**
 * Existing vaults may have an old ledger but no data.json yet. Preserve an explicit
 * valid choice first, and otherwise use the legacy folder if it exists. Never move files here.
 */
export async function resolveDataRoot(raw: unknown, exists: (path: string) => Promise<boolean>): Promise<string> {
  const configured = normalizeDataRoot(typeof raw === 'string' ? raw : '', '')
  if (configured) return configured
  return (await exists(LEGACY_DATA_ROOT)) ? LEGACY_DATA_ROOT : DEFAULT_DATA_ROOT
}

export function storeDirOf(root: string): string {
  return normalizeDataRoot(root)
}

export function backupDirOf(root: string): string {
  return `${normalizeDataRoot(root)}/${SUB_BACKUP}`
}

/** 这几个子目录写死，不给用户配置入口：所有东西都待在同一个容器里 */
export function inboxDirOf(root: string): string {
  return `${normalizeDataRoot(root)}/${SUB_INBOX}`
}

export function attachmentDirOf(root: string): string {
  return `${normalizeDataRoot(root)}/${SUB_ATTACHMENTS}`
}

/** 旧版账本在容器下的 storage/ 里；返回它上提到容器根后的目标路径 */
export function flattenStorePath(root: string, path: string): string {
  const base = normalizeDataRoot(root)
  const prefix = `${base}/${SUB_STORAGE}/`
  return String(path || '').startsWith(prefix) ? `${base}/${path.slice(prefix.length)}` : ''
}
