import { describe, expect, it } from 'vitest'

import { draftsToRecords } from '../src/core/ai/vision'
import type { VisionDraft } from '../src/core/ai/vision'
import { MemoryRepo } from '../src/core/store/memory-repo'
import { importRecords } from '../src/core/pipeline/import'
import { commitDecisions } from '../src/core/pipeline/commit'
import type { RawRecord } from '../src/core/model/types'

function draft(overrides: Partial<VisionDraft> = {}): VisionDraft {
  return {
    occurredAt: '2026-11-27T12:31:00+08:00',
    date: '2026-11-27',
    merchant: '瑞幸咖啡',
    merchantKey: '瑞幸咖啡',
    amountCents: 1800,
    flowType: 'expense',
    rawText: '{}',
    ...overrides,
  }
}

describe('截图附件随行流转', () => {
  it('draftsToRecords 把图路径挂到同一张图识别出的每一笔上', () => {
    const records = draftsToRecords(
      [draft({ imageIndex: 0 }), draft({ imageIndex: 0 }), draft({ imageIndex: 1 })],
      1,
      new Map([
        [0, ['bz-bill-attachments/2026-11/bz-a.png']],
        [1, ['bz-bill-attachments/2026-11/bz-b.png']],
      ]),
    )

    expect(records[0]?.attachments).toEqual(['bz-bill-attachments/2026-11/bz-a.png'])
    expect(records[1]?.attachments).toEqual(['bz-bill-attachments/2026-11/bz-a.png'])
    expect(records[2]?.attachments).toEqual(['bz-bill-attachments/2026-11/bz-b.png'])
  })

  it('没有 imageIndex 时不带附件', () => {
    const records = draftsToRecords([draft()], 1, new Map())
    expect(records[0]?.attachments).toBeUndefined()
  })

  it('导入到入库，附件一路保留', async () => {
    const repo = new MemoryRepo()
    const path = 'bz-bill-attachments/2026-11/bz-shot.png'
    const records: RawRecord[] = draftsToRecords([draft({ imageIndex: 0 })], 1, new Map([[0, [path]]]))

    const imported = await importRecords(
      { source: 'screenshot', fileName: '截图 1 张', records },
      repo,
      { parsers: [] },
    )

    const decisions = imported.decisions.map((decision) => ({
      ...decision,
      action: 'accept' as const,
      state: 'confirmed' as const,
    }))
    await commitDecisions(imported.txns, decisions, repo)

    const entries = await repo.listEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0]?.attachments).toEqual([path])
  })

  it('修改附件列表后能读回', async () => {
    const repo = new MemoryRepo()
    const records: RawRecord[] = draftsToRecords(
      [draft({ imageIndex: 0 })],
      1,
      new Map([[0, ['a/1.png']]]),
    )
    const imported = await importRecords(
      { source: 'screenshot', fileName: '截图', records },
      repo,
      { parsers: [] },
    )
    await commitDecisions(
      imported.txns,
      imported.decisions.map((decision) => ({
        ...decision,
        action: 'accept' as const,
        state: 'confirmed' as const,
      })),
      repo,
    )

    const entry = (await repo.listEntries())[0]!
    await repo.updateEntry(entry.id, { attachments: ['a/1.png', 'a/2.png'] })
    expect((await repo.getEntry(entry.id))?.attachments).toEqual(['a/1.png', 'a/2.png'])
  })
})
