/**
 * 账单信箱（收件箱）的纯规则层。
 *
 * 用法：用户把支付宝/微信导出的 zip、银行流水 csv 丢进库内一个文件夹，
 * 插件监听到新文件就自动导入，处理完移到 `已导入/` 子目录。
 *
 * 这一层只做判断，不碰文件系统：哪些文件该收、处理完放哪、文件写完了没。
 * 真正的读写与监听在 `src/platform/obsidian-inbox.ts`。
 */

/** 支持自动导入的扩展名。截图不走信箱（需要用户确认识别结果） */
export const INBOX_EXTENSIONS: readonly string[] = ['.csv', '.xlsx', '.zip']

/** 处理完移入的子目录名 */
export const DONE_SUBDIR = '已导入'

/** 默认收件箱路径（库内相对路径） */
export const DEFAULT_INBOX_DIR = 'bz-bill-inbox'

/**
 * 文件大小/修改时间稳定超过这个毫秒数才算「写完」。
 *
 * 500ms 是经验值：桌面端复制 5MB 的 zip 通常 50ms 内完成，移动端分享
 * 进来的文件会慢一些；等两次观测一致比固定延时可靠。
 */
export const DEFAULT_STABLE_MS = 500

export interface InboxConfig {
  /** 库内相对路径，不带首尾斜杠 */
  inboxDir: string
  /** 处理完移入的子目录（相对 inboxDir） */
  doneSubdir: string
  extensions: readonly string[]
}

export interface FileObservation {
  size: number
  /** 毫秒时间戳 */
  mtime: number
}

/**
 * 路径规范化：去首尾空白与斜杠，反斜杠转正斜杠。
 *
 * 空值/只有斜杠时回退默认目录——用户清空设置项不应该让监听器
 * 去监听整个库根目录。
 */
export function normalizeInboxDir(raw: string): string {
  const text = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  const cleaned = text.replace(/\/{2,}/g, '/')
  return cleaned === '' ? DEFAULT_INBOX_DIR : cleaned
}

export function createInboxConfig(raw: {
  inboxDir?: string
  doneSubdir?: string
  extensions?: readonly string[]
}): InboxConfig {
  return {
    inboxDir: normalizeInboxDir(raw.inboxDir ?? DEFAULT_INBOX_DIR),
    doneSubdir: (raw.doneSubdir ?? DONE_SUBDIR).trim() || DONE_SUBDIR,
    extensions: raw.extensions ?? INBOX_EXTENSIONS,
  }
}

/** 完成目录的完整路径 */
export function doneDirOf(config: InboxConfig): string {
  return `${config.inboxDir}/${config.doneSubdir}`
}

/** 取文件名（最后一段） */
export function baseNameOf(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const index = normalized.lastIndexOf('/')
  return index < 0 ? normalized : normalized.slice(index + 1)
}

/** 系统/编辑器产生的临时文件，不导入 */
export function isNoiseName(name: string): boolean {
  if (name.startsWith('.') || name.startsWith('~$')) return true
  // macOS 压缩包解出来的资源分支
  if (name.startsWith('._')) return true
  return false
}

function hasExtension(name: string, extensions: readonly string[]): boolean {
  const lower = name.toLowerCase()
  return extensions.some((extension) => lower.endsWith(extension.toLowerCase()))
}

/**
 * 该不该自动导入。
 *
 * 只收收件箱**第一层**的文件：子目录里的东西用户可能只是在整理，
 * 自动吃掉会让人莫名丢文件；`已导入/` 是处理过的，绝不能再触发。
 */
export function isInboxCandidate(path: string, config: InboxConfig): boolean {
  const normalized = path.replace(/\\/g, '/').replace(/^\/+/, '')
  const prefix = `${config.inboxDir}/`
  if (!normalized.startsWith(prefix)) return false

  const rest = normalized.slice(prefix.length)
  if (rest === '' || rest.includes('/')) return false

  if (isNoiseName(rest)) return false
  return hasExtension(rest, config.extensions)
}

/**
 * 处理完的目标路径。
 *
 * 同名文件已存在时加 `-2`、`-3` 后缀：直接覆盖会把上一次导入的原始账单
 * 弄丢，用户想重放都找不回来。
 */
export function donePathFor(
  path: string,
  config: InboxConfig,
  taken: ReadonlySet<string> = new Set(),
): string {
  const name = baseNameOf(path)
  const dir = doneDirOf(config)
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const extension = dot > 0 ? name.slice(dot) : ''

  let candidate = `${dir}/${name}`
  let seq = 2
  while (taken.has(candidate)) {
    candidate = `${dir}/${stem}-${seq}${extension}`
    seq += 1
  }
  return candidate
}

/**
 * 观测两次是否已经「写完」。
 *
 * 三个条件缺一不可：有上一次观测、两次大小与 mtime 一致、最后一次修改
 * 距今超过 `stableMs`。只看大小会把「正好复制到一半、大小没变」当成写完；
 * 只看时间会把正在慢慢写入的大文件提前读走。
 */
export function isFileStable(
  previous: FileObservation | undefined,
  current: FileObservation,
  nowMs: number,
  stableMs = DEFAULT_STABLE_MS,
): boolean {
  if (previous === undefined) return false
  if (previous.size !== current.size || previous.mtime !== current.mtime) return false
  return nowMs - current.mtime >= stableMs
}
