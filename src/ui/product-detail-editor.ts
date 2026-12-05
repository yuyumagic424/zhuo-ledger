import type { Category, ProductDetail } from '../core/model/types'
import { categoryPath } from '../core/entry/itemized'
import { type ProductDraft, ITEM_MONEY_FIELDS } from '../core/entry/product-edit'
import { centsToYuan } from '../core/normalize/money'
import { isChineseUI } from '../i18n/strings'

const zh = {
  heading: '商品明细', hint: '只填来源已有的信息；缺项可留空。若填写全部实付金额，合计必须等于这笔账单。', add: '新增商品',
  remove: '移除此行', name: '商品名称', specification: '规格', quantity: '数量', unit: '计量单位',
  unitPriceCents: '单价', originalSubtotalCents: '原价小计', paidAmountCents: '分摊后实付', category: '分类', none: '不指定',
  stale: '这笔账单已变更或删除。请关闭详情后重新打开再编辑。',
  amount: '商品金额须为非负数，最多两位小数。', quantityError: '商品数量必须是大于零的数字。',
  allocation: '已填实付金额不能超过账单金额；全部填写时必须等于账单金额。',
  categoryError: '请选择有效的支出分类，或清空分类。', invalid: '商品明细无法保存，请检查数据。',
}
const en: typeof zh = {
  heading: 'Items', hint: 'Leave unknown fields blank. If all paid amounts are entered, they must add up to the bill total.', add: 'Add item',
  remove: 'Remove row', name: 'Product name', specification: 'Specification', quantity: 'Quantity', unit: 'Unit',
  unitPriceCents: 'Unit price', originalSubtotalCents: 'Original subtotal', paidAmountCents: 'Allocated amount paid', category: 'Category', none: 'Unassigned',
  stale: 'This bill changed or was deleted. Reopen it before editing again.',
  amount: 'Item amounts must be nonnegative and have at most two decimal places.', quantityError: 'Quantity must be greater than zero.',
  allocation: 'Paid amounts cannot exceed the bill total; if all are entered, they must match it.',
  categoryError: 'Select a valid expense category, or leave it unassigned.', invalid: 'Items could not be saved. Check the entered values.',
}

function labels() {
  return isChineseUI() ? zh : en
}

export function productEditError(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined
  const copy = labels()
  switch (error.message) {
    case 'stale-entry': return copy.stale
    case 'invalid-item-money': case 'invalid-amount': return copy.amount
    case 'invalid-quantity': return copy.quantityError
    case 'allocation-mismatch': return copy.allocation
    case 'missing-category': case 'category-cycle': case 'category-kind-mismatch': case 'invalid-item-category': return copy.categoryError
    case 'invalid-item-id': case 'invalid-total': case 'unsupported-item-flow': return copy.invalid
    default: return undefined
  }
}

/** Keep row values in the form until the bill's Save action; no write on add/remove. */
export function renderProductEditor(root: HTMLElement, initial: readonly ProductDetail[], categories: readonly Category[]): () => ProductDraft[] {
  const copy = labels()
  const section = root.createEl('details', { cls: 'bz-detail-meta' })
  section.open = initial.length > 0
  section.createEl('summary', { cls: 'bz-detail-meta-summary', text: copy.heading })
  section.createEl('p', { text: copy.hint })
  const rows = section.createDiv()
  const entries = new Map<string, () => ProductDraft>()
  const choices: [string, string][] = []
  for (const category of categories) {
    if (category.kind !== 'expense' || category.hidden) continue
    try {
      const path = categoryPath(categories, category.id)
      if (path.every((part) => !part.hidden)) {
        choices.push([category.id, path.map((part) => part.name).join(' / ')])
      }
    } catch {
      // Malformed category trees are not offered as new selections.
    }
  }
  choices.sort((a, b) => a[1].localeCompare(b[1]))
  function renderRow(initialRow: ProductDetail): void {
    const row = rows.createEl('fieldset', { cls: 'bz-form bz-detail-form' })
    const wrap = (label: string): HTMLElement => {
      const field = row.createEl('label', { cls: 'bz-field' })
      field.createSpan({ cls: 'bz-field-label', text: label })
      return field
    }
    const input = (label: string, value: string, decimal = false): HTMLInputElement => {
      const el = wrap(label).createEl('input', { cls: 'bz-input', type: 'text', value })
      if (decimal) el.inputMode = 'decimal'
      return el
    }
    const name = input(copy.name, initialRow.name ?? '')
    const spec = input(copy.specification, initialRow.specification ?? '')
    const quantity = input(copy.quantity, initialRow.quantity?.toString() ?? '', true)
    const unit = input(copy.unit, initialRow.unit ?? '')
    const money = ITEM_MONEY_FIELDS.map((key) => {
      const cents = initialRow[key]
      return input(copy[key], cents === undefined ? '' : centsToYuan(cents), true)
    })
    const select = wrap(copy.category).createEl('select', { cls: 'bz-input' })
    select.createEl('option', { text: copy.none, value: '' })
    for (const [value, label] of choices) select.createEl('option', { text: label, value })
    if (initialRow.categoryId && !choices.some(([id]) => id === initialRow.categoryId)) {
      const old = categories.find((category) => category.id === initialRow.categoryId)
      select.createEl('option', { text: old?.name ?? initialRow.categoryId, value: initialRow.categoryId })
    }
    select.value = initialRow.categoryId ?? ''
    const remove = row.createEl('button', { text: copy.remove, type: 'button' })
    remove.addEventListener('click', () => { entries.delete(initialRow.id); row.remove() })
    entries.set(initialRow.id, () => ({
      id: initialRow.id, name: name.value, specification: spec.value, quantity: quantity.value, unit: unit.value,
      unitPriceCents: money[0]?.value ?? '', originalSubtotalCents: money[1]?.value ?? '',
      paidAmountCents: money[2]?.value ?? '', categoryId: select.value,
    }))
  }

  for (const item of initial) renderRow(item)
  const add = section.createEl('button', { text: copy.add, type: 'button' })
  add.addEventListener('click', () => renderRow({ id: crypto.randomUUID() }))
  return () => [...entries.values()].map((read) => read())
}
