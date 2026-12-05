/**
 * 单条账目的编辑规则（纯函数，无 IO）。
 *
 * 「账单详情里改一笔」最容易出错的地方是指纹：改了金额/日期/商户之后
 * 如果指纹不重算，下次导入同一份账单会把它判成新账，重复入账；反过来，
 * 指纹算错会让本来重复的账进不了候选。所以编辑和重算必须绑在一起。
 *
 * `dedupKey` 不动：用户改的是字段，不是平台单号。
 */

import { parseDateTime } from '../normalize/datetime'
import { buildFingerprint } from '../normalize/fingerprint'
import { normalizeMerchant } from '../normalize/merchant'
import { parseAmountToCents } from '../normalize/money'
import { t } from '../../i18n/strings'

import type { Entry, Txn } from '../model/types'

export interface EntryEditDraft {
  /** 元字符串，允许 `18.5` / `1,234.56` */
  amount: string
  /** `YYYY-MM-DD` */
  date: string
  /** `HH:mm`，空串按 00:00 */
  time: string
  merchant: string
  /** 一级分类；空串表示不分类 */
  categoryId: string
  /** 二级分类；非空时 categoryId 必填 */
  subCategoryId: string
  note: string
  tags: string[]
  reimbursement: 'none' | 'pending' | 'done'
}

export interface EntryEditResult {
  ok: boolean
  errors: string[]
  /** 只包含要改的字段；`undefined` 表示清空该可选字段 */
  patch?: Partial<Entry>
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^\d{1,2}:\d{2}$/

/** 标签文本 → 去重后的数组；中英文逗号、空格、换行、顿号都算分隔 */
export function parseTagText(text: string): string[] {
  const parts = (text ?? '')
    .split(/[,，、\s]+/)
    .map((part) => part.trim())
    .filter((part) => part !== '')
  return [...new Set(parts)]
}

export function buildEntryPatch(entry: Entry, draft: EntryEditDraft): EntryEditResult {
  const errors: string[] = []

  const amountCents = parseAmountToCents(draft.amount)
  if (amountCents === null) {
    errors.push(t('err.amountFormat'))
  } else if (amountCents <= 0) {
    errors.push(t('err.amountPositive'))
  }

  const date = (draft.date ?? '').trim()
  if (!DATE_RE.test(date)) {
    errors.push(t('err.dateFormat'))
  }

  const time = (draft.time ?? '').trim()
  if (time !== '' && !TIME_RE.test(time)) {
    errors.push(t('err.timeFormat'))
  }

  const categoryId = (draft.categoryId ?? '').trim()
  const subCategoryId = (draft.subCategoryId ?? '').trim()
  if (subCategoryId !== '' && categoryId === '') {
    errors.push(t('err.subNoParent'))
  }

  if (errors.length > 0) return { ok: false, errors }

  const normalizedTime = time === '' ? '00:00' : time
  const occurredAt = parseDateTime(`${date}T${normalizedTime}`)
  if (occurredAt === null) {
    return { ok: false, errors: [t('err.datetimeInvalid')] }
  }

  const merchant = (draft.merchant ?? '').trim()
  const merchantKey = normalizeMerchant(merchant)
  const tags = dedupeTags(draft.tags)

  const patch: Partial<Entry> = {
    amountCents: amountCents as number,
    date,
    occurredAt,
    merchant,
    merchantKey,
    tags,
    // 分类：二级带父级；一级直接落；空则两个都清掉
    categoryId: categoryId === '' ? undefined : categoryId,
    subCategoryId: subCategoryId === '' ? undefined : subCategoryId,
    note: draft.note.trim() === '' ? undefined : draft.note.trim(),
    reimbursement: draft.reimbursement === 'none' ? undefined : draft.reimbursement,
    fingerprint: buildFingerprint({
      source: entry.sourceRef.source,
      // 必须用固定的 'external'：导入时 to-txn 就是这么算的，Txn.accountId
      // 不参与指纹。跟着 fromAccountId 走的话，用户只改个备注，指纹也会从
      // 6ec4eeab 变成 77871a4a，重导同一份无单号账单永远被判「疑似重复」。
      accountId: 'external',
      occurredAt,
      amountCents: amountCents as number,
      direction: entry.direction,
      merchantKey,
    }),
  }

  return { ok: true, errors: [], patch }
}

function dedupeTags(tags: string[] | undefined): string[] {
  if (!Array.isArray(tags)) return []
  const cleaned = tags.map((tag) => tag.trim()).filter((tag) => tag !== '')
  return [...new Set(cleaned)]
}

/** 审核阶段（尚未入库）能改的字段：金额、日期、时间、商户 */
export interface TxnEditDraft {
  amount: string
  date: string
  time: string
  merchant: string
}

export interface TxnEditResult {
  ok: boolean
  errors: string[]
  patch?: Partial<Txn>
}

/**
 * 审核阶段改一笔。
 *
 * OCR 认错金额是常态，但审核页原来只能改分类——用户只能先入库、再回账单页改，
 * 中间多一次「写错再修」。这里把金额/日期/商户打开，指纹同步重算，
 * 单号（dedupKey）不动：用户改的是字段，不是平台单号。
 */
export function buildTxnPatch(txn: Txn, draft: TxnEditDraft): TxnEditResult {
  const amountCents = parseAmountToCents(draft.amount)
  const errors: string[] = []
  if (amountCents === null) errors.push(t('err.amountFormat'))
  else if (amountCents <= 0) errors.push(t('err.amountPositive'))

  const date = (draft.date ?? '').trim()
  if (!DATE_RE.test(date)) errors.push(t('err.dateFormat'))

  const time = (draft.time ?? '').trim()
  if (time !== '' && !TIME_RE.test(time)) errors.push(t('err.timeFormat'))
  if (errors.length > 0) return { ok: false, errors }

  const occurredAt = parseDateTime(`${date}T${time === '' ? '00:00' : time}`)
  if (occurredAt === null) return { ok: false, errors: [t('err.datetimeInvalid')] }

  const merchant = (draft.merchant ?? '').trim()
  const merchantKey = normalizeMerchant(merchant)

  return {
    ok: true,
    errors: [],
    patch: {
      amountCents: amountCents as number,
      date,
      occurredAt,
      merchant,
      merchantKey,
      fingerprint: buildFingerprint({
        source: txn.sourceRef.source,
        accountId: 'external',
        occurredAt,
        amountCents: amountCents as number,
        direction: txn.direction,
        merchantKey,
      }),
    },
  }
}
