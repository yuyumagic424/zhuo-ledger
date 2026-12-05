/**
 * 票据附件存储（IO 层）。
 *
 * 截图不会塞进 JSONL：账本只存相对路径，原图落在 vault 内的附件目录。
 * 这样手机端能直接看原图，Obsidian Sync / Git 能跟着库走，导出账本也不会
 * 把 base64 撑进每一行。
 */

import type { App } from 'obsidian'

import { attachmentPath, normalizeAttachmentDir } from '../core/attachments/paths'
import { sha1Bytes } from '../core/util/sha1'

export interface SaveAttachmentInput {
  dir: string
  /** 记账日期 `YYYY-MM-DD`，用于按月分目录 */
  date: string
  fileName: string
  mime: string
  bytes: Uint8Array
}

export class AttachmentStore {
  constructor(private readonly app: App) {}

  /**
   * 保存一张图，返回库内相对路径。
   *
   * 按内容哈希命名：同一张图重复导入只会写一次，不会在附件目录里堆副本。
   */
  async save(input: SaveAttachmentInput): Promise<string> {
    const dir = normalizeAttachmentDir(input.dir)
    const hash = sha1Bytes(input.bytes).slice(0, 12)
    const ext = extensionOf(input.mime, input.fileName)
    const path = attachmentPath(dir, input.date, hash, ext)

    const adapter = this.app.vault.adapter
    if (await adapter.exists(path)) return path

    const folder = path.slice(0, path.lastIndexOf('/'))
    if (folder !== '' && !(await adapter.exists(folder))) {
      await adapter.mkdir(folder)
    }

    const buffer = new Uint8Array(input.bytes).buffer
    await adapter.writeBinary(path, buffer)
    return path
  }

  /** 详情页用：把库内路径转成 Obsidian 能直接放进 `<img src>` 的地址 */
  resourcePath(path: string): string {
    return this.app.vault.adapter.getResourcePath(path)
  }

  async remove(path: string): Promise<void> {
    try {
      const adapter = this.app.vault.adapter
      if (await adapter.exists(path)) await adapter.remove(path)
    } catch {
      /* 附件删不掉不该挡住删账 */
    }
  }
}

function extensionOf(mime: string, fileName: string): string {
  const map: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
  }
  const fromMime = map[(mime ?? '').toLowerCase()]
  if (fromMime !== undefined) return fromMime

  const match = /\.([A-Za-z0-9]+)$/.exec(fileName ?? '')
  const fromName = (match?.[1] ?? '').toLowerCase()
  if (fromName === 'jpeg') return 'jpg'
  if (['png', 'jpg', 'webp', 'gif'].includes(fromName)) return fromName
  return 'png'
}
