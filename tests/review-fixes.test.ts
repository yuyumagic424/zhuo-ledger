/**
 * 2026-12-01 全仓审查修复的回归断言。
 *
 * 每条对应报告 D:\Obsidian\bz-private\bz-bill\review-2026-12-01\report.md 的一个编号。
 * 严格 TDD：先写断言、亲眼看到红，再改实现到绿。
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'

import { BankParser } from '../src/core/ingest/bank'
import { GenericParser } from '../src/core/ingest/generic'
import { importBytes } from '../src/core/pipeline/import'
import { readRowSet } from '../src/core/ingest/rows'
import { WechatParser } from '../src/core/ingest/wechat'
import { readXlsxRows } from '../src/core/ingest/xlsx'
import { resolveFlowType } from '../src/core/normalize/flow'
import { buildDedupKey } from '../src/core/normalize/fingerprint'
import { commitDecisions } from '../src/core/pipeline/commit'
import { applyChanges } from '../src/core/change/apply'
import { JsonlRepo, MemoryRepo } from '../src/core/store/index'
import { NodeFilePort } from './helpers/node-file-port'

import type { FilePort } from '../src/core/store/file-port'
import type { Decision, Entry, Txn } from '../src/core/model/types'

// ---------- xlsx 测试工具（复用 ingest-wechat.test.ts 的写法） ----------

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>'
const CONTENT_TYPES =
  XML_HEAD +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="xml" ContentType="application/xml"/></Types>'

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

function columnName(index: number): string {
  let n = index + 1
  let name = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    name = String.fromCharCode(65 + rem) + name
    n = Math.floor((n - 1) / 26)
  }
  return name
}

function sheetXml(rows: (string | number)[][]): string {
  const body = rows.map((row, ri) => {
    const cells = row.map((value, ci) => {
      const ref = `${columnName(ci)}${ri + 1}`
      if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`
    }).join('')
    return `<row r="${ri + 1}">${cells}</row>`
  }).join('')
  return XML_HEAD +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${body}</sheetData></worksheet>`
}

function xlsxBytes(rows: (string | number)[][]): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(CONTENT_TYPES),
    'xl/workbook.xml': strToU8(
      XML_HEAD +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="账单" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      XML_HEAD +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" ' +
      'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" ' +
      'Target="worksheets/sheet1.xml"/></Relationships>',
    ),
    'xl/worksheets/sheet1.xml': strToU8(sheetXml(rows)),
  }
  return zipSync(files)
}

const bytes = (s: string): Uint8Array => strToU8(s)

// ============================================================
// P1-1 xlsx 数字日期序列号
// ============================================================

describe('P1-1 xlsx 数字日期序列号不丢行', () => {
  it('纯数字 Excel 序列号的时间列能解析成交易', async () => {
    const result = await new GenericParser().parse(
      {
        fileName: '账单.xlsx',
        bytes: xlsxBytes([
          ['交易时间', '交易对方', '商品', '金额(元)', '收/支', '交易状态', '交易号'],
          [46338.5, '测试商户', '商品', '12.00', '支出', '交易成功', 'XLSX1'],
        ]),
      },
      'b1',
    )

    expect(result.failedRows).not.toContain(2)
    expect(result.records).toHaveLength(1)
    expect(result.records[0]?.fields['交易时间']).toMatch(/^\d{4}-\d{2}-\d{2} /)
  })
})

// ============================================================
// P1-2 银行负数冲销
// ============================================================

describe('P1-2 银行负数冲销不丢、不记反', () => {
  const HEAD_TWO_COL = '交易日期,交易时间,收入(元),支出(元),余额(元),交易对方,摘要,交易号'

  it('收入列为负数 → 记成支出（冲销收入），金额为正', async () => {
    const csv = [
      HEAD_TWO_COL,
      '2026-01-05,10:00:00,-50.00,,1000.00,测试商户,退款冲销,BNK1',
    ].join('\n')
    const result = await new BankParser().parse({ fileName: '流水.csv', bytes: bytes(csv) }, 'b1')

    expect(result.failedRows).not.toContain(2)
    expect(result.records).toHaveLength(1)
    expect(result.records[0]?.fields['金额(元)']).toBe('50.00')
    expect(result.records[0]?.fields['收/支']).toBe('支出')
  })

  it('支出列为负数 → 记成收入（冲销支出），金额为正', async () => {
    const csv = [
      HEAD_TWO_COL,
      '2026-01-06,11:00:00,,-30.00,970.00,测试商户,退款冲销,BNK2',
    ].join('\n')
    const result = await new BankParser().parse({ fileName: '流水.csv', bytes: bytes(csv) }, 'b1')

    expect(result.failedRows).not.toContain(2)
    expect(result.records[0]?.fields['金额(元)']).toBe('30.00')
    expect(result.records[0]?.fields['收/支']).toBe('收入')
  })

  it('金额+借贷标志形态下负号优先于标志，不被覆盖', async () => {
    const csv = [
      '交易日期,交易时间,金额(元),借贷标志,余额(元),交易对方,摘要,交易号',
      '2026-01-07,12:00:00,-500.00,贷,1000.00,测试商户,退款冲销,BNK3',
    ].join('\n')
    const result = await new BankParser().parse({ fileName: '流水.csv', bytes: bytes(csv) }, 'b1')

    expect(result.failedRows).not.toContain(2)
    expect(result.records[0]?.fields['金额(元)']).toBe('500.00')
    expect(result.records[0]?.fields['收/支']).toBe('支出')
  })
})

// ============================================================
// P2-4 微信 CSV 混用行尾
// ============================================================

describe('P2-4 微信 CSV 混用行尾不吞行', () => {
  it('说明段 CRLF、数据段 LF 混用时仍逐行解析', async () => {
    const header = '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注'
    const csv = [
      '微信支付账单明细\r\n',
      '导出时间：2026-01-01\r\n',
      header + '\n',
      '2026-01-01 10:00:00,商户消费,测试商户,商品,支出,¥12.00,零钱,支付成功,wx1,m1,\n',
      '2026-01-02 11:00:00,商户消费,测试商户,商品,支出,¥32.00,零钱,支付成功,wx2,m2,\n',
    ].join('')
    const result = await new WechatParser().parse(
      { fileName: '微信账单.csv', bytes: bytes(csv) },
      'b1',
    )

    expect(result.failedRows).toEqual([])
    expect(result.records).toHaveLength(2)
    expect(result.records.map((r) => r.fields['交易单号'])).toEqual(['wx1', 'wx2'])
  })
})

// ============================================================
// P2-3 CSV 解析错误不静默吞掉
// ============================================================

describe('P2-3 CSV 畸形行给出 warning', () => {
  it('引号不闭合时在 warnings 里可见', () => {
    const csv = '交易时间,金额(元)\n2026-01-01,"12.00\n2026-01-02,32.00'
    const result = readRowSet({ fileName: '账单.csv', bytes: bytes(csv) })

    expect(result.warnings.some((w) => /引号|解析|csv/i.test(w))).toBe(true)
  })
})

// ============================================================
// P2-5 xlsx 多 sheet 兜底顺序
// ============================================================

describe('P2-5 xlsx 兜底工作表按自然序', () => {
  it('rels 缺失且有多张 sheet 时选 sheet2 而不是 sheet10', () => {
    const files: Record<string, Uint8Array> = {
      '[Content_Types].xml': strToU8(CONTENT_TYPES),
      'xl/workbook.xml': strToU8(
        XML_HEAD +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet name="账单" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/worksheets/sheet10.xml': strToU8(sheetXml([['错误的第十张']])),
      'xl/worksheets/sheet2.xml': strToU8(sheetXml([['正确的第二张']])),
    }
    const rows = readXlsxRows(zipSync(files))

    expect(rows).toEqual([['正确的第二张']])
  })
})

// ============================================================
// P2-1 收入+退款不可绕过状态判死
// ============================================================

describe('P2-1 收入退款仍遵守状态优先级', () => {
  it('收入 + 已全额退款 + 交易关闭 → 按 closed 判死，不是 refund', () => {
    expect(resolveFlowType('收入', '已全额退款，交易关闭')).toEqual({
      flowType: 'income',
      dropReason: 'closed',
    })
  })

  it('收入 + 退款成功 + 支付失败 → 按 invalid 判死，不是 refund', () => {
    expect(resolveFlowType('收入', '退款成功；支付失败')).toEqual({
      flowType: 'income',
      dropReason: 'invalid',
    })
  })

  it('收入 + 纯退款状态仍是 refund（不破坏既有行为）', () => {
    expect(resolveFlowType('收入', '已全额退款')).toEqual({ flowType: 'refund' })
  })
})

// ============================================================
// P2-2 dedupKey 单号归一化
// ============================================================

describe('P2-2 dedupKey 与历史索引兼容', () => {
  it('全角与大小写按契约原样保留，不归一化（否则历史 key 失配）', () => {
    const half = buildDedupKey('alipay', '2026010112345678901')
    const full = buildDedupKey('alipay', '２０２６０１０１１２３４５６７８９０１')
    expect(full).not.toBe(half)
    expect(buildDedupKey('wechat', 'ABCDEF123456')).not.toBe(buildDedupKey('wechat', 'abcdef123456'))
  })

  it('占位单号仍然识别（全角、大小写混写）', () => {
    expect(buildDedupKey('alipay', 'Ｎ／Ａ')).toBeNull()
    expect(buildDedupKey('alipay', 'NuLl')).toBeNull()
  })
})

// ============================================================
// 实测发现：accountOrigin 兜底识别
// ============================================================

describe('accountOrigin 兜底账户标记', () => {
  function txnWithAccount(accountId: string | undefined, id: string): Txn {
    return {
      id,
      batchId: 'batch-origin',
      occurredAt: '2026-03-10T09:00:00+08:00',
      date: '2026-03-10',
      amountCents: 12800,
      direction: 'out',
      flowType: 'expense',
      merchant: '测试商户',
      merchantKey: '测试商户',
      tags: [],
      sourceRef: { source: 'generic', batchId: 'batch-origin', rowNo: 1 },
      externalId: id,
      fingerprint: `fp-${id}`,
      dedupKey: `generic|${id}`,
      ...(accountId === undefined ? {} : { accountId }),
    }
  }

  function decision(id: string): Decision {
    return {
      txnId: id,
      action: 'accept',
      confidence: 0.9,
      origin: 'rule',
      locked: false,
      state: 'confirmed',
    }
  }

  it('未识别账户 acct_external 标为 fallback，不是 rule', async () => {
    const repo = new MemoryRepo()
    const txn = txnWithAccount('acct_external', 'txn-external')
    await commitDecisions([txn], [decision(txn.id)], repo, () => '2026-03-10T09:00:00+08:00')

    const entry = await repo.getEntry('e_txn-external')
    expect(entry?.fromAccountId).toBe('acct_external')
    expect(entry?.accountOrigin).toBe('fallback')
  })

  it('真实账户 id 标为 rule', async () => {
    const repo = new MemoryRepo()
    const txn = txnWithAccount('acct_wechat_wallet', 'txn-wallet')
    await commitDecisions([txn], [decision(txn.id)], repo, () => '2026-03-10T09:00:00+08:00')

    const entry = await repo.getEntry('e_txn-wallet')
    expect(entry?.accountOrigin).toBe('rule')
  })
})

// ============================================================
// P1-3 并发导入批次 id 不撞车
// ============================================================

describe('P1-3 并发导入批次 id', () => {
  const CSV = [
    '交易时间,交易对方,商品,金额(元),收/支,交易状态,交易号',
    '2026-01-01 10:00:00,测试商户,商品,12.00,支出,交易成功,G1',
  ].join('\n')

  it('同一文件同秒并发导入得到不同批次 id', async () => {
    const repo = new MemoryRepo()
    const opts = { parsers: [new GenericParser()], now: () => '2026-01-01T12:00:00+08:00' }
    const input = { fileName: '账单.csv', bytes: bytes(CSV) }

    const [a, b] = await Promise.all([
      importBytes(input, repo, opts),
      importBytes(input, repo, opts),
    ])

    expect(a.batch.id).not.toBe(b.batch.id)
    expect(await repo.listBatches()).toHaveLength(2)
  })
})

// ============================================================
// P1-4 并发提交不双写
// ============================================================

describe('P1-4 并发提交幂等', () => {
  function makeTxn(): Txn {
    return {
      id: 'txn-double',
      batchId: 'batch-double',
      occurredAt: '2026-03-10T09:00:00+08:00',
      date: '2026-03-10',
      amountCents: 12800,
      direction: 'out',
      flowType: 'expense',
      merchant: '测试商户',
      merchantKey: '测试商户',
      tags: [],
      sourceRef: { source: 'wechat', batchId: 'batch-double', rowNo: 1 },
      externalId: 'double-1',
      fingerprint: 'fp-double-1',
      dedupKey: 'wechat|double-1',
    }
  }

  it('同一笔并发提交两次，只写入一条', async () => {
    const repo = new MemoryRepo()
    const txn = makeTxn()
    const decision: Decision = {
      txnId: txn.id,
      action: 'accept',
      confidence: 0.9,
      origin: 'rule',
      locked: false,
      state: 'confirmed',
    }

    const [a, b] = await Promise.all([
      commitDecisions([txn], [decision], repo),
      commitDecisions([txn], [decision], repo),
    ])

    expect(a.added + b.added).toBe(1)
    expect(await repo.listEntries()).toHaveLength(1)
  })
})

// ============================================================
// P1-5 原子写失败不静默降级
// ============================================================

describe('P1-5 rename 失败不静默覆盖', () => {
  it('rename 抛错时 updateEntry 不静默覆盖，错误应当抛出', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bz-bill-rename-'))
    try {
      const base = new NodeFilePort()
      const failingPort: FilePort = {
        readText: (p) => base.readText(p),
        writeText: (p, c) => base.writeText(p, c),
        writeBinary: (p, b) => base.writeBinary(p, b),
        readBinary: (p) => base.readBinary(p),
        appendText: (p, c) => base.appendText(p, c),
        exists: (p) => base.exists(p),
        remove: (p) => base.remove(p),
        listDir: (p) => base.listDir(p),
        mkdirp: (p) => base.mkdirp(p),
        rename: async () => { throw new Error('rename 失败') },
      }
      const repo = new JsonlRepo(root, failingPort)
      const entry: Entry = {
        id: 'e1', batchId: 'b1', txnId: 't1',
        sourceRef: { source: 'generic', batchId: 'b1', rowNo: 1 },
        occurredAt: '2026-03-10T09:00:00+08:00', date: '2026-03-10',
        amountCents: 100, direction: 'out', flowType: 'expense',
        merchant: '测试', merchantKey: '测试', tags: [],
        externalId: null, fingerprint: 'fp1', dedupKey: '',
        fromAccountId: 'acct_external', accountOrigin: 'fallback',
        createdAt: '2026-03-10T09:00:00+08:00', updatedAt: '2026-03-10T09:00:00+08:00',
      }

      await repo.appendEntries([entry]) // appendEntries 走 appendText，不走 writeShard
      await expect(repo.updateEntry('e1', { note: '改一下' })).rejects.toThrow(/rename 失败/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

// ============================================================
// P2-6 变更金额必须是整数分
// ============================================================

describe('P2-6 变更金额整数分校验', () => {
  function makeEntry(): Entry {
    return {
      id: 'e1', batchId: 'b1',
      sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 1 },
      occurredAt: '2026-11-01T12:00:00+08:00', date: '2026-11-01',
      amountCents: 10000, direction: 'out', flowType: 'expense',
      merchant: '测试', merchantKey: '测试', tags: [],
      fromAccountId: 'acct_external', accountOrigin: 'fallback',
      externalId: 'wx1', fingerprint: 'fp-old', dedupKey: 'wechat|wx1',
      createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
    }
  }

  it.each([12.5, -100, Number.NaN])('after.amountCents=%s 不写进 Entry', async (bad) => {
    const repo = new MemoryRepo()
    await repo.appendEntries([makeEntry()])
    const change = {
      id: 'chg1', entryId: 'e1', batchId: 'b1', kind: 'amount_changed' as const,
      before: { amountCents: 10000 }, after: { amountCents: bad },
      detectedAt: '2026-11-02T00:00:00.000Z', state: 'detected' as const,
    }

    await applyChanges(repo, [change])

    const entry = await repo.getEntry('e1')
    expect(entry?.amountCents).toBe(10000)
  })
})

// ============================================================
// P2-7 冲销幂等不受批次限制
// ============================================================

describe('P2-7 跨批次状态更新幂等', () => {
  it('同一笔的全额退款状态重复导入，不制造冲销', async () => {
    const repo = new MemoryRepo()
    const entry: Entry = {
      id: 'e1', batchId: 'batch-1',
      sourceRef: { source: 'wechat', batchId: 'batch-1', rowNo: 1 },
      occurredAt: '2026-11-01T12:00:00+08:00', date: '2026-11-01',
      amountCents: 10000, direction: 'out', flowType: 'expense',
      merchant: '测试', merchantKey: '测试', tags: [],
      fromAccountId: 'acct_external', accountOrigin: 'fallback',
      externalId: 'wx1', fingerprint: 'fp-old', dedupKey: 'wechat|wx1',
      createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
    }
    await repo.appendEntries([entry])
    const change = (id: string, batchId: string) => ({
      id, entryId: 'e1', batchId, kind: 'status_changed' as const,
      before: { sourceStatus: '支付成功' }, after: { sourceStatus: '已全额退款' },
      detectedAt: '2026-11-02T00:00:00.000Z', state: 'detected' as const,
    })

    await applyChanges(repo, [change('chg1', 'batch-1')])
    expect(await repo.listEntries()).toHaveLength(1)

    // 重新导入状态时不改变付款日，也不能添加一条没有实际退款日期的冲销。
    await repo.updateEntry('e1', { batchId: 'batch-2' })
    await applyChanges(repo, [change('chg2', 'batch-2')])
    expect(await repo.listEntries()).toHaveLength(1)
    expect(await repo.getEntry('e1')).toMatchObject({ date: entry.date, amountCents: entry.amountCents, sourceStatus: '已全额退款' })
  })
})

// ============================================================
// P2-8 updateEntries 同步去重索引
// ============================================================

describe('P2-8 updateEntries 索引同步', () => {
  it('批量改 dedupKey 后 findByDedupKey 能查到新 key', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bz-bill-update-entries-'))
    const repo = new JsonlRepo(root, new NodeFilePort())
    try {
    const entry: Entry = {
      id: 'e1', batchId: 'b1',
      sourceRef: { source: 'generic', batchId: 'b1', rowNo: 1 },
      occurredAt: '2026-11-01T12:00:00+08:00', date: '2026-11-01',
      amountCents: 10000, direction: 'out', flowType: 'expense',
      merchant: '测试', merchantKey: '测试', tags: [],
      fromAccountId: 'acct_external', accountOrigin: 'fallback',
      externalId: 'old', fingerprint: 'fp-old', dedupKey: 'generic|old',
      createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
    }
    await repo.appendEntries([entry])
    await repo.updateEntries([{ id: 'e1', patch: { dedupKey: 'generic|new' } }])

    expect(await repo.findByDedupKey('generic|new')).not.toBeNull()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

// ============================================================
// P2-10 路径拼接过滤 ..
// ============================================================

describe('P2-10 仓储路径不越界', () => {
  it('batchId 含 .. 时不越出数据根目录', async () => {
    const root = '/vault/bz-bill'
    const base = new NodeFilePort()
    const paths: string[] = []
    const spyPort: FilePort = {
      readText: (p) => { paths.push(p); return base.readText(p) },
      writeText: (p, c) => base.writeText(p, c),
      writeBinary: (p, b) => base.writeBinary(p, b),
      readBinary: (p) => base.readBinary(p),
      appendText: (p, c) => base.appendText(p, c),
      exists: (p) => base.exists(p),
      remove: (p) => base.remove(p),
      listDir: (p) => base.listDir(p),
      mkdirp: (p) => base.mkdirp(p),
    }
    const repo = new JsonlRepo(root, spyPort)
    await repo.getRawRecords('../outside')

    expect(paths.some((p) => p.includes('..'))).toBe(false)
  })
})

// ============================================================
// P2-12 存储迁移不丢旧副本
// ============================================================

describe('P2-12 目标已存在时保留旧文件', () => {
  it('目标已存在时不删旧文件、不计入 moved', async () => {
    const { flattenStoreDir } = await import('../src/platform/store-migration')
    const { FakeDataAdapter, asDataAdapter } = await import('./helpers/fake-data-adapter')
    const adapter = new FakeDataAdapter()
    const dataRoot = 'bz-bill'
    const oldDir = `${dataRoot}/storage`
    // 旧目录 + 新位置都有同名文件
    adapter.dirs.add(dataRoot); adapter.dirs.add(oldDir)
    adapter.files.set(`${oldDir}/entries.jsonl`, '旧内容\n')
    adapter.files.set(`${dataRoot}/entries.jsonl`, '新内容\n')

    const moved = await flattenStoreDir(asDataAdapter(adapter), dataRoot)

    expect(moved).toBe(0)
    expect(adapter.files.get(`${oldDir}/entries.jsonl`)).toBe('旧内容\n')
  })
})

// ============================================================
// P2-13 数据目录搬迁路径与校验
// ============================================================

describe('P2-13 数据目录搬迁', () => {
  it('目标根含 .. 时拒绝搬迁', async () => {
    const { planRootMove } = await import('../src/platform/data-root-move')
    const plan = planRootMove(['bz-bill/storage/a.jsonl'], 'bz-bill', '../outside')
    expect(plan.ok).toBe(false)
  })

  it('复制后同长度但内容不同时判定失败，不删旧目录', async () => {
    const { moveRoot, planRootMove } = await import('../src/platform/data-root-move')
    const source = '{"amount":100}'
    const map = new Map([['bz-bill/storage/a.jsonl', source]])
    const adapter = {
      files: map,
      async exists(path: string) { return map.has(path) || [...map.keys()].some((k) => k.startsWith(`${path}/`)) },
      async list(path: string) {
        const prefix = `${path}/`
        const files: string[] = []
        const folders: string[] = []
        for (const key of map.keys()) {
          if (!key.startsWith(prefix)) continue
          const rest = key.slice(prefix.length)
          if (rest.includes('/')) {
            const folder = `${path}/${rest.split('/')[0]}`
            if (!folders.includes(folder)) folders.push(folder)
          } else {
            files.push(key)
          }
        }
        return { files, folders }
      },
      async readBinary(path: string) {
        const v = map.get(path)
        if (v === undefined) throw new Error('missing')
        return new TextEncoder().encode(v).buffer
      },
      async writeBinary(path: string) {
        // 同长度但内容被写坏
        map.set(path, '{"amount":999}')
      },
      async mkdir() {},
      async rmdir(path: string, recursive: boolean) {
        if (!recursive) throw new Error('need recursive')
        for (const key of [...map.keys()]) if (key === path || key.startsWith(`${path}/`)) map.delete(key)
      },
    }
    // 让 plan 认为有文件要搬
    expect(planRootMove([...map.keys()], 'bz-bill', '账单').moves.length).toBeGreaterThan(0)

    const result = await moveRoot(adapter, 'bz-bill', '账单', () => undefined)
    expect(result.ok).toBe(false)
    expect(map.has('bz-bill/storage/a.jsonl')).toBe(true)
  })
})

// ============================================================
// P2-28 负净额显示
// ============================================================

describe('P2-28 负净额带负号', () => {
  it('formatCents 的 negative 参数为负净额加负号', async () => {
    const { formatCents } = await import('../src/ui/format')
    expect(formatCents(-5000, true)).toBe('-50.00')
    expect(formatCents(5000)).toBe('50.00')
  })
})
