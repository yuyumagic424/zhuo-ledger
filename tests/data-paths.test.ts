/**
 * 数据容器：默认库根 bz-bill，插件自己在里面分 storage / backup / inbox / attachments。
 * 这一层是纯字符串计算，不碰 Obsidian。
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DATA_ROOT,
  flattenStorePath,
  attachmentDirOf,
  backupDirOf,
  inboxDirOf,
  isScatteredLegacyDir,
  normalizeDataRoot,
  resolveDataRoot,
  storeDirOf,
} from '../src/platform/data-paths'

describe('数据容器路径', () => {
  it('默认把所有东西收进库根 zhuo-ledger 一个目录', () => {
    const root = normalizeDataRoot('')
    expect(root).toBe('zhuo-ledger')
    expect(DEFAULT_DATA_ROOT).toBe('zhuo-ledger')
    expect(storeDirOf(root)).toBe('zhuo-ledger')
    expect(backupDirOf(root)).toBe('zhuo-ledger/backup')
    expect(inboxDirOf(root)).toBe('zhuo-ledger/inbox')
    expect(attachmentDirOf(root)).toBe('zhuo-ledger/attachments')
  })

  it('keeps an existing legacy directory without moving it, but gives fresh vaults the new name', async () => {
    const oldExists = async (path: string) => path === 'ob-personal-finance'
    expect(await resolveDataRoot(undefined, oldExists)).toBe('ob-personal-finance')
    expect(await resolveDataRoot('', oldExists)).toBe('ob-personal-finance')
    expect(await resolveDataRoot('/invalid', oldExists)).toBe('ob-personal-finance')
    expect(await resolveDataRoot(undefined, async () => false)).toBe('zhuo-ledger')
    expect(await resolveDataRoot('zhuo-ledger', oldExists)).toBe('zhuo-ledger')
    expect(await resolveDataRoot('自訂帳本', oldExists)).toBe('自訂帳本')
    expect(await resolveDataRoot('ob-personal-finance', async () => false)).toBe('ob-personal-finance')
  })

  it('换数据目录后四个子目录跟着走', () => {
    const root = normalizeDataRoot('  My\\Bills  ')
    expect(root).toBe('My/Bills')
    expect(storeDirOf(root)).toBe('My/Bills')
    expect(backupDirOf(root)).toBe('My/Bills/backup')
    expect(inboxDirOf(root)).toBe('My/Bills/inbox')
    expect(attachmentDirOf(root)).toBe('My/Bills/attachments')
  })

  it('账本直接写在容器根，旧版 storage/ 里的文件原样上提', () => {
    expect(flattenStorePath('ob-personal-finance', 'ob-personal-finance/storage/a.jsonl')).toBe('ob-personal-finance/a.jsonl')
    expect(flattenStorePath('ob-personal-finance', 'ob-personal-finance/storage/raw/b.jsonl')).toBe('ob-personal-finance/raw/b.jsonl')
    expect(flattenStorePath('ob-personal-finance', 'bz-bill/storage/raw/b.jsonl')).toBe('')
    expect(flattenStorePath('账单', '别处/a.jsonl')).toBe('')
  })

  it('拒绝库根、绝对路径、上跳与点目录', () => {
    for (const bad of ['/', '', '..', '../x', 'a/../b', '/abs', '.obsidian/x', 'a//b']) {
      expect(normalizeDataRoot(bad)).toBe(DEFAULT_DATA_ROOT)
    }
  })

  it('does not use upstream data directories', () => {
    for (const root of ['bz-bill', 'BZ-BILL/sub', 'bz-bill-inbox', 'bz-bill-attachments']) {
      expect(normalizeDataRoot(root)).toBe(DEFAULT_DATA_ROOT)
    }
  })

  it('认得出旧版散在库根的两个目录', () => {
    expect(isScatteredLegacyDir('bz-bill-inbox')).toBe(true)
    expect(isScatteredLegacyDir('bz-bill-attachments')).toBe(true)
    expect(isScatteredLegacyDir('收件箱')).toBe(false)
  })
})
