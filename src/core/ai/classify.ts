/**
 * AI 分类编排：待审核 txn → 商户聚合 → 分批问模型 → 建议列表。
 *
 * 三个刻意的取舍：
 *
 * 1. **按商户聚合，不按笔数**。一年账单 995 笔里有 170 笔「商户未识别」，
 *    但只有 81 个不同商户——一笔一问要花 170 次，按商户问只要 2 次。
 * 2. **失败不阻断**。某一批网络炸了就把警告记下来继续下一批，
 *    已经拿到的建议照常生效。AI 是增强功能，挂了就退回人工，不能拦着导入。
 * 3. **不写库**。这里只返回建议，落地由 `applySuggestions` 在内存里做，
 *    真正入库仍然要用户点确认。
 */

import { suggestionKey } from './cache'
import { t } from '../../i18n/strings'
import { parseClassifyResponse } from './parse'
import { buildClassifyPrompt } from './prompt'

import type { Txn } from '../model/types'
import type {
  AiClassifyDeps,
  AiClassifyResult,
  AiPromptItem,
  AiSuggestion,
  ParsedSuggestion,
} from './types'

/** 一批问多少个商户。30 个实测 1.5 秒、268 个输出 token，再大就要等 */
const DEFAULT_BATCH_SIZE = 30

/**
 * 同时在飞的请求数。
 *
 * 单批耗时在真实网络里从 1 秒到 60 秒都出现过（服务端排队），
 * 串行等于把最坏情况乘以批数；并发 3 路能把总时长压到「最慢那一批」，
 * 又不至于被限流。
 */
const DEFAULT_CONCURRENCY = 3

/** 模型弃权时的置信度：不参与任何提升，只是标明「问过了」 */
const ABSTAIN_CONFIDENCE = 0

/** 模型给分类时的置信度。低于 0.9：够可用，但不该让用户滑过去 */
const ANSWER_CONFIDENCE = 0.8

function defaultNow(): string {
  return new Date().toISOString()
}

/**
 * 待审核 txn → 唯一商户列表。
 *
 * 跳过两类：转账（不参与收支统计，分类没有意义）与空商户名
 * （真实样本里「转账-退款」的商户就是 `/`，问模型也问不出东西）。
 */
function collectItems(txns: Txn[]): Map<string, AiPromptItem> {
  const items = new Map<string, AiPromptItem>()

  for (const txn of txns) {
    if (txn.flowType === 'transfer') continue

    const merchantKey = txn.merchantKey.trim()
    if (merchantKey === '') continue

    const key = suggestionKey(txn.flowType, merchantKey)
    if (items.has(key)) continue

    const item: AiPromptItem = {
      merchantKey,
      merchant: txn.merchant,
      flowType: txn.flowType,
    }
    if (txn.description !== undefined && txn.description !== '') item.description = txn.description
    if (txn.tradeType !== undefined && txn.tradeType !== '') item.tradeType = txn.tradeType

    items.set(key, item)
  }
  return items
}

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = []
  for (let index = 0; index < list.length; index += size) {
    out.push(list.slice(index, index + size))
  }
  return out
}

/** 解析结果 + 元信息 → 完整的建议记录 */
function toSuggestion(
  parsed: ParsedSuggestion,
  model: string,
  createdAt: string,
): AiSuggestion {
  const base: AiSuggestion = {
    merchantKey: parsed.merchantKey,
    flowType: parsed.flowType,
    categoryId: parsed.categoryId,
    confidence: parsed.categoryId === null ? ABSTAIN_CONFIDENCE : ANSWER_CONFIDENCE,
    model,
    createdAt,
  }
  if (parsed.subCategoryId !== undefined) base.subCategoryId = parsed.subCategoryId
  return base
}

export async function aiClassifyTxns(
  txns: Txn[],
  deps: AiClassifyDeps,
): Promise<AiClassifyResult> {
  const now = deps.now ?? defaultNow
  const batchSize = Math.max(1, deps.batchSize ?? DEFAULT_BATCH_SIZE)

  const all = collectItems(txns)

  // 缓存命中：这些商户不再花钱
  const cached = new Map<string, AiSuggestion>()
  for (const item of deps.cache ?? []) {
    cached.set(suggestionKey(item.flowType, item.merchantKey), item)
  }

  const suggestions: AiSuggestion[] = []
  const pending: AiPromptItem[] = []
  let fromCache = 0

  for (const [key, item] of all) {
    const hit = cached.get(key)
    if (hit === undefined) {
      pending.push(item)
      continue
    }
    suggestions.push(hit)
    fromCache += 1
  }

  const warnings: string[] = []
  const batches = chunk(pending, batchSize)

  // 没东西可问：别白发一个空 prompt 出去。
  // 注意这里也要补退款继承：整批都命中缓存时直接 return 的话，
  // 缓存里弃权的退款永远拿不到同商户支出的分类。
  if (batches.length === 0) {
    if (all.size > 0 && deps.onProgress !== undefined) deps.onProgress(all.size, all.size)
    return {
      suggestions: inheritRefundCategories(suggestions),
      batches: 0,
      fromCache,
      warnings,
    }
  }

  // 小批次并发：单批最坏情况 60 秒（服务端排队），串行会把最坏情况乘以批数
  const concurrency = Math.min(
    batches.length,
    Math.max(1, deps.concurrency ?? DEFAULT_CONCURRENCY),
  )
  let cursor = 0
  let done = fromCache

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= batches.length) return

      const batch = batches[index]!
      const built = buildClassifyPrompt(batch, deps.categories)

      try {
        const response = await deps.port.chat({
          model: deps.model,
          messages: [{ role: 'user', content: built.prompt }],
          temperature: 0,
          json: true,
        })
        const createdAt = now()
        for (const parsed of parseClassifyResponse(response.content, built.items, built.menu)) {
          suggestions.push(toSuggestion(parsed, deps.model, createdAt))
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        warnings.push(t('err.import.batchFailed', { index: index + 1, count: batch.length, message }))
      }

      done += batch.length
      if (deps.onProgress !== undefined) deps.onProgress(done, all.size)
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker))

  return { suggestions: inheritRefundCategories(suggestions), batches: batches.length, fromCache, warnings }
}

/**
 * 退款继承同商户的支出分类。
 *
 * 真实数据里 Valve 的 3 笔支出被判成「娱乐>游戏」，同名的 3 笔退款模型却填了 0。
 * 退款冲销的是同一笔消费，分类必须一致——落在两个分类里，统计会同时
 * 多出一笔支出和一笔别的收入，净额看着对，分类账全乱。
 *
 * 只补 AI 弃权的退款：模型自己给了答案就尊重它的判断。
 */
function inheritRefundCategories(suggestions: AiSuggestion[]): AiSuggestion[] {
  const spendByMerchant = new Map<string, AiSuggestion>()
  for (const item of suggestions) {
    if (item.flowType !== 'expense' || item.categoryId === null) continue
    if (!spendByMerchant.has(item.merchantKey)) spendByMerchant.set(item.merchantKey, item)
  }
  if (spendByMerchant.size === 0) return suggestions

  return suggestions.map((item) => {
    if (item.flowType !== 'refund' || item.categoryId !== null) return item
    const source = spendByMerchant.get(item.merchantKey)
    if (source === undefined) return item

    const inherited: AiSuggestion = {
      merchantKey: item.merchantKey,
      flowType: item.flowType,
      categoryId: source.categoryId,
      confidence: source.confidence,
      model: item.model,
      createdAt: item.createdAt,
    }
    if (source.subCategoryId !== undefined) inherited.subCategoryId = source.subCategoryId
    return inherited
  })
}
