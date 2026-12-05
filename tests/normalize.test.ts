import { createHash } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import {
  buildDedupKey,
  buildFingerprint,
  normalizeMerchant,
  parseAmountToCents,
  parseDateTime,
  resolveFlowType,
} from '../src/core/normalize/index'

// ============================================================
// 金额：字符串 → 分（整数）
// ============================================================

describe('parseAmountToCents', () => {
  describe('正常写法', () => {
    it('带 ¥ 与两位小数', () => {
      expect(parseAmountToCents('¥128.00')).toBe(12800)
    })

    it('纯整数', () => {
      expect(parseAmountToCents('128')).toBe(12800)
    })

    it('千分位', () => {
      expect(parseAmountToCents('1,280.50')).toBe(128050)
    })

    it('尾随空格 + 一位小数', () => {
      expect(parseAmountToCents('128.5 ')).toBe(12850)
    })

    it('全角 ￥ + 前后空格', () => {
      expect(parseAmountToCents('  ￥ 1,280.50 ')).toBe(128050)
    })

    it('零元', () => {
      expect(parseAmountToCents('0.00')).toBe(0)
    })

    it('前导零', () => {
      expect(parseAmountToCents('¥032.10')).toBe(3210)
    })
  })

  describe('负数', () => {
    it('括号包裹', () => {
      expect(parseAmountToCents('(128.00)')).toBe(-12800)
    })

    it('括号内带 ¥', () => {
      expect(parseAmountToCents('(¥128.00)')).toBe(-12800)
    })

    it('前置负号', () => {
      expect(parseAmountToCents('-128.00')).toBe(-12800)
    })

    it('括号零不产生 -0', () => {
      expect(Object.is(parseAmountToCents('(0.00)'), 0)).toBe(true)
    })
  })

  describe('浮点边界（必须字符串解析，不得先乘浮点）', () => {
    it('0.1 + 0.2 的字符串形式', () => {
      expect(parseAmountToCents(String(0.1 + 0.2))).toBe(30)
    })

    it('1.005 半进位（parseFloat * 100 会丢成 100）', () => {
      expect(parseAmountToCents('1.005')).toBe(101)
    })

    it('19.99 不因浮点丢分', () => {
      expect(parseAmountToCents('19.99')).toBe(1999)
    })

    it('0.004 舍去', () => {
      expect(parseAmountToCents('0.004')).toBe(0)
    })

    it('0.995 进位到 1 元', () => {
      expect(parseAmountToCents('0.995')).toBe(100)
    })
  })

  describe('非法输入返回 null', () => {
    const invalid: Array<[string, string]> = [
      ['', '空串'],
      ['   ', '纯空白'],
      ['abc', '非数字'],
      ['¥', '只有货币符号'],
      ['12.3.4', '多个小数点'],
      ['1,2,3', '错误千分位'],
      ['1,2800', '千分位组不是三位'],
      ['.5', '缺整数部分'],
      ['128.', '缺点后数字'],
      ['--128', '重复负号'],
    ]

    it.each(invalid)('%s（%s）→ null', (input) => {
      expect(parseAmountToCents(input)).toBeNull()
    })
  })
})

// ============================================================
// 时间：多种格式 → 本地时区 ISO（带偏移，保留秒）
// ============================================================

