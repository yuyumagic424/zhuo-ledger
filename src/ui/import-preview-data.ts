/**
 * 导入预览的数据准备：认来源、读表头、跑一遍解析。
 *
 * 刻意不放 `import-preview-modal.ts`：这里不碰 Obsidian、不画 DOM，
 * 只把字节变成「这个文件看起来是什么、前几行长什么样」，方便 Node 下直接测。
 */

import { createDefaultParsers } from '../core/ingest/index'
import { readRowSet } from '../core/ingest/rows'
import { sniffSource } from '../core/ingest/sniff'
import type { SourceId } from '../core/model/types'
import { t } from '../i18n/strings'

export interface PreviewFile {
  name: string
  bytes: Uint8Array
}

export interface PreviewRow {
  fields: Record<string, string>
  rawText: string
}

export interface PreviewInfo {
  fileName: string
  guessed: SourceId | null
  confidence: number
  headers: string[]
  rows: PreviewRow[]
  failed: number
  note: string
}

/** 文件体积：预览卡片的第二行只放得下三小段，保持短 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export async function previewOf(file: PreviewFile): Promise<PreviewInfo> {
  const parsers = createDefaultParsers()
  const input = { fileName: file.name, bytes: file.bytes }
  const sniffed = sniffSource(input, parsers)
  const parser = sniffed.parser
  const headers = guessHeaders(input)

  if (parser === null) {
    return {
      fileName: file.name,
      guessed: null,
      confidence: 0,
      headers,
      rows: [],
      failed: 0,
      note: t('preview.manualNote'),
    }
  }

  try {
    const parsed = await parser.parse(input, 'preview')
    return {
      fileName: file.name,
      guessed: parser.id,
      confidence: sniffed.confidence,
      headers,
      rows: parsed.records.map((record) => ({
        fields: record.fields,
        rawText: record.rawText,
      })),
      failed: parsed.failedRows.length,
      note: parsed.warnings.slice(0, 2).join(t('common.listSep')),
    }
  } catch (error) {
    return {
      fileName: file.name,
      guessed: parser.id,
      confidence: sniffed.confidence,
      headers,
      rows: [],
      failed: 0,
      note: t('preview.parseFail', {
        reason: error instanceof Error ? error.message : String(error),
      }),
    }
  }
}

/** 表头行猜法：前 40 行里非空单元格最多的一行（说明行通常只有一格）
 *
 * 40 与通用解析器的 findHeader 上限一致：表头在第 21 行的账单也要能
 * 给列映射拿到真正的列名，不能退成第一行说明文字。
 */
function guessHeaders(input: { fileName: string; bytes: Uint8Array }): string[] {
  try {
    const { rows } = readRowSet(input)
    let best: string[] = []
    for (const row of rows.slice(0, 40)) {
      const cells = row.map((cell) => cell.trim()).filter((cell) => cell !== '')
      if (cells.length > best.length) best = cells
    }
    return best
  } catch {
    return []
  }
}
