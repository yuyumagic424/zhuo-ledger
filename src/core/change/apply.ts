import { isRefundedStatus } from '../normalize/flow'

import type { ChangeRecord, Entry, Repo } from '../model/types'

export interface ApplyChangesResult {
  applied: number
  skipped: number
}

/**
 * 变更记录里的金额字段。金额一律是正整数分（types.ts 契约），
 * changes.jsonl 是磁盘上的明文、可被手改或写坏，不能无条件信它：
 * 12.5 或 -100 一旦写进 Entry 就破了「整数分」这条硬约束。
 */
function numberField(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * 应用变更。
 *
 * - 仅原付款状态变成已退款：只更新状态；不能把付款时间当作退款时间。
 * - 平台提供实际退款入账行时，才按退款发生日新增条目。
 * - 金额/方向变了：更新原条目（这是平台改单，不是新交易）。
 * - 已忽略 / 已应用的变更不重复执行。
 */
export async function applyChanges(
  repo: Repo,
  changes: ChangeRecord[],
): Promise<ApplyChangesResult> {
  let applied = 0
  let skipped = 0
  const now = new Date().toISOString()

  for (const change of changes) {
    if (change.state !== 'detected') {
      skipped += 1
      continue
    }

    const entry = await repo.getEntry(change.entryId)
    if (entry === null) {
      skipped += 1
      continue
    }

    const afterAmount = numberField(change.after.amountCents)
    const afterFlow = stringField(change.after.flowType)
    const afterStatus = stringField(change.after.sourceStatus)
    const afterFingerprint = stringField(change.after.fingerprint)
    const afterDate = stringField(change.after.date)
    const afterOccurredAt = stringField(change.after.occurredAt)

    // 状态变成退款：微信的支出行标「已全额退款」时 flowType 仍是 expense
    // （normalize 给的是 expense + dropReason），只看 afterFlow 会漏掉这种，
    // 原支出永远不改、退款也永远不冲销。所以状态文本也要看。
    const becameRefund = isRefundedStatus(afterStatus ?? '')

    if (change.kind === 'status_changed' && becameRefund && afterFlow !== 'refund') {
      if (afterStatus !== undefined) await repo.updateEntry(entry.id, { sourceStatus: afterStatus, updatedAt: now })
    } else if (change.kind === 'status_changed' && afterFlow === 'refund') {
      // 幂等：同一份账单反复导入再应用，不能每次都加一条冲销。
      // 必须全库按 refundOf 查，不能按 entry.batchId 过滤——重新导入后
      // 原条目的 batchId 会变，按批查就找不到之前那条冲销，净额被双重冲减。
      const siblings = await repo.listEntries()
      if (siblings.some((item) => item.refundOf === entry.id)) {
        await repo.updateChange(change.id, { state: 'applied' })
        applied += 1
        continue
      }

      const refund: Entry = {
        ...entry,
        id: `e_refund_${change.id}`,
        date: afterDate ?? entry.date,
        occurredAt: afterOccurredAt ?? entry.occurredAt,
        amountCents: afterAmount ?? entry.amountCents,
        direction: 'in',
        flowType: 'refund',
        refundOf: entry.id,
        externalId: null,
        // 空 dedupKey：原单号属于原支出，冲销条目不能把索引抢走
        dedupKey: '',
        fingerprint: afterFingerprint ?? entry.fingerprint,
        sourceStatus: afterStatus,
        createdAt: now,
        updatedAt: now,
      }
      await repo.appendEntries([refund])
    } else {
      const patch: Partial<Entry> = { updatedAt: now }
      if (afterAmount !== null) patch.amountCents = afterAmount
      if (stringField(change.after.direction) !== undefined) {
        patch.direction = stringField(change.after.direction) as Entry['direction']
      }
      if (afterFlow !== undefined) patch.flowType = afterFlow as Entry['flowType']
      if (afterStatus !== undefined) patch.sourceStatus = afterStatus
      if (afterFingerprint !== undefined) patch.fingerprint = afterFingerprint
      if (afterDate !== undefined) patch.date = afterDate
      if (afterOccurredAt !== undefined) patch.occurredAt = afterOccurredAt
      await repo.updateEntry(entry.id, patch)
    }

    await repo.updateChange(change.id, { state: 'applied' })
    applied += 1
  }

  return { applied, skipped }
}