describe('parseDateTime', () => {
  const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/

  function mustParse(input: string): string {
    const out = parseDateTime(input)
    expect(out, `应能解析 ${JSON.stringify(input)}`).not.toBeNull()
    return out as string
  }

  it('2026-03-02 12:31:05 → 本地时间、秒保留', () => {
    const out = mustParse('2026-03-02 12:31:05')
    expect(out).toMatch(ISO_WITH_OFFSET)

    const dt = new Date(out)
    expect([dt.getFullYear(), dt.getMonth(), dt.getDate()]).toEqual([2026, 2, 2])
    expect([dt.getHours(), dt.getMinutes(), dt.getSeconds()]).toEqual([12, 31, 5])
  })

  it('2026/03/02 12:31 → 秒补 00', () => {
    const out = mustParse('2026/03/02 12:31')
    expect(out).toMatch(ISO_WITH_OFFSET)

    const dt = new Date(out)
    expect([dt.getFullYear(), dt.getMonth(), dt.getDate()]).toEqual([2026, 2, 2])
    expect([dt.getHours(), dt.getMinutes(), dt.getSeconds()]).toEqual([12, 31, 0])
  })

  it('2026-03-02 12:31 → 秒补 00', () => {
    const dt = new Date(mustParse('2026-03-02 12:31'))
    expect([dt.getHours(), dt.getMinutes(), dt.getSeconds()]).toEqual([12, 31, 0])
  })

  it('2026-03-02T12:31:05+08:00 → 同一瞬间', () => {
    const out = mustParse('2026-03-02T12:31:05+08:00')
    expect(out).toMatch(ISO_WITH_OFFSET)
    expect(new Date(out).getTime()).toBe(Date.parse('2026-03-02T12:31:05+08:00'))
  })

  it('Z 时区 → 同一瞬间', () => {
    const out = mustParse('2026-03-02T12:31:05Z')
    expect(new Date(out).getTime()).toBe(Date.parse('2026-03-02T12:31:05Z'))
  })

  it('ISO 无秒 + 偏移 → 秒补 00', () => {
    const out = mustParse('2026-03-02T12:31+08:00')
    expect(new Date(out).getTime()).toBe(Date.parse('2026-03-02T12:31:00+08:00'))
  })

  it('单位数月/日/时', () => {
    const dt = new Date(mustParse('2026-3-2 9:05'))
    expect([dt.getFullYear(), dt.getMonth(), dt.getDate()]).toEqual([2026, 2, 2])
    expect([dt.getHours(), dt.getMinutes(), dt.getSeconds()]).toEqual([9, 5, 0])
  })

  it('纯日期按当天 00:00:00', () => {
    const dt = new Date(mustParse('2026-03-02'))
    expect([dt.getFullYear(), dt.getMonth(), dt.getDate()]).toEqual([2026, 2, 2])
    expect([dt.getHours(), dt.getMinutes(), dt.getSeconds()]).toEqual([0, 0, 0])
  })

  it('偏移与运行环境本地时区一致', () => {
    const out = mustParse('2026-03-02 12:31:05')
    const offsetMin = -new Date(2026, 2, 2, 12, 31, 5).getTimezoneOffset()
    const sign = offsetMin >= 0 ? '+' : '-'
    const hh = String(Math.floor(Math.abs(offsetMin) / 60)).padStart(2, '0')
    const mm = String(Math.abs(offsetMin) % 60).padStart(2, '0')
    expect(out.endsWith(`${sign}${hh}:${mm}`)).toBe(true)
  })

  it('1900 年是允许的最早年份', () => {
    expect(parseDateTime('1900-01-01 00:00:00')).not.toBeNull()
  })

  describe('非法输入返回 null', () => {
    const invalid: Array<[string, string]> = [
      ['', '空串'],
      ['   ', '纯空白'],
      ['abc', '非日期'],
      ['2026-13-01 00:00', '月份越界'],
      ['2026-02-30 12:00', '2 月 30 日不存在'],
      ['2026-03-02 24:00', '小时越界'],
      ['2026-03-02 12:60', '分钟越界'],
      ['2026-03-02 12:31:60', '秒越界'],
      ['20260302', '无分隔符'],
      ['2026/13/02 12:31', '斜杠月份越界'],
      ['1899-12-31 23:59:59', '早于 1900 年'],
      ['1899-12-31T23:59:59+08:00', '带偏移且早于 1900 年'],
      ['0001-01-01', '公元 1 年'],
    ]

    it.each(invalid)('%s（%s）→ null', (input) => {
      expect(parseDateTime(input)).toBeNull()
    })
  })
})

// ============================================================
// 商户归一
// ============================================================

