/**
 * ObsidianFilePort：移动端唯一能跑的文件实现。
 *
 * 用内存里的假 DataAdapter 驱动，不碰真实文件系统。
 * 重点覆盖那些「出错时不能让插件崩」的边界：文件不存在、目录不存在、
 * adapter 抛错、父目录缺失。
 */

import { describe, expect, it } from 'vitest'

import { ObsidianFilePort } from '../src/platform/obsidian-file-port'
import { asDataAdapter, FakeDataAdapter } from './helpers/fake-data-adapter'

function makePort(): { adapter: FakeDataAdapter; port: ObsidianFilePort } {
  const adapter = new FakeDataAdapter()
  return { adapter, port: new ObsidianFilePort(asDataAdapter(adapter)) }
}

// ============================================================
// appendText
// ============================================================

describe('appendText', () => {
  it('文件不存在时走 write，创建文件并写入内容', async () => {
    const { adapter, port } = makePort()

    await port.appendText('store/log.jsonl', '第一行\n')

    expect(adapter.files.get('store/log.jsonl')).toBe('第一行\n')
    expect(adapter.dirs.has('store')).toBe(true)
  })

  it('文件已存在时走 append，保留旧内容并追加新内容', async () => {
    const { adapter, port } = makePort()
    adapter.dirs.add('store')
    adapter.files.set('store/log.jsonl', '第一行\n')

    await port.appendText('store/log.jsonl', '第二行\n')

    expect(adapter.files.get('store/log.jsonl')).toBe('第一行\n第二行\n')
  })
})

// ============================================================
// readText
// ============================================================

describe('readText', () => {
  it('文件存在时返回原文', async () => {
    const { adapter, port } = makePort()
    adapter.files.set('store/batch.jsonl', '{"id":"b1"}\n')

    await expect(port.readText('store/batch.jsonl')).resolves.toBe('{"id":"b1"}\n')
  })

  it('文件不存在时返回 null', async () => {
    const { port } = makePort()

    await expect(port.readText('store/missing.jsonl')).resolves.toBeNull()
  })

  it('adapter.read 抛错时向上抛，不吞成空库', async () => {
    const { adapter, port } = makePort()
    adapter.files.set('store/broken.jsonl', '内容')
    adapter.failRead = new Error('读取失败')

    // 吞掉 IO 错误会让索引以空库启动，去重全失效——必须让上层看到
    await expect(port.readText('store/broken.jsonl')).rejects.toThrow('读取失败')
  })

  it('adapter.exists 抛错时也按读不到处理', async () => {
    const { adapter, port } = makePort()
    adapter.failExists = new Error('exists 失败')

    await expect(port.readText('store/anything.jsonl')).resolves.toBeNull()
  })
})

// ============================================================
// listDir
// ============================================================

describe('listDir', () => {
  it('目录不存在时返回空数组', async () => {
    const { port } = makePort()

    await expect(port.listDir('store/txns')).resolves.toEqual([])
  })

  it('只返回条目名：剥掉目录前缀，且不混入更深层级', async () => {
    const { adapter, port } = makePort()
    adapter.dirs.add('store')
    adapter.dirs.add('store/txns')
    adapter.dirs.add('other')
    adapter.files.set('store/2026-03.jsonl', '')
    adapter.files.set('store/txns/2026-04.jsonl', '')
    adapter.files.set('other/ignore.txt', '')

    const names = await port.listDir('store')

    expect(names.sort()).toEqual(['2026-03.jsonl', 'txns'])
  })

  it('adapter.list 抛错时向上抛，不吞成空目录', async () => {
    const { adapter, port } = makePort()
    adapter.dirs.add('store')
    adapter.failList = new Error('列目录失败')

    await expect(port.listDir('store')).rejects.toThrow('列目录失败')
  })
})

// ============================================================
// mkdirp
// ============================================================

describe('mkdirp', () => {
  it('逐层创建多级目录', async () => {
    const { adapter, port } = makePort()

    await port.mkdirp('a/b/c')

    expect(adapter.mkdirCalls).toEqual(['a', 'a/b', 'a/b/c'])
    expect([...adapter.dirs].sort()).toEqual(['a', 'a/b', 'a/b/c'])
  })

  it('目录已存在时不重复创建', async () => {
    const { adapter, port } = makePort()
    adapter.dirs.add('a')
    adapter.dirs.add('a/b')

    await port.mkdirp('a/b')

    expect(adapter.mkdirCalls).toEqual([])
  })

  it('空路径与 "." 直接返回，不创建任何目录', async () => {
    const { adapter, port } = makePort()

    await port.mkdirp('')
    await port.mkdirp('.')

    expect(adapter.mkdirCalls).toEqual([])
  })
})

// ============================================================
// remove
// ============================================================

describe('remove', () => {
  it('删除已存在的文件', async () => {
    const { adapter, port } = makePort()
    adapter.files.set('store/old.jsonl', '旧内容')

    await port.remove('store/old.jsonl')

    expect(adapter.files.has('store/old.jsonl')).toBe(false)
  })

  it('文件不存在时不抛错', async () => {
    const { port } = makePort()

    await expect(port.remove('store/never-existed.jsonl')).resolves.toBeUndefined()
  })
})

// ============================================================
// writeText
// ============================================================

describe('writeText', () => {
  it('写文件时自动创建缺失的父目录', async () => {
    const { adapter, port } = makePort()

    await port.writeText('store/txns/2026-03.jsonl', '{"id":"e1"}\n')

    expect(adapter.files.get('store/txns/2026-03.jsonl')).toBe('{"id":"e1"}\n')
    expect(adapter.dirs.has('store')).toBe(true)
    expect(adapter.dirs.has('store/txns')).toBe(true)
  })

  it('覆盖已有文件而不是追加', async () => {
    const { adapter, port } = makePort()
    adapter.dirs.add('store')
    adapter.files.set('store/config.json', '旧内容')

    await port.writeText('store/config.json', '新内容')

    expect(adapter.files.get('store/config.json')).toBe('新内容')
  })
})
