/**
 * 测试用最小 DataAdapter。
 *
 * 只实现插件会用到的方法，文件与目录都放在内存里。
 * - write 要求父目录已存在（证明调用方真的建了父目录）
 * - append 要求文件已存在（证明「不存在 → write」不是靠 append 硬来）
 * - remove / rmdir 遇到不存在的路径会抛错（证明调用方先 exists 再删）
 */

import type { DataAdapter } from 'obsidian'

export class FakeDataAdapter {
  readonly files = new Map<string, string>()
  readonly binaries = new Map<string, Uint8Array>()
  readonly dirs = new Set<string>()
  readonly mkdirCalls: string[] = []

  failRead: Error | undefined
  failExists: Error | undefined
  failList: Error | undefined

  async exists(path: string): Promise<boolean> {
    if (this.failExists) throw this.failExists
    return this.files.has(path) || this.binaries.has(path) || this.dirs.has(path)
  }

  async read(path: string): Promise<string> {
    if (this.failRead) throw this.failRead
    const content = this.files.get(path)
    if (content === undefined) throw new Error(`文件不存在：${path}`)
    return content
  }

  async readBinary(path: string): Promise<ArrayBuffer> {
    const content = this.binaries.get(path)
    if (content === undefined) throw new Error(`文件不存在：${path}`)
    return content.buffer.slice(
      content.byteOffset,
      content.byteOffset + content.byteLength,
    ) as ArrayBuffer
  }

  async write(path: string, content: string): Promise<void> {
    this.requireParent(path)
    this.files.set(path, content)
  }

  async writeBinary(path: string, content: ArrayBuffer): Promise<void> {
    this.requireParent(path)
    this.binaries.set(path, new Uint8Array(content))
  }

  async append(path: string, content: string): Promise<void> {
    const previous = this.files.get(path)
    if (previous === undefined) throw new Error(`不能 append 到不存在的文件：${path}`)
    this.files.set(path, previous + content)
  }

  async remove(path: string): Promise<void> {
    const removed = [
      this.files.delete(path),
      this.binaries.delete(path),
      this.dirs.delete(path),
    ].some(Boolean)
    if (!removed) {
      throw new Error(`不能删除不存在的路径：${path}`)
    }
  }

  async list(path: string): Promise<{ files: string[]; folders: string[] }> {
    if (this.failList) throw this.failList
    if (!this.dirs.has(path)) throw new Error(`目录不存在：${path}`)

    const prefix = `${path}/`
    const directChildren = (paths: Iterable<string>): string[] =>
      [...paths].filter((candidate) => {
        if (!candidate.startsWith(prefix)) return false
        return !candidate.slice(prefix.length).includes('/')
      })

    return {
      files: directChildren([...this.files.keys(), ...this.binaries.keys()]),
      folders: directChildren(this.dirs),
    }
  }

  async mkdir(path: string): Promise<void> {
    this.mkdirCalls.push(path)
    this.dirs.add(path)
  }

  async rmdir(path: string, recursive: boolean): Promise<void> {
    if (!this.dirs.has(path)) throw new Error(`目录不存在：${path}`)
    const prefix = `${path}/`
    if (!recursive) {
      const hasChild = [...this.files.keys(), ...this.binaries.keys(), ...this.dirs].some(
        (candidate) =>
          candidate.startsWith(prefix) && !candidate.slice(prefix.length).includes('/'),
      )
      if (hasChild) throw new Error(`目录非空：${path}`)
    }
    for (const file of [...this.files.keys()]) {
      if (file.startsWith(prefix)) this.files.delete(file)
    }
    for (const file of [...this.binaries.keys()]) {
      if (file.startsWith(prefix)) this.binaries.delete(file)
    }
    for (const dir of [...this.dirs]) {
      if (dir === path || dir.startsWith(prefix)) this.dirs.delete(dir)
    }
  }

  async stat(
    path: string,
  ): Promise<{ type: 'file' | 'folder'; ctime: number; mtime: number; size: number } | null> {
    const content = this.files.get(path)
    if (content !== undefined) {
      return { type: 'file', ctime: 0, mtime: 0, size: content.length }
    }
    const binary = this.binaries.get(path)
    if (binary !== undefined) {
      return { type: 'file', ctime: 0, mtime: 0, size: binary.byteLength }
    }
    if (this.dirs.has(path)) return { type: 'folder', ctime: 0, mtime: 0, size: 0 }
    return null
  }

  private requireParent(path: string): void {
    const index = path.lastIndexOf('/')
    if (index <= 0) return
    const parent = path.slice(0, index)
    if (!this.dirs.has(parent)) throw new Error(`父目录不存在：${parent}`)
  }
}

export function asDataAdapter(adapter: FakeDataAdapter): DataAdapter {
  return adapter as unknown as DataAdapter
}
