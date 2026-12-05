/**
 * 账单信箱的纯规则：收哪些文件、处理完放哪、写完没。
 *
 * 监听与读写不在这里测（IO 太薄，真机验收）。
 */

import { describe, expect, it } from 'vitest'

import {
  createInboxConfig,
  DEFAULT_INBOX_DIR,
  doneDirOf,
  donePathFor,
  isFileStable,
  isInboxCandidate,
  isNoiseName,
  normalizeInboxDir,
} from '../src/core/inbox'
import { importBytes } from '../src/core/pipeline'
import { createDefaultParsers } from '../src/core/ingest'
import { MemoryRepo } from '../src/core/store/memory-repo'
import { strToU8 } from 'fflate'

const config = createInboxConfig({ inboxDir: '收件箱' })

describe('normalizeInboxDir', () => {
  it('去首尾空白与斜杠', () => {
    expect(normalizeInboxDir('  /收件箱/ ')).toBe('收件箱')
    expect(normalizeInboxDir('a\\b')).toBe('a/b')
  })

  it('空值回退默认目录，不会监听库根', () => {
    expect(normalizeInboxDir('')).toBe(DEFAULT_INBOX_DIR)
    expect(normalizeInboxDir('///')).toBe(DEFAULT_INBOX_DIR)
  })

  it('完成目录 = 收件箱/已导入', () => {
    expect(doneDirOf(config)).toBe('收件箱/已导入')
  })
})

describe('isInboxCandidate', () => {
  it('收第一层的 csv / xlsx / zip', () => {
    expect(isInboxCandidate('收件箱/alipay.csv', config)).toBe(true)
    expect(isInboxCandidate('收件箱/微信.zip', config)).toBe(true)
    expect(isInboxCandidate('收件箱/银行.xlsx', config)).toBe(true)
    expect(isInboxCandidate('收件箱/BILL.CSV', config)).toBe(true)
  })

  it('不收子目录、已导入、非账单扩展名', () => {
    expect(isInboxCandidate('收件箱/子目录/a.csv', config)).toBe(false)
    expect(isInboxCandidate('收件箱/已导入/a.csv', config)).toBe(false)
    expect(isInboxCandidate('收件箱/笔记.md', config)).toBe(false)
    expect(isInboxCandidate('别的目录/a.csv', config)).toBe(false)
  })

  it('不收系统临时文件', () => {
    expect(isInboxCandidate('收件箱/~$账单.xlsx', config)).toBe(false)
    expect(isInboxCandidate('收件箱/.DS_Store', config)).toBe(false)
    expect(isInboxCandidate('收件箱/._a.csv', config)).toBe(false)
    expect(isNoiseName('.hidden')).toBe(true)
  })

  it('目录本身的路径不算候选', () => {
    expect(isInboxCandidate('收件箱', config)).toBe(false)
    expect(isInboxCandidate('收件箱/', config)).toBe(false)
  })
})

describe('donePathFor', () => {
  it('同名加序号，不覆盖已有文件', () => {
    const taken = new Set(['收件箱/已导入/a.csv', '收件箱/已导入/a-2.csv'])
    expect(donePathFor('收件箱/a.csv', config, taken)).toBe('收件箱/已导入/a-3.csv')
  })

  it('没有冲突时保持原名', () => {
    expect(donePathFor('收件箱/账单.zip', config)).toBe('收件箱/已导入/账单.zip')
  })
})

describe('isFileStable', () => {
  const current = { size: 1024, mtime: 1_000 }

  it('第一次观测永远不算写完', () => {
    expect(isFileStable(undefined, current, 5_000)).toBe(false)
  })

  it('大小或 mtime 变了就是还在写', () => {
    expect(isFileStable({ size: 1024, mtime: 1_000 }, { ...current, size: 2048 }, 5_000)).toBe(false)
    expect(isFileStable({ size: 1024, mtime: 1_000 }, { ...current, mtime: 1_500 }, 5_000)).toBe(false)
  })

  it('两次一致且已过稳定窗口', () => {
    expect(isFileStable(current, current, 2_000, 500)).toBe(true)
    expect(isFileStable(current, current, 1_200, 500)).toBe(false)
  })
})

describe('信箱文件能直接走 importBytes', () => {
  it('识别出微信账单并产出 Txn', async () => {
    const csv = [
      '微信支付账单明细',
      '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
      '2026-03-02 12:31:05,商户消费,老乡鸡,香辣鸡腿饭,支出,¥28.50,零钱,支付成功,W001,M001,/',
    ].join('\r\n')

    const repo = new MemoryRepo()
    const result = await importBytes(
      { fileName: '收件箱/微信支付账单.csv', bytes: strToU8(csv) },
      repo,
      { parsers: createDefaultParsers(), now: () => '2026-03-10T09:00:00+08:00' },
    )

    expect(result.batch.source).toBe('wechat')
    expect(result.txns).toHaveLength(1)
    expect(result.txns[0]?.amountCents).toBe(2850)
  })
})
