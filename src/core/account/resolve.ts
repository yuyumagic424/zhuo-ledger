/**
 * 支付方式 → 账户（纯函数）。
 *
 * 「所有钱都在一个口袋」是 M0 的占位实现。真实账单里支付方式这一列已经
 * 写得很清楚：零钱、余额宝、花呗、招商银行(1234)。把它归档成账户，
 * 至少能回答「这个月花呗花了多少」「哪张卡花得最多」，也为以后的余额对账
 * 留好位置——但**不做复式记账**，一进一出仍然是单边流水。
 *
 * 认不出的支付方式一律落 `acct_external`：宁可显示「未识别」，
 * 也不要把「某某钱包」瞎猜成储蓄卡。
 */

import { sha1Hex } from '../util/sha1'

import type { Account, AccountKind, SourceId } from '../model/types'

export interface ResolvedAccount extends Account {
  /** 命中的规则来源，排查用 */
  origin: 'rule' | 'source' | 'fallback'
}

/**
 * 有固定名字的内置账户。展示名按界面语言现取（`i18n/labels.ts`），
 * 账本里只存 id——名字不是数据。
 */
export const BUILTIN_ACCOUNT_IDS = [
  'acct_external',
  'acct_wechat_wallet',
  'acct_alipay_wallet',
  'acct_credit_huabei',
  'acct_credit_baitiao',
  'acct_alipay_yuebao',
  'acct_wechat_lingqiantong',
  'acct_cash',
] as const

const EXTERNAL: ResolvedAccount = {
  id: 'acct_external',
  name: '未识别',
  kind: 'external',
  currency: 'CNY',
  archived: false,
  origin: 'fallback',
}

const SOURCE_DEFAULT: Partial<Record<SourceId, { id: string; name: string }>> = {
  wechat: { id: 'acct_wechat_wallet', name: '微信零钱' },
  alipay: { id: 'acct_alipay_wallet', name: '支付宝余额' },
}

function wallet(id: string, name: string, kind: AccountKind, origin: 'rule' | 'source'): ResolvedAccount {
  return { id, name, kind, currency: 'CNY', archived: false, origin }
}

/** 从 `招商银行(1234)` / `招商银行 1234` 里取尾号 */
function tail4Of(text: string): string | undefined {
  const match = /[(（\s](\d{4})[)）\s]?$/.exec(text.trim())
  return match?.[1]
}

export function resolveAccount(payMethod: string | undefined, source: SourceId): ResolvedAccount {
  const raw = (payMethod ?? '').trim()
  // 全角括号统一成半角：`招商银行（1234）` 和 `招商银行(1234)` 是同一张卡，
  // 不统一的话 sha1 算出两个 id，账户列表里会冒出两张一模一样的卡。
  const text = raw.replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')')

  if (text === '') {
    const fallback = SOURCE_DEFAULT[source]
    if (fallback !== undefined) return wallet(fallback.id, fallback.name, 'wallet', 'source')
    return { ...EXTERNAL }
  }

  if (/花呗|白条|信用卡/.test(text)) {
    if (text.includes('花呗')) return wallet('acct_credit_huabei', '花呗', 'credit', 'rule')
    if (text.includes('白条')) return wallet('acct_credit_baitiao', '京东白条', 'credit', 'rule')
    // 信用卡按「银行 + 尾号」区分：少了尾号会把所有卡并成一个，
    // 多了尾号在括号里又会让同一张卡因写法不同而分裂。
    const tail4 = tail4Of(text)
    const bank = text.replace(/\(.*$/, '')
    const id =
      tail4 === undefined
        ? `acct_credit_${slug(bank)}`
        : `acct_credit_${slug(bank)}_${tail4}`
    return wallet(id, raw, 'credit', 'rule')
  }

  if (text.includes('余额宝')) return wallet('acct_alipay_yuebao', '余额宝', 'invest', 'rule')
  if (text.includes('零钱通')) return wallet('acct_wechat_lingqiantong', '零钱通', 'invest', 'rule')
  if (text.includes('零钱')) return wallet('acct_wechat_wallet', '微信零钱', 'wallet', 'rule')
  if (text.includes('余额')) return wallet('acct_alipay_wallet', '支付宝余额', 'wallet', 'rule')
  if (text.includes('现金')) return wallet('acct_cash', '现金', 'cash', 'rule')

  const tail4 = tail4Of(raw)
  if (tail4 !== undefined) {
    return {
      id: `acct_bank_${sha1Hex(text.slice(0, 12)).slice(0, 8)}_${tail4}`,
      name: raw,
      kind: 'debit',
      institution: raw.replace(/[(（].*$/, ''),
      tail4,
      currency: 'CNY',
      archived: false,
      origin: 'rule',
    }
  }

  // 有支付方式但认不出：保留原名，进「未识别」账户，不猜类型
  return { ...EXTERNAL }
}

function slug(text: string): string {
  return sha1Hex(text).slice(0, 8)
}
