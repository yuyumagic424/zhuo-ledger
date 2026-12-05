import { describe, expect, it } from 'vitest'

import { resolveAccount } from '../src/core/account/resolve'

describe('resolveAccount', () => {
  it('花呗、白条、信用卡都归到信用账户', () => {
    expect(resolveAccount('花呗', 'alipay').kind).toBe('credit')
    expect(resolveAccount('京东白条', 'jd').kind).toBe('credit')
    expect(resolveAccount('招商银行信用卡(1234)', 'wechat').kind).toBe('credit')
  })

  it('零钱、余额宝、零钱通各归各的', () => {
    expect(resolveAccount('零钱', 'wechat').id).toBe('acct_wechat_wallet')
    expect(resolveAccount('余额宝', 'alipay').id).toBe('acct_alipay_yuebao')
    expect(resolveAccount('零钱通', 'wechat').kind).toBe('invest')
  })

  it('储蓄卡保留尾号，方便区分多张卡', () => {
    const account = resolveAccount('招商银行(1234)', 'wechat')
    expect(account.kind).toBe('debit')
    expect(account.name).toBe('招商银行(1234)')
    expect(account.tail4).toBe('1234')
  })

  it('现金单独一类', () => {
    expect(resolveAccount('现金', 'manual').kind).toBe('cash')
  })

  it('认不出的支付方式落到 external，不瞎猜', () => {
    expect(resolveAccount('', 'generic').id).toBe('acct_external')
    expect(resolveAccount('某某钱包', 'generic').id).toBe('acct_external')
  })

  it('没有支付方式时按来源给默认钱包', () => {
    expect(resolveAccount(undefined, 'wechat').id).toBe('acct_wechat_wallet')
    expect(resolveAccount(undefined, 'alipay').id).toBe('acct_alipay_wallet')
  })
})
