import { afterEach, describe, expect, it } from 'vitest'

import { BUILTIN_CATEGORIES } from '../src/core/classify/builtin-categories'
import { toCsv } from '../src/core/export/csv'
import { buildEntryPatch } from '../src/core/entry/edit'
import type { EntryEditDraft } from '../src/core/entry/edit'
import { validateManualEntry } from '../src/core/manual/record'
import { accountDisplayName, categoryDisplayName } from '../src/i18n/labels'
import { setLocale } from '../src/i18n/strings'

/**
 * 界面语言要管到核心层：校验错误、导出表头、内置名字都不是 UI 自己拼的，
 * 核心层没接 i18n 的话，英文界面里会冒出一半中文。
 */
afterEach(() => {
  setLocale('zh')
})

function draftOf(overrides: Partial<EntryEditDraft> = {}): EntryEditDraft {
  return {
    amount: '12.50',
    date: '2026-03-02',
    time: '12:31',
    merchant: '星巴克',
    categoryId: 'cat_food',
    subCategoryId: '',
    note: '',
    tags: [],
    reimbursement: 'none',
    ...overrides,
  }
}

describe('核心层的语言', () => {
  it('手动录入的校验错误跟着界面语言', () => {
    setLocale('en')
    const result = validateManualEntry({
      date: '',
      time: '',
      merchant: '',
      amount: 'abc',
      flow: 'expense',
      description: '',
      note: '',
      externalId: '',
    })
    expect(result.ok).toBe(false)
    expect(result.errors).toContain('Please enter a date')
    expect(result.errors).toContain('Please enter the merchant or counterparty')
    expect(result.errors).toContain('Enter a plain number, for example 12.50')
  })

  it('改一笔的校验错误跟着界面语言', () => {
    setLocale('en')
    const entry = { id: 'e1', amountCents: 1250 } as never
    const result = buildEntryPatch(entry, draftOf({ amount: '0' }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors).toContain('Amount must be greater than 0')
  })

  it('CSV 表头跟着界面语言', () => {
    setLocale('en')
    const csv = toCsv([])
    expect(csv).toContain('Date,Amount,Type,Category,Merchant,Account,Source,Note')
    setLocale('zh')
    expect(toCsv([])).toContain('日期,金额,收支,分类,商户,账户,来源,备注')
  })

  it('内置分类与账户名跟着界面语言', () => {
    const food = BUILTIN_CATEGORIES.find((category) => category.id === 'cat_food')
    expect(food).toBeDefined()
    if (food === undefined) return

    setLocale('en')
    expect(categoryDisplayName(food)).toBe('Food & drink')
    expect(accountDisplayName({ id: 'acct_wechat_wallet', name: '微信零钱' })).toBe(
      'WeChat Wallet',
    )

    setLocale('zh')
    expect(categoryDisplayName(food)).toBe('餐饮')
    expect(accountDisplayName({ id: 'acct_wechat_wallet', name: '微信零钱' })).toBe('微信零钱')
  })

  it('不是内置账户就不动用户自己的名字', () => {
    setLocale('en')
    expect(accountDisplayName({ id: 'acct_bank_9f2c_1234', name: '招商银行(1234)' })).toBe(
      '招商银行(1234)',
    )
  })
})