describe('normalizeMerchant', () => {
  it('去首尾空白并把连续空白合一', () => {
    expect(normalizeMerchant('  美团   外卖  ')).toBe('美团 外卖')
  })

  it('全角转半角并小写', () => {
    expect(normalizeMerchant('　ＫＦＣ　')).toBe('kfc')
  })

  it('全角数字与括号', () => {
    expect(normalizeMerchant('招商银行（１２３４）')).toBe('招商银行(1234)')
  })

  it('删除订单号片段', () => {
    expect(normalizeMerchant('星巴克 订单号:20260302123456789')).toBe('星巴克')
  })

  it('删除全角冒号的订单号片段', () => {
    expect(normalizeMerchant('订单号：88888888 便利店')).toBe('便利店')
  })

  it('删除 8 位日期串', () => {
    expect(normalizeMerchant('超市20260302')).toBe('超市')
  })

  it('删除带分隔符的日期', () => {
    expect(normalizeMerchant('2026-03-02 早餐店')).toBe('早餐店')
  })

  it('删除 ≥6 位纯数字串', () => {
    expect(normalizeMerchant('商户123456789')).toBe('商户')
  })

  it('保留 ≤5 位短数字（卡尾号等）', () => {
    expect(normalizeMerchant('便利店12345')).toBe('便利店12345')
  })

  it('空输入返回空串', () => {
    expect(normalizeMerchant('')).toBe('')
    expect(normalizeMerchant('   ')).toBe('')
    expect(normalizeMerchant('　')).toBe('')
  })

  it('纯噪声归为空串', () => {
    expect(normalizeMerchant('20260302')).toBe('')
    expect(normalizeMerchant('订单号:123456')).toBe('')
  })

  it('大小写统一', () => {
    expect(normalizeMerchant('Starbucks Coffee')).toBe('starbucks coffee')
  })

  it('中文名原样保留', () => {
    expect(normalizeMerchant('中国移动')).toBe('中国移动')
  })

  it('保留 4 位卡号尾号', () => {
    expect(normalizeMerchant('招商银行(1234)')).toBe('招商银行(1234)')
  })
})

// ============================================================
// flowType 判定
// ============================================================

