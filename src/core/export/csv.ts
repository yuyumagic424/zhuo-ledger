/**
 * CSV 导出。
 *
 * 纯函数，无 IO。输出以 UTF-8 BOM 开头，Excel 打开中文不乱码。
 * 字段里的逗号、双引号、换行按 RFC 4180 转义。
 */

import { t } from '../../i18n/strings'
import type { Entry } from '../model/types'
import {
  accountLabel,
  categoryLabel,
  csvCell,
  entryAmount,
  entryDate,
  flowLabel,
  sourceLabel,
} from './format'

export interface CsvExportOptions {
  /** categoryId → 显示名 */
  categoryNameMap?: Record<string, string>
  /** accountId → 显示名 */
  accountNameMap?: Record<string, string>
}

/** 表头跟随界面语言：英文用户拿去求和，列名得看得懂 */
function headerRow(): string[] {
  return [
    t('exp.col.date'),
    t('exp.col.amount'),
    t('exp.col.flow'),
    t('exp.col.category'),
    t('exp.col.merchant'),
    t('exp.col.account'),
    t('exp.col.source'),
    t('exp.col.note'),
  ]
}

export function toCsv(entries: Entry[], opts: CsvExportOptions = {}): string {
  const { categoryNameMap, accountNameMap } = opts

  const lines: string[] = [headerRow().join(',')]

  for (const entry of entries) {
    lines.push(
      [
        entryDate(entry),
        entryAmount(entry),
        flowLabel(entry.flowType),
        categoryLabel(entry.categoryId, categoryNameMap),
        entry.merchant,
        accountLabel(entry.fromAccountId, accountNameMap),
        sourceLabel(entry.sourceRef.source),
        entry.note ?? '',
      ]
        .map(csvCell)
        .join(','),
    )
  }

  // BOM 必须在最前面；末尾补换行，保证任何工具都能逐行读取
  return `\uFEFF${lines.join('\n')}\n`
}
