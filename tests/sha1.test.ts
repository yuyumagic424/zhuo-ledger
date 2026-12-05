import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'

import { sha1Hex } from '../src/core/util/sha1'

/**
 * 纯 JS 的 sha1 必须与 node:crypto 逐字节一致。
 * 一旦不一致，已入库数据的指纹会失配，增量导入会重复记账。
 */
describe('sha1Hex', () => {
  it('与 node:crypto 的输出完全一致', () => {
    const samples = [
      '',
      'a',
      'abc',
      'hello world',
      '中文测试',
      'x'.repeat(55),
      'x'.repeat(56),
      'x'.repeat(64),
      'x'.repeat(65),
      'x'.repeat(1000),
      '长'.repeat(100),
      'alipay|abc|2026-03-02T12:31|12800|out|京东商城',
      JSON.stringify({ a: 1, b: '中文' }),
    ]

    for (const sample of samples) {
      const expected = createHash('sha1').update(sample, 'utf8').digest('hex')
      expect(sha1Hex(sample), `输入长度 ${sample.length}`).toBe(expected)
    }
  })

  it('输出固定 40 位小写十六进制', () => {
    expect(sha1Hex('anything')).toMatch(/^[0-9a-f]{40}$/)
  })
})
