/** Independent plugin: never automatically migrate upstream ledger data. */

import type { DataAdapter } from 'obsidian'

import { flattenStorePath, storeDirOf } from './data-paths'
import { ObsidianFilePort } from './obsidian-file-port'

async function listFiles(adapter: DataAdapter, dir: string): Promise<string[]> {
  const listing = await adapter.list(dir)
  const files = [...listing.files]
  for (const folder of listing.folders) files.push(...(await listFiles(adapter, folder)))
  return files
}

/** Retained compatibility entry point; upstream migration is deliberately disabled. */
export async function migrateLegacyStore(
  _adapter: DataAdapter,
  _configDir: string,
  _dataRoot?: string,
): Promise<number> {
  return 0
}

/**
 * 旧版账本写在容器下的 storage/ 子目录；现在直接写容器根。
 * 逐份上提：目标已有同名文件就保留两者（不覆盖较新的那份），只有复制成功的
 * 旧文件才删。返回搬上去的文件数。
 */
export async function flattenStoreDir(adapter: DataAdapter, dataRoot: string): Promise<number> {
  const oldDir = `${storeDirOf(dataRoot)}/storage`
  if (!(await adapter.exists(oldDir).catch(() => false))) return 0
  let files: string[]
  try {
    files = await listFiles(adapter, oldDir)
  } catch {
    return 0
  }
  const port = new ObsidianFilePort(adapter)
  let moved = 0
  for (const file of files) {
    const target = flattenStorePath(dataRoot, file)
    if (target === '') continue
    try {
      if (await adapter.exists(target)) {
        // 目标已有同名文件：保留两者，不覆盖较新的那份，也不能删旧文件
        // 还计入 moved——那会让旧副本在用户不知情的情况下消失。
        continue
      }
      await port.mkdirp(target.slice(0, target.lastIndexOf('/')))
      await adapter.writeBinary(target, await adapter.readBinary(file))
      await adapter.remove(file)
      moved++
    } catch {
      /* 单份失败不影响其余文件，也不删这份原件 */
    }
  }
  // 只在旧目录已经空了才删。递归删会把「目标已存在而保留下来」的旧副本
  // 一起抹掉，用户以为两边都在，实际旧的那份没了。
  await adapter.rmdir(oldDir, false).catch(() => undefined)
  return moved
}
