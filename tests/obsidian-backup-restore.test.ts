/**
 * 备份恢复：路径搬家后库根可能还没有 `bz-bill/`，
 * 恢复必须逐层建目录，不能假设父目录已经存在。
 */

import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'

import type { App } from 'obsidian'

import { DATA_ROOT, STORE_DIR } from '../src/platform/data-paths'
import { BackupStore } from '../src/platform/obsidian-backup'

import { asDataAdapter, FakeDataAdapter } from './helpers/fake-data-adapter'

function makeStore(): { adapter: FakeDataAdapter; store: BackupStore } {
  const adapter = new FakeDataAdapter()
  const app = { vault: { adapter: asDataAdapter(adapter) } } as unknown as App
  return { adapter, store: new BackupStore(app) }
}

describe('BackupStore.restore', () => {
  it('库根目录还不存在时，恢复会逐层建目录', async () => {
    const { adapter, store } = makeStore()
    const zip = zipSync({ 'txns/2026-11.jsonl': strToU8('{"id":"e1"}\n') })

    const result = await store.restore(STORE_DIR, zip)

    expect(result.files).toBe(1)
    expect(adapter.mkdirCalls).toEqual([...new Set([DATA_ROOT, STORE_DIR]), `${STORE_DIR}/txns`])
    const bytes = adapter.binaries.get(`${STORE_DIR}/txns/2026-11.jsonl`)
    expect(bytes === undefined ? null : new TextDecoder().decode(bytes)).toBe('{"id":"e1"}\n')
  })
})
