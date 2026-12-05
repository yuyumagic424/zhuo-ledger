import type { Category, Entry, ProductDetail, Repo } from '../model/types'
import { categoryPath, validateProductDetails } from './itemized'

export const ITEM_TEXT_FIELDS = ['name', 'specification', 'unit'] as const
export const ITEM_MONEY_FIELDS = ['unitPriceCents', 'originalSubtotalCents', 'paidAmountCents'] as const

export interface ProductDraft {
  id: string
  name: string
  specification: string
  quantity: string
  unit: string
  unitPriceCents: string
  originalSubtotalCents: string
  paidAmountCents: string
  categoryId: string
}

function parseMoney(raw: string): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw)
  if (!match) throw new Error('invalid-item-money')
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  if (!Number.isSafeInteger(cents)) throw new Error('invalid-item-money')
  return cents
}

/** Blank source fields stay absent. Optional amounts are parsed directly into integer cents. */
export function parseProductDrafts(rows: readonly ProductDraft[]): ProductDetail[] {
  const result: ProductDetail[] = []
  for (const row of rows) {
    const item: ProductDetail = { id: row.id }
    for (const key of ITEM_TEXT_FIELDS) {
      const value = row[key].trim()
      if (value !== '') item[key] = value
    }
    const quantity = row.quantity.trim()
    if (quantity !== '') {
      if (!/^\d+(?:\.\d+)?$/.test(quantity)) throw new Error('invalid-quantity')
      item.quantity = Number(quantity)
      if (!Number.isFinite(item.quantity) || item.quantity <= 0) throw new Error('invalid-quantity')
    }
    for (const key of ITEM_MONEY_FIELDS) {
      const value = row[key].trim()
      if (value !== '') item[key] = parseMoney(value)
    }
    if (row.categoryId !== '') item.categoryId = row.categoryId
    if (Object.keys(item).length > 1) result.push(item)
  }
  return result
}

/** Save one existing entry, never insert another transaction. */
export async function saveBillDetails(
  repo: Pick<Repo, 'updateEntry'>,
  entry: Entry,
  patch: Partial<Entry>,
  rows: readonly ProductDraft[] | undefined,
  categories: readonly Category[],
): Promise<void> {
  if (rows !== undefined && entry.flowType !== 'expense') throw new Error('unsupported-item-flow')
  const details = rows === undefined ? entry.productDetails : parseProductDrafts(rows)
  if (rows !== undefined) {
    const previous = new Map((entry.productDetails ?? []).map((item) => [item.id, item.categoryId]))
    for (const item of details ?? []) {
      if (item.categoryId === undefined || previous.get(item.id) === item.categoryId) continue
      const path = categoryPath(categories, item.categoryId)
      if (path.some((category) => category.hidden || category.kind !== 'expense')) {
        throw new Error('invalid-item-category')
      }
    }
  }
  const total = patch.amountCents ?? entry.amountCents
  const { errors } = validateProductDetails(total, details ?? [])
  if (errors.length > 0) throw new Error(errors[0])
  // Leave preexisting details alone when the form does not expose them, or there is nothing to clear.
  const detailPatch = rows !== undefined && ((details?.length ?? 0) > 0 || entry.productDetails !== undefined)
    ? { productDetails: details }
    : {}
  await repo.updateEntry(entry.id, { ...patch, ...detailPatch }, entry)
}
