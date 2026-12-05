/**
 * 手动记一笔：表单输入 → 原始行。
 *
 * 走的是和账单导入**完全相同**的下游（`importRecords` → 归一化 → 查重 → 分类），
 * 所以手动录入的条目也能被指纹拦重复、也能命中用户规则、也能出现在账单页。
 *
 * 为什么不直接造 Entry：
 * - 直接造会绕过 dedupKey / fingerprint 生成，重复记同一笔拦不住
 * - 也会绕过 classify，手动录入的账永远进不了分类统计
 */

import { centsToYuan, parseAmountToCents } from '../normalize/money'
import { parseDateTime } from '../normalize/datetime'
import { t } from '../../i18n/strings'

import type { RawRecord } from '../model/types'

/** 手动录入的流向选项 */
export type ManualFlow = 'expense' | 'income' | 'refund' | 'transfer'

export interface ManualEntryInput {
  /** `YYYY-MM-DD` */
  date: string
  /** `HH:mm`，可空；空则按当天 00:00 记 */
  time?: string
  merchant: string
  /** 用户输入的「元」文本，如 `12.5`、`¥12.50` */
  amount: string
  flow: ManualFlow
  description?: string
  note?: string
  /** 可选的平台单号；填了就能靠强 ID 去重 */
  externalId?: string
  /** 用户主动选的分类；不填则由规则/词典自动判断 */
  categoryId?: string
  subCategoryId?: string
}

export interface ManualValidation {
  ok: boolean
  errors: string[]
  /** 校验通过时才有 */
  amountCents?: number
  occurredAt?: string
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
/** 分钟允许一位（`9:5` 也是人们真实会写的），输出时统一补零 */
const TIME_PATTERN = /^\d{1,2}:\d{1,2}(?::\d{1,2})?$/
/** 单笔金额上限：1 亿元。超过基本是打错小数点 */
const MAX_AMOUNT_CENTS = 100_000_000 * 100

/** flow → 账单里的「收/支」写法 */
export function flowWordOf(flow: ManualFlow): string {
  if (flow === 'income' || flow === 'refund') return '收入'
  if (flow === 'expense') return '支出'
  return '不计收支'
}

function pad2(value: string): string {
  return value.padStart(2, '0')
}

/**
 * 校验表单。
 *
 * 一次返回全部错误，不要「改一个报一个」——用户填错日期和金额时，
 * 应该一次看到两处都错了。
 */
export function validateManualEntry(input: ManualEntryInput): ManualValidation {
  const errors: string[] = []

  const date = input.date.trim()
  if (date === '') {
    errors.push(t('err.manual.noDate'))
  } else if (!DATE_PATTERN.test(date) || parseDateTime(date) === null) {
    errors.push(t('err.manual.dateFormat'))
  }

  const time = (input.time ?? '').trim()
  if (time !== '' && !TIME_PATTERN.test(time)) {
    errors.push(t('err.manual.timeFormat'))
  }

  const merchant = input.merchant.trim()
  if (merchant === '') errors.push(t('err.manual.noMerchant'))

  const amountCents = parseAmountToCents(input.amount)
  if (amountCents === null) {
    errors.push(t('err.manual.amountFormat'))
  } else if (amountCents <= 0) {
    // 符号由「收入/支出」决定，金额本身只能是正数
    errors.push(t('err.manual.amountPositive'))
  } else if (amountCents > MAX_AMOUNT_CENTS) {
    errors.push(t('err.manual.amountTooBig'))
  }

  if (errors.length > 0) return { ok: false, errors }

  const occurredAt = parseDateTime(time === '' ? date : `${date} ${time}`)
  if (occurredAt === null) return { ok: false, errors: [t('err.manual.datetimeInvalid')] }

  const occurred = normalizeClock(occurredAt, date, time)
  return {
    ok: true,
    errors: [],
    // amountCents 已在上面的分支里排除 null
    ...(amountCents === null ? {} : { amountCents }),
    occurredAt: occurred,
  }
}

/**
 * 把 `12:5` 这类写法补齐成 `12:05`。
 *
 * `parseDateTime` 本身接受 `12:5`，但输出 ISO 里分钟会原样保留一位，
 * 后续按 `slice(0,16)` 做指纹没问题，列表展示就会错位。统一在入口补齐。
 */
function normalizeClock(iso: string, date: string, time: string): string {
  if (time === '') return iso
  const [rawHour = '0', rawMinute = '0', rawSecond] = time.split(':')
  const hour = pad2(rawHour)
  const minute = pad2(rawMinute)
  const second = rawSecond === undefined ? '00' : pad2(rawSecond)
  return `${date}T${hour}:${minute}:${second}${iso.slice(19)}`
}

/**
 * 表单 → `RawRecord`。字段名用通用来源的统一字段名，
 * 由 `to-txn.ts` 的 `CANONICAL_FIELDS` 映射。
 *
 * 校验不过返回 null；调用方应先调 `validateManualEntry` 拿错误文案。
 */
export function buildManualRecord(
  input: ManualEntryInput,
  rowNo = 1,
): RawRecord | null {
  const checked = validateManualEntry(input)
  if (!checked.ok || checked.amountCents === undefined || checked.occurredAt === undefined) {
    return null
  }

  const fields: Record<string, string> = {
    交易时间: checked.occurredAt,
    交易对方: input.merchant.trim(),
    '金额(元)': centsToYuan(checked.amountCents),
    '收/支': flowWordOf(input.flow),
  }

  if (input.flow === 'refund') {
    // resolveFlowType 靠状态文本把「收入 + 退款」判成 refund；没有这行会退成 income
    fields['交易状态'] = '已退款'
  }

  const description = (input.description ?? '').trim()
  if (description !== '') fields['商品'] = description

  const note = (input.note ?? '').trim()
  if (note !== '') fields['备注'] = note

  const externalId = (input.externalId ?? '').trim()
  if (externalId !== '') fields['交易号'] = externalId

  return {
    batchId: '',
    rowNo,
    fields,
    rawText: `manual\t${fields['交易时间']}\t${fields['交易对方']}\t${fields['金额(元)']}\t${fields['收/支']}`,
  }
}
