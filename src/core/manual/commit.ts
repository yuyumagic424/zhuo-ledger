/**
 * 手动记一笔的核心流程（不依赖 Obsidian）。
 *
 * 与文件导入共用同一条确定性管线（归一化 → 查重 → 分类 → 提交），
 * 但**重复判定不能只看硬重复**：手录通常不填单号，`dedupKey` 为空，
 * 去重只剩指纹一条路，而指纹命中只产出「疑似重复」。
 *
 * 旧实现（main.ts 里）只拦 `dropReason === 'duplicate'`，然后把所有决策
 * 强改成 `accept` —— 同一笔手记两次，第二次照样写进账本。这里改成：
 * 预检命中就直接返回；管线里出现任何非 accept 决策也停下，不再强改。
 */

import { commitDecisions } from '../pipeline/commit'
import { importRecords } from '../pipeline/import'
import { rawToTxn } from '../pipeline/to-txn'
import { buildManualRecord } from './record'
import { t } from '../../i18n/strings'

import type { Decision, Repo } from '../model/types'
import type { CommitResult } from '../pipeline/commit'
import type { ManualEntryInput } from './record'

export interface ManualCommitResult extends CommitResult {
  /** 判定为重复 / 疑似重复，一条都没写 */
  duplicate: boolean
}

export interface ManualImportOptions {
  /** 注入当前时间，便于测试出可重现的批次 */
  now?: () => string
}

/**
 * 这条决策是否该拦住手录。
 *
 * - `drop`：硬重复或平台状态判死，写进去就是错账；
 * - `unknown`：只有**同指纹**命中的才算重复。L3 模糊相似（带候选列表）不拦——
 *   同一个人一天买两杯咖啡、金额差一块钱，本来就该各记各的。
 */
function blocksManualCommit(decision: Decision): boolean {
  if (decision.action === 'accept') return false
  if (decision.action === 'drop') return true
  return (decision.candidates?.length ?? 0) === 0
}

/**
 * 记一笔账。
 *
 * 先算指纹查一次库（预检），命中就根本不建批次：旧实现是先建批次再发现重复，
 * 结果 `batches/raw/pending` 里留下一批永远不会提交的记录，用户下次打开审核页
 * 会看到一条来历不明的待审。
 */
export async function importManualEntry(
  input: ManualEntryInput,
  repo: Repo,
  opts: ManualImportOptions = {},
): Promise<ManualCommitResult> {
  const record = buildManualRecord(input)
  if (record === null) throw new Error(t('err.manual.incomplete'))

  // 用一次性 batchId 试归一化，只为拿 fingerprint / dedupKey，不落任何盘
  const probe = rawToTxn(record, 'manual', { batchId: 'probe' })
  if (probe !== null) {
    if (probe.dedupKey !== '' && (await repo.findByDedupKey(probe.dedupKey)) !== null) {
      return { added: 0, skipped: 1, duplicate: true }
    }
    if ((await repo.findByFingerprint(probe.fingerprint)) !== null) {
      return { added: 0, skipped: 1, duplicate: true }
    }
  }

  const created = await importRecords(
    { source: 'manual', fileName: t('err.manual.fileName', { date: input.date }), records: [record] },
    repo,
    { parsers: [], ...(opts.now === undefined ? {} : { now: opts.now }) },
  )

  // 硬重复、指纹疑似重复、状态判死——任何一种都说明不该直接写库。
  // 用户亲手敲的金额可以信，但「这是不是同一笔」得让用户自己看。
  if (created.decisions.some(blocksManualCommit)) {
    return { added: 0, skipped: 1, duplicate: true }
  }

  for (const txn of created.txns) {
    if (input.categoryId !== undefined) txn.categoryId = input.categoryId
    if (input.subCategoryId !== undefined) txn.subCategoryId = input.subCategoryId
  }

  const decisions = created.decisions.map((decision) => ({
    ...decision,
    action: 'accept' as const,
    state: 'confirmed' as const,
    origin: 'user' as const,
    locked: true,
    confidence: 1,
    issueGroup: undefined,
    dropReason: undefined,
    reasonText: undefined,
  }))

  const result = await commitDecisions(created.txns, decisions, repo)
  return { ...result, duplicate: false }
}
