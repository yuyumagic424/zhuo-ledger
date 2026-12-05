import { describe, expect, it } from 'vitest'

import { decodeText, readRowSet } from '../src/core/ingest/rows'

describe('decodeText 编码兜底', () => {
  it('合法 UTF-8 原样返回', () => {
    const text = '交易时间,金额\n2026-11-01,18.00'
    expect(decodeText(new TextEncoder().encode(text))).toBe(text)
  })

  it('GBK 字节能解成中文', () => {
    // 「中文」的 GBK 字节：D6 D0 CE C4
    const bytes = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])
    expect(decodeText(bytes)).toBe('中文')
  })

  it('替换字符超过阈值时给出可读警告', () => {
    const rows = readRowSet({
      fileName: 'broken.csv',
      bytes: new TextEncoder().encode('a,\uFFFD\uFFFD\uFFFD\n'),
    })
    expect(rows.warnings.some((warning) => warning.includes('无法解码'))).toBe(true)
  })

  it('正常文本不会误报编码问题', () => {
    const rows = readRowSet({
      fileName: 'ok.csv',
      bytes: new TextEncoder().encode('交易时间,金额\n2026-11-01,18.00\n'),
    })
    expect(rows.warnings.some((warning) => warning.includes('无法解码'))).toBe(false)
  })
})
