/**
 * 票据附件的路径规则（纯函数，无 IO）。
 *
 * 附件存在 vault 内，而不是插件的 store 目录：
 * - 用户能在文件管理器里直接看到原图；
 * - Obsidian Sync / Git 能把图片跟着库一起带走；
 * - `Entry.attachments` 只存相对路径，导出账本时不会把二进制塞进 JSONL。
 *
 * 路径形如 `bz-bill-attachments/2026-11/bz-<hash>.png`。
 */

/** 默认附件目录（库内相对路径） */
export const DEFAULT_ATTACHMENT_DIR = 'bz-bill-attachments'

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

function extensionOfFileName(fileName: string | undefined): string | null {
  if (fileName === undefined) return null
  const match = /\.([A-Za-z0-9]+)$/.exec(fileName.trim())
  if (!match) return null
  const ext = (match[1] ?? '').toLowerCase()
  if (!IMAGE_EXTENSIONS.has(ext)) return null
  return ext === 'jpeg' ? 'jpg' : ext
}

/**
 * 图片 mime → 扩展名。
 *
 * 先信 mime，再信文件名；都认不出时用 png（截图入口只收图片，
 * 回退成 png 至少能被 Obsidian 当图片渲染，不会出现 `file.bin`）。
 */
export function extensionForMime(mime: string, fileName?: string): string {
  const normalized = (mime ?? '').trim().toLowerCase()
  const fromMime = MIME_TO_EXT[normalized]
  if (fromMime !== undefined) return fromMime

  const fromName = extensionOfFileName(fileName)
  return fromName ?? 'png'
}

/**
 * 目录统一成 `a/b` 形式，去掉首尾斜杠；空值回退默认目录。
 *
 * `..` 与 `.` 直接丢掉：目录来自设置里的文本框，用户可以填任何字符串，
 * 不能让它把附件写到 vault 外面去。
 */
export function normalizeAttachmentDir(dir: string): string {
  const segments = (dir ?? '')
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '' && segment !== '.' && segment !== '..')
  return segments.length === 0 ? DEFAULT_ATTACHMENT_DIR : segments.join('/')
}

/**
 * 生成附件路径。
 *
 * - 按 `YYYY-MM` 分目录，一个月几百张也不会挤在一个文件夹里；
 * - 文件名只留字母数字，避免中文/空格/表情在移动端文件系统出问题；
 * - 日期非法时落到 `unknown`，绝不把用户输入拼进 `../`。
 */
export function attachmentPath(
  dir: string,
  date: string,
  hash: string,
  extension: string,
): string {
  const base = normalizeAttachmentDir(dir)
  const month = /^\d{4}-\d{2}/.test(date) ? date.slice(0, 7) : 'unknown'
  const safeHash = (hash ?? '').replace(/[^A-Za-z0-9]/g, '').slice(0, 12) || 'file'
  const safeExt = (extension ?? '').replace(/[^A-Za-z0-9]/g, '').toLowerCase() || 'png'
  return `${base}/${month}/bz-${safeHash}.${safeExt}`
}

/** 详情页据此决定「渲染成图片」还是「给一个文件链接」 */
export function isImageAttachment(path: string): boolean {
  const match = /\.([A-Za-z0-9]+)$/.exec(path.trim())
  if (!match) return false
  return IMAGE_EXTENSIONS.has((match[1] ?? '').toLowerCase())
}