describe('resolveFlowType', () => {
  it('收入 → income，无 dropReason', () => {
    expect(resolveFlowType('收入', '交易成功')).toEqual({ flowType: 'income' })
  })

  it('支出 → expense，无 dropReason', () => {
    expect(resolveFlowType('支出', '支付成功')).toEqual({ flowType: 'expense' })
  })

  it('不计收支 → transfer', () => {
    expect(resolveFlowType('不计收支', '交易成功')).toEqual({ flowType: 'transfer' })
  })

  it('/ → transfer', () => {
    expect(resolveFlowType('/', '已存入零钱')).toEqual({ flowType: 'transfer' })
  })

  it('空 → transfer', () => {
    expect(resolveFlowType('', '')).toEqual({ flowType: 'transfer' })
  })

  it('全角斜杠 / 空白 → transfer', () => {
    expect(resolveFlowType('／', '')).toEqual({ flowType: 'transfer' })
    expect(resolveFlowType('   ', '   ')).toEqual({ flowType: 'transfer' })
  })

  it('未知收/支值兜底 transfer', () => {
    expect(resolveFlowType('其他', '交易成功')).toEqual({ flowType: 'transfer' })
  })

  it('支出 + 交易关闭 → expense + closed', () => {
    expect(resolveFlowType('支出', '交易关闭')).toEqual({
      flowType: 'expense',
      dropReason: 'closed',
    })
  })

  it('支出 + 等待付款 → expense + closed', () => {
    expect(resolveFlowType('支出', '等待付款')).toEqual({
      flowType: 'expense',
      dropReason: 'closed',
    })
  })

  it('收入 + 已关闭 → income + closed', () => {
    expect(resolveFlowType('收入', '已关闭')).toEqual({
      flowType: 'income',
      dropReason: 'closed',
    })
  })

  it('支出 + 已全额退款 → expense + refunded', () => {
    expect(resolveFlowType('支出', '已全额退款')).toEqual({
      flowType: 'expense',
      dropReason: 'refunded',
    })
  })

  it('支出 + 退款成功 → expense + refunded', () => {
    expect(resolveFlowType('支出', '退款成功')).toEqual({
      flowType: 'expense',
      dropReason: 'refunded',
    })
  })

  it('收入 + 退款成功 → refund，且不带 dropReason', () => {
    // 退款入账是冲销支出的一笔（flowType=refund），不是「要丢掉的行」。
    // 若按状态直接 drop，支出留着、退款被删，净支出会虚高。
    expect(resolveFlowType('收入', '退款成功')).toEqual({ flowType: 'refund' })
  })

  it('收入 + 已全额退款 → refund，且不带 dropReason', () => {
    expect(resolveFlowType('收入', '已全额退款')).toEqual({ flowType: 'refund' })
  })

  it('收入 + 已退款 → refund，且不带 dropReason', () => {
    expect(resolveFlowType('收入', '已退款')).toEqual({ flowType: 'refund' })
  })

  it('收入 + 非退款状态仍是 income', () => {
    expect(resolveFlowType('收入', '已存入零钱')).toEqual({ flowType: 'income' })
  })

  it('退款状态但方向是支出 → 仍是 expense + refunded', () => {
    expect(resolveFlowType('支出', '退款成功')).toEqual({
      flowType: 'expense',
      dropReason: 'refunded',
    })
  })

  it('支出 + 支付失败 → expense + invalid', () => {
    expect(resolveFlowType('支出', '支付失败')).toEqual({
      flowType: 'expense',
      dropReason: 'invalid',
    })
  })

  // 真实支付宝账单里「还款失败」有两笔，和「还款成功」金额一模一样。
  // 只认「支付失败」的话，这两笔会带着 523.00 混进流水。
  it('不计收支 + 还款失败 → transfer + invalid', () => {
    expect(resolveFlowType('不计收支', '还款失败')).toEqual({
      flowType: 'transfer',
      dropReason: 'invalid',
    })
  })

  it('转账失败 / 扣款失败 同样算 invalid', () => {
    expect(resolveFlowType('支出', '转账失败').dropReason).toBe('invalid')
    expect(resolveFlowType('支出', '扣款失败').dropReason).toBe('invalid')
  })

  it('退款失败不误判成 refunded', () => {
    expect(resolveFlowType('收入', '退款失败')).toEqual({
      flowType: 'income',
      dropReason: 'invalid',
    })
  })

  it('transfer + 交易关闭 → transfer + closed', () => {
    expect(resolveFlowType('/', '交易关闭')).toEqual({
      flowType: 'transfer',
      dropReason: 'closed',
    })
  })

  it('首尾空白与全角兼容', () => {
    expect(resolveFlowType(' 支出 ', ' 支付失败 ')).toEqual({
      flowType: 'expense',
      dropReason: 'invalid',
    })
  })

  it('正常状态不带 dropReason 键', () => {
    const r = resolveFlowType('支出', '交易成功')
    expect(Object.keys(r)).toEqual(['flowType'])
  })
})

// ============================================================
// 去重 key 与指纹
// ============================================================

describe('buildDedupKey', () => {
  it('拼接 source|externalId', () => {
    expect(buildDedupKey('alipay', '2026030212345')).toBe('alipay|2026030212345')
  })

  it('externalId 为 null → null', () => {
    expect(buildDedupKey('alipay', null)).toBeNull()
  })

  it('externalId 为空串 → null', () => {
    expect(buildDedupKey('wechat', '')).toBeNull()
  })

  it('externalId 为纯空白 → null', () => {
    expect(buildDedupKey('wechat', '   ')).toBeNull()
  })

  it('去掉 externalId 首尾空白', () => {
    expect(buildDedupKey('wechat', ' 4200001234 ')).toBe('wechat|4200001234')
  })

  it('同一单号不同来源 → key 不同', () => {
    expect(buildDedupKey('alipay', '123')).not.toBe(buildDedupKey('wechat', '123'))
  })

  // P1-3 回归：占位单号不是唯一 ID。两笔完全不同的交易共用「-」时，
  // 若把 `alipay|-` 当强 ID，第二笔会被 L1 判重复直接丢掉。
  it('占位单号视为没有单号（忽略大小写与首尾空白）', () => {
    for (const placeholder of ['-', '/', '0', 'N/A', 'n/a', ' null ', 'NULL', '\t0\n']) {
      expect(buildDedupKey('alipay', placeholder), `占位值 ${JSON.stringify(placeholder)}`).toBeNull()
    }
  })

  it('占位单号的全角写法同样视为没有单号', () => {
    expect(buildDedupKey('alipay', '－')).toBeNull()
    expect(buildDedupKey('alipay', '／')).toBeNull()
  })

  it('真实单号里含 0 或 - 但不等同占位值，仍然保留', () => {
    expect(buildDedupKey('alipay', '2026030212345000')).toBe('alipay|2026030212345000')
    expect(buildDedupKey('wechat', '4200001-234')).toBe('wechat|4200001-234')
  })
})

