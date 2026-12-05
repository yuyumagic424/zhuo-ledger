/**
 * 把 AI 建议落到内存里的 txn / decision 上。
 *
 * 为什么只改内存、不写库：`Txn` 是「待审核草稿」，用户点确认才变成 `Entry`。
 * 建议在草稿上生效，用户看得见、能改、能撤销；直接写库就等于 AI 替用户做了决定，
 * 违反「AI 只产出建议，写库永远走确定性代码」。
 *
 * 三条硬规则：
 * - 只碰 `accept` + `merchant_unknown` + 未锁定的行。删除、合并、疑似重复都不归它管。
 * - AI 弃权（`categoryId === null`）时不动分类，只把理由写清楚，好让用户知道问过了。
 * - 分类 ID 必须在分类树里存在。模型编造 ID 的代价太隐蔽了（会静默落进「其他」）。
 */

import { categoryDisplayName } from '../../i18n/labels'
import { t } from '../../i18n/strings'
import { getCategoryById } from '../classify'

import type { Decision, Txn } from '../model/types'
import type { AiSuggestion, ApplyResult } from './types'
import { suggestionKey } from './cache'

/**
 * AI 给分类时的置信度。
 *
 * 0.8 是**刻意**卡在这个位置：`tierOf` 的绿区门槛是 0.9，所以 AI 分类的结果
 * 仍然留在黄区，用户必须扫一眼。理由：金额错了用户一眼能看见，分类错了看不见。
 */
const AI_CONFIDENCE = 0.8

/** 弃权文案：说清楚「问过了，模型也不知道」，而不是笼统的「未识别」 */
function abstainText(): string {
  return t('ai.abstain')
}

/** 分类的展示文本：二级带父级路径（`居住>装修建材`） */
function categoryLabelOf(categoryId: string, subCategoryId?: string): string | null {
  const target = subCategoryId ?? categoryId
  const category = getCategoryById(target)
  if (category === undefined) return null

  if (subCategoryId !== undefined) {
    const parent = getCategoryById(categoryId)
    return parent === undefined
      ? categoryDisplayName(category)
      : `${categoryDisplayName(parent)}>${categoryDisplayName(category)}`
  }
  return categoryDisplayName(category)
}

export interface ApplyOptions {
  /**
   * `unknown`：只处理「商户未识别」的行（默认，省钱）。
   * `review`：复核整批已分类的行——AI 与现有分类不同时不覆盖，
   * 只标成 `category_conflict` 让用户看见。
   */
  mode?: 'unknown' | 'review'
}

export function applySuggestions(
  txns: Txn[],
  decisions: Decision[],
  suggestions: AiSuggestion[],
  opts: ApplyOptions = {},
): ApplyResult {
  const mode = opts.mode ?? 'unknown'
  const byKey = new Map<string, AiSuggestion>()
  for (const item of suggestions) {
    byKey.set(suggestionKey(item.flowType, item.merchantKey), item)
  }

  const txnById = new Map<string, Txn>()
  for (const txn of txns) txnById.set(txn.id, txn)

  const nextTxns = new Map<string, Txn>()
  const nextDecisions: Decision[] = decisions.map((decision) => {
    const eligible =
      decision.action === 'accept' &&
      !decision.locked &&
      (mode === 'review' || decision.issueGroup === 'merchant_unknown')
    if (!eligible) return decision

    const txn = txnById.get(decision.txnId)
    if (txn === undefined) return decision

    const suggestion = byKey.get(suggestionKey(txn.flowType, txn.merchantKey))
    if (suggestion === undefined) return decision

    // 弃权：分类保持原样，只把理由换成「问过了，认不出」
    if (suggestion.categoryId === null) {
      return { ...decision, reasonText: abstainText() }
    }

    const label = categoryLabelOf(suggestion.categoryId, suggestion.subCategoryId)
    // 分类树里没有这个 ID：模型编的，当作弃权，绝不落地
    if (label === null) {
      return { ...decision, reasonText: abstainText() }
    }

    // 复核模式：已经有分类的行不覆盖，只把分歧标出来让用户决定。
    // 覆盖的代价是用户看不见——这正是「AI 分类留在黄区」要防的事。
    const current = txn.subCategoryId ?? txn.categoryId
    const hasCategory = current !== undefined && current !== '' && current !== 'cat_other'
    if (mode === 'review' && hasCategory) {
      if (current === (suggestion.subCategoryId ?? suggestion.categoryId)) {
        return { ...decision, reasonText: t('ai.reason.same', { label }) }
      }
      return {
        ...decision,
        issueGroup: 'category_conflict',
        confidence: 0.5,
        reasonText: t('ai.reason.change', { label }),
      }
    }

    const patched: Txn = { ...txn, categoryId: suggestion.categoryId }
    if (suggestion.subCategoryId === undefined) delete patched.subCategoryId
    else patched.subCategoryId = suggestion.subCategoryId
    nextTxns.set(txn.id, patched)

    return {
      ...decision,
      origin: 'ai',
      confidence: AI_CONFIDENCE,
      reasonText: t('ai.reason.suggest', { label }),
    }
  })

  return {
    txns: txns.map((txn) => nextTxns.get(txn.id) ?? txn),
    decisions: nextDecisions,
  }
}
