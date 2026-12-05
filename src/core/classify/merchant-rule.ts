import type { Category, Repo, Rule } from '../model/types'
import { sha1Hex } from '../util/sha1'

/** Save a reusable local category rule. Reclassifying the same merchant updates its rule. */
export async function saveMerchantRule(
  repo: Pick<Repo, 'putRule'>,
  merchantKey: string,
  category: Pick<Category, 'id' | 'parentId'>,
): Promise<void> {
  const rule: Rule = {
    id: `rule_merchant_${sha1Hex(merchantKey).slice(0, 12)}`,
    scope: { type: 'merchant', value: merchantKey },
    action: 'categorize',
    categoryId: category.parentId ?? category.id,
    origin: 'user',
    hitCount: 0,
    priority: 100,
    enabled: true,
  }
  if (category.parentId !== undefined) rule.subCategoryId = category.id
  await repo.putRule(rule)
}
