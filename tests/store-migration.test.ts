import { describe, expect, it } from 'vitest'
import { migrateLegacyStore } from '../src/platform/store-migration'
import { asDataAdapter, FakeDataAdapter } from './helpers/fake-data-adapter'

describe('independent plugin upstream data isolation', () => {
  it('never copies or deletes an upstream ledger', async () => {
    const adapter = new FakeDataAdapter()
    const old = '.obsidian/plugins/bz-bill/store'
    adapter.dirs.add(old)
    adapter.files.set(old + '/entries.jsonl', '{"id":"original"}\n')
    expect(await migrateLegacyStore(asDataAdapter(adapter), '.obsidian')).toBe(0)
    expect(adapter.files.get(old + '/entries.jsonl')).toBe('{"id":"original"}\n')
    expect(adapter.dirs.has(old)).toBe(true)
    expect(adapter.files.size).toBe(1)
  })
  it('does not write a migration marker or touch an empty vault', async () => {
    const adapter = new FakeDataAdapter()
    expect(await migrateLegacyStore(asDataAdapter(adapter), '.obsidian')).toBe(0)
    expect(adapter.files.size).toBe(0)
  })
  it('does not change either ledger even when passed an upstream data root', async () => {
    const adapter = new FakeDataAdapter()
    adapter.files.set('bz-bill/entries.jsonl', 'original')
    adapter.files.set('ob-personal-finance/entries.jsonl', 'independent')
    expect(await migrateLegacyStore(asDataAdapter(adapter), '.obsidian', 'bz-bill')).toBe(0)
    expect(adapter.files.get('bz-bill/entries.jsonl')).toBe('original')
    expect(adapter.files.get('ob-personal-finance/entries.jsonl')).toBe('independent')
    expect(adapter.files.size).toBe(2)
  })
})
