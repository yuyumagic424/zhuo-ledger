/** 数据目录搬迁：先出纯清单，再按清单复制、校验、删旧。 */
import { describe, expect, it, vi } from 'vitest'
import { planRootMove, moveRoot, type VaultAdapterLike } from '../src/platform/data-root-move'

describe('数据目录搬迁清单', () => {
  it('把旧根下的文件一对一映射到新根', () => {
    const plan = planRootMove(
      ['bz-bill/storage/a.jsonl', 'bz-bill/inbox/x.csv', 'bz-bill/backup/b.zip'],
      'bz-bill',
      '账单',
    )
    expect(plan.ok).toBe(true)
    expect(plan.moves).toEqual([
      { from: 'bz-bill/storage/a.jsonl', to: '账单/storage/a.jsonl' },
      { from: 'bz-bill/inbox/x.csv', to: '账单/inbox/x.csv' },
      { from: 'bz-bill/backup/b.zip', to: '账单/backup/b.zip' },
    ])
  })

  it('库根、同目录、父子目录都不许迁', () => {
    for (const [from, to] of ([
      ['/', '账单'],
      ['bz-bill', 'bz-bill'],
      ['bz-bill', 'bz-bill/inbox'],
      ['bz-bill/storage', 'bz-bill'],
    ] as const)) {
      const plan = planRootMove(['bz-bill/storage/a.jsonl'], from, to)
      expect(plan.ok).toBe(false)
      expect(plan.moves).toEqual([])
    }
  })

  it('不属于旧根的文件不进清单', () => {
    const plan = planRootMove(['别的目录/a.jsonl'], 'bz-bill', '账单')
    expect(plan.ok).toBe(true)
    expect(plan.moves).toEqual([])
  })
})

/** 内存版 adapter：只实现搬迁用到的那几个方法 */
function fakeAdapter(files: Record<string, string>): VaultAdapterLike & { files: Map<string, string> } {
  const map = new Map(Object.entries(files))
  return {
    files: map,
    async exists(path: string) {
      return map.has(path) || [...map.keys()].some((k) => k.startsWith(`${path}/`))
    },
    async list(path: string) {
      const prefix = `${path}/`
      const files: string[] = []
      const folders: string[] = []
      for (const key of map.keys()) {
        if (!key.startsWith(prefix)) continue
        const rest = key.slice(prefix.length)
        if (rest.includes('/')) {
          const folder = `${path}/${rest.split('/')[0]}`
          if (!folders.includes(folder)) folders.push(folder)
        } else {
          files.push(key)
        }
      }
      return { files, folders }
    },
    async readBinary(path: string) {
      const text = map.get(path)
      if (text === undefined) throw new Error(`missing ${path}`)
      return new TextEncoder().encode(text).buffer
    },
    async writeBinary(path: string, data: ArrayBuffer) {
      map.set(path, new TextDecoder().decode(data))
    },
    async mkdir(path: string) {
      void path
    },
    async rmdir(path: string, recursive: boolean) {
      if (!recursive) throw new Error('need recursive')
      for (const key of [...map.keys()]) if (key === path || key.startsWith(`${path}/`)) map.delete(key)
    },
  }
}

describe('数据目录搬迁执行', () => {
  const seed = {
    'bz-bill/storage/a.jsonl': '{"amount":100}',
    'bz-bill/storage/raw/b.jsonl': '{"amount":200}',
    'bz-bill/inbox/x.csv': 'a,b\n1,2',
    'bz-bill/backup/z.txt': 'old backup',
    'notes.md': '别动我',
  }

  it('复制后逐字节校验，通过才删旧目录', async () => {
    const adapter = fakeAdapter(seed)
    const result = await moveRoot(adapter, 'bz-bill', '账单', () => undefined)
    expect(result.ok).toBe(true)
    expect(result.moved).toBe(4)
    expect(adapter.files.get('账单/storage/a.jsonl')).toBe('{"amount":100}')
    expect(adapter.files.get('账单/storage/raw/b.jsonl')).toBe('{"amount":200}')
    expect(adapter.files.has('bz-bill/storage/a.jsonl')).toBe(false)
    expect(adapter.files.get('notes.md')).toBe('别动我')
  })

  it('目标目录已有文件时直接拒绝，旧数据一个字节都不动', async () => {
    const adapter = fakeAdapter({ ...seed, '账单/storage/a.jsonl': '另一份账本' })
    const result = await moveRoot(adapter, 'bz-bill', '账单', () => undefined)
    expect(result.ok).toBe(false)
    expect(adapter.files.get('bz-bill/storage/a.jsonl')).toBe('{"amount":100}')
    expect(adapter.files.get('账单/storage/a.jsonl')).toBe('另一份账本')
  })

  it('复制出错时清掉半份副本，并保留旧目录', async () => {
    const adapter = fakeAdapter(seed)
    const write = adapter.writeBinary.bind(adapter)
    let calls = 0
    adapter.writeBinary = async (path, data) => {
      if (++calls === 2) throw new Error('disk full')
      return write(path, data)
    }
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const result = await moveRoot(adapter, 'bz-bill', '账单', () => undefined)
    expect(result.ok).toBe(false)
    expect(adapter.files.has('bz-bill/storage/a.jsonl')).toBe(true)
    expect([...adapter.files.keys()].some((k) => k.startsWith('账单/'))).toBe(false)
  })
})