describe('buildFingerprint', () => {
  const base = {
    source: 'alipay' as const,
    accountId: 'acc_alipay_wallet',
    occurredAt: '2026-03-02T12:31:05+08:00',
    amountCents: 12800,
    direction: 'out' as const,
    merchantKey: '美团外卖',
  }

  it('输出 16 位小写十六进制', () => {
    expect(buildFingerprint(base)).toMatch(/^[0-9a-f]{16}$/)
  })

  it('同样输入结果稳定', () => {
    expect(buildFingerprint(base)).toBe(buildFingerprint({ ...base }))
  })

  it('与 design.md 公式一致（手工 sha1 校验）', () => {
    const expected = createHash('sha1')
      .update('alipay|acc_alipay_wallet|2026-03-02T12:31|12800|out|美团外卖', 'utf8')
      .digest('hex')
      .slice(0, 16)
    expect(buildFingerprint(base)).toBe(expected)
  })

  it('金额不同 → 指纹不同', () => {
    expect(buildFingerprint({ ...base, amountCents: 12801 })).not.toBe(buildFingerprint(base))
  })

  it('金额取绝对值：±12800 指纹相同', () => {
    expect(buildFingerprint({ ...base, amountCents: -12800 })).toBe(buildFingerprint(base))
  })

  it('金额取整数部分：12800.9 → 12800', () => {
    expect(buildFingerprint({ ...base, amountCents: 12800.9 })).toBe(buildFingerprint(base))
  })

  it('direction 不同 → 指纹不同', () => {
    expect(buildFingerprint({ ...base, direction: 'in' })).not.toBe(buildFingerprint(base))
  })

  it('accountId 不同 → 指纹不同', () => {
    expect(buildFingerprint({ ...base, accountId: 'acc_other' })).not.toBe(buildFingerprint(base))
  })

  it('source 不同 → 指纹不同', () => {
    expect(buildFingerprint({ ...base, source: 'wechat' })).not.toBe(buildFingerprint(base))
  })

  it('merchantKey 不同 → 指纹不同', () => {
    expect(buildFingerprint({ ...base, merchantKey: '饿了么' })).not.toBe(buildFingerprint(base))
  })

  it('merchantKey 空白差异不影响指纹', () => {
    expect(buildFingerprint({ ...base, merchantKey: '美团 外卖' })).toBe(
      buildFingerprint({ ...base, merchantKey: '美团外卖' }),
    )
  })

  it('occurredAt 截到分钟：同分钟不同秒指纹相同', () => {
    expect(buildFingerprint({ ...base, occurredAt: '2026-03-02T12:31:59+08:00' })).toBe(
      buildFingerprint(base),
    )
  })

  it('occurredAt 不同分钟 → 指纹不同', () => {
    expect(buildFingerprint({ ...base, occurredAt: '2026-03-02T12:32:05+08:00' })).not.toBe(
      buildFingerprint(base),
    )
  })

  it('payMethod 不参与指纹', () => {
    expect(buildFingerprint({ ...base, payMethod: '花呗' })).toBe(buildFingerprint(base))
  })
})
