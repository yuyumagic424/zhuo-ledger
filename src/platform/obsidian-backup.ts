/**
 * 账本备份 / 恢复（IO 层）。
 *
 * 账本在库根 `bz-bill/storage` 里，跟着 vault 同步；这里把整个 storage
 * 打成一个 zip 放进 `bz-bill/backup`，用户能随手拷走，恢复时再解回原位置。
 * 恢复前先让用户确认，恢复后由调用方重置仓库索引。
 *
 * 附件（截图原图）不打包：它们本来就在 vault 的附件目录里，跟着库走。
 */

/* eslint-disable @typescript-eslint/no-unsafe-assignment -- fflate 第三方库类型未被 projectService 解析，tsc 已确认类型正确 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access -- fflate 返回值成员访问同上 */
/* eslint-disable @typescript-eslint/no-unsafe-argument -- fflate 入参同上 */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { App, DataAdapter } from 'obsidian'
import { t } from '../i18n/strings'

import { BACKUP_DIR } from './data-paths'
import { ObsidianFilePort } from './obsidian-file-port'

const MANIFEST = 'manifest.json'

export interface BackupResult {
  path: string
  files: number
  bytes: number
}

export interface RestoreResult {
  files: number
  /** 备份包里没有、被清掉的旧文件数 */
  removed: number
}

async function walk(adapter: DataAdapter, dir: string): Promise<string[]> {
  let listing
  try {
    listing = await adapter.list(dir)
  } catch {
    return []
  }
  const out: string[] = [...listing.files]
  for (const folder of listing.folders) out.push(...(await walk(adapter, folder)))
  return out
}

function isSafeRelative(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.includes('\\')) return false
  return !path.split('/').some((part) => part === '..' || part === '')
}

export class BackupStore {
  constructor(private readonly app: App) {}

  /**
   * 把账本目录打成 zip。备份目录由调用方按当前数据容器算出来——
   * 用户换了数据目录，备份必须跟着走，不能还写回默认的 bz-bill/backup。
   */
  async create(root: string, backupDir: string = BACKUP_DIR): Promise<BackupResult> {
    const adapter = this.app.vault.adapter
    const files = await walk(adapter, root)
    if (files.length === 0) throw new Error(t('err.io.emptyStore'))

    const entries: Record<string, Uint8Array> = {}
    for (const file of files) {
      const rel = file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file
      if (!isSafeRelative(rel)) continue
      const data = await adapter.readBinary(file)
      if (data !== null) entries[rel] = new Uint8Array(data)
    }

    const createdAt = new Date().toISOString()
    entries[MANIFEST] = strToU8(
      JSON.stringify({ app: 'bz-bill', version: 1, createdAt, files: Object.keys(entries).length }, null, 2),
    )

    const zipped = zipSync(entries, { level: 6 })
    const stamp = createdAt.replace(/[-:T]/g, '').slice(0, 12)
    const path = `${backupDir}/bz-bill-${stamp}.zip`

    if (!(await adapter.exists(backupDir))) {
      await new ObsidianFilePort(adapter).mkdirp(backupDir)
    }
    await adapter.writeBinary(path, new Uint8Array(zipped).buffer)

    return { path, files: Object.keys(entries).length - 1, bytes: zipped.byteLength }
  }

  /**
   * 从 zip 恢复。
   *
   * 只接受备份包里相对路径的文件，拒绝 `..` 和绝对路径——恢复包可能来自
   * 别处，不能让它写到库外。
   *
   * 恢复是**替换**不是合并：先把包里的文件写进去，再删掉包里没有的旧文件。
   * 只写不删的话，恢复旧备份会变成「旧备份 + 新数据」混在一起，而且再恢复
   * 一次也删不掉；先写后删则中途失败最多是新旧混合，不会把账本清空。
   */
  async restore(root: string, zipBytes: Uint8Array): Promise<RestoreResult> {
    const unpacked = unzipSync(zipBytes)
    const adapter = this.app.vault.adapter

    const incoming = new Map<string, Uint8Array>()
    for (const [rel, bytes] of Object.entries(unpacked)) {
      if (rel === MANIFEST) continue
      if (!isSafeRelative(rel)) continue
      if (rel.endsWith('/')) continue
      incoming.set(rel, bytes)
    }
    if (incoming.size === 0) throw new Error(t('err.io.emptyBackup'))

    let files = 0
    const port = new ObsidianFilePort(adapter)
    for (const [rel, bytes] of incoming) {
      const target = `${root}/${rel}`
      const folder = target.slice(0, target.lastIndexOf('/'))
      if (folder !== '') await port.mkdirp(folder)
      await adapter.writeBinary(target, new Uint8Array(bytes).buffer)
      files += 1
    }

    let removed = 0
    for (const file of await walk(adapter, root)) {
      const rel = file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file
      if (!isSafeRelative(rel) || incoming.has(rel)) continue
      await adapter.remove(file)
      removed += 1
    }

    return { files, removed }
  }

  /** 备份包里的 manifest，用来在恢复前告诉用户「这是什么时候的备份」 */
  async inspect(zipBytes: Uint8Array): Promise<string | null> {
    try {
      const unpacked = unzipSync(zipBytes)
      const manifest = unpacked[MANIFEST]
      if (manifest === undefined) return null
      const parsed = JSON.parse(strFromU8(manifest)) as { createdAt?: unknown }
      return typeof parsed.createdAt === 'string' ? parsed.createdAt : null
    } catch {
      return null
    }
  }
}
/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- 文件末尾恢复，fflate 边界仅在本文件豁免 */
