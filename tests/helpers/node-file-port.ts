import { access, appendFile, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import type { FilePort } from '../../src/core/store/file-port'

/**
 * 测试专用的文件端口。Obsidian 运行时走 ObsidianFilePort（Vault adapter），
 * 这里只用 Node 文件系统，放在 tests/ 下以免被插件的移动端 lint 扫到。
 */

function isNotFound(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === 'ENOENT'
  )
}

export class NodeFilePort implements FilePort {
  async readText(path: string): Promise<string | null> {
    try {
      return await readFile(path, 'utf8')
    } catch (err) {
      if (isNotFound(err)) return null
      throw err
    }
  }

  async writeText(path: string, content: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content, 'utf8')
  }

  async writeBinary(path: string, bytes: Uint8Array): Promise<void> {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, bytes)
  }

  async readBinary(path: string): Promise<Uint8Array | null> {
    try {
      return await readFile(path)
    } catch (err) {
      if (isNotFound(err)) return null
      throw err
    }
  }

  async appendText(path: string, content: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true })
    await appendFile(path, content, 'utf8')
  }

  async exists(path: string): Promise<boolean> {
    try {
      await access(path)
      return true
    } catch {
      return false
    }
  }

  async remove(path: string): Promise<void> {
    await rm(path, { force: true })
  }

  async listDir(path: string): Promise<string[]> {
    try {
      return await readdir(path)
    } catch (err) {
      if (isNotFound(err)) return []
      throw err
    }
  }

  async mkdirp(path: string): Promise<void> {
    await mkdir(path, { recursive: true })
  }

  async rename(from: string, to: string): Promise<void> {
    await mkdir(dirname(to), { recursive: true })
    await rename(from, to)
  }
}
