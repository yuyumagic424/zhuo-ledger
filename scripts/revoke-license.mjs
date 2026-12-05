#!/usr/bin/env node
/**
 * 维护停用名单 `docs/revoked.json`。
 *
 *   node scripts/revoke-license.mjs --add BZB-2026-0001
 *   node scripts/revoke-license.mjs --remove BZB-2026-0001
 *   node scripts/revoke-license.mjs --list
 *
 * 每次都重签整份名单：签名覆盖「版本 + 排序后的码号 + 摘要」的固定拼接串，
 * 不签 JSON 原文（换行与键序都会漂）。改完直接提交 docs/revoked.json 即可，
 * 插件启动时会从 GitHub / 码云各拉一次。
 *
 * 注意：改完名单**必须**提交并推送，否则线上用户拉到的还是旧名单。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createSign } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const privatePath = join(here, 'keys', 'private.pem')
const docPath = join(here, '..', 'docs', 'revoked.json')

const args = process.argv.slice(2)
const fail = (message) => {
  console.error(message)
  process.exit(1)
}

const addAt = args.indexOf('--add')
const removeAt = args.indexOf('--remove')
const list = args.includes('--list')
const target = addAt >= 0 ? (args[addAt + 1] ?? '').trim().toUpperCase() : ''
const removed = removeAt >= 0 ? (args[removeAt + 1] ?? '').trim().toUpperCase() : ''
const hashAt = args.indexOf('--hash')
const hashValue = hashAt >= 0 ? (args[hashAt + 1] ?? '').trim().toLowerCase() : ''

if (!existsSync(privatePath)) fail(`找不到私钥：${privatePath}\n先跑 node scripts/gen-keys.mjs`)

const current = existsSync(docPath)
  ? JSON.parse(readFileSync(docPath, 'utf8'))
  : { v: 1, updatedAt: 0, ids: [], hashes: [], sig: '' }

const ids = new Set((current.ids ?? []).map((x) => String(x).trim().toUpperCase()))
const hashes = new Set((current.hashes ?? []).map((x) => String(x).trim().toLowerCase()))

if (list) {
  console.log('版本：', current.updatedAt)
  console.log('码号：', ids.size === 0 ? '（无）' : '')
  for (const id of [...ids].sort()) console.log('  ', id)
  console.log('摘要：', hashes.size === 0 ? '（无）' : '')
  for (const h of [...hashes].sort()) console.log('  ', h)
  process.exit(0)
}

if (target === '' && removed === '' && hashValue === '') {
  fail('用法：--add BZB-2026-0001 / --remove BZB-2026-0001 / --hash <摘要> / --list')
}

if (target !== '') {
  if (!/^BZB-\d{4}-\d{4}$/.test(target)) fail(`码号形态不对：${target}`)
  ids.add(target)
}
if (removed !== '') ids.delete(removed)
if (hashValue !== '') {
  if (!/^[0-9a-f]{16,64}$/.test(hashValue)) fail(`摘要形态不对：${hashValue}`)
  hashes.add(hashValue)
}

const updatedAt = Date.now()
const doc = {
  v: 1,
  updatedAt,
  ids: [...ids].sort(),
  hashes: [...hashes].sort(),
}

/** 与插件端 `revokedSignText` 逐字一致：五段固定拼接串 */
const signText = [
  'bzr-revoked',
  String(doc.v),
  String(updatedAt),
  doc.ids.map((x) => x.toUpperCase()).sort().join(','),
  doc.hashes.map((x) => x.toLowerCase()).sort().join(','),
].join('\n')

const signer = createSign('sha256')
signer.update(Buffer.from(signText, 'utf8'))
const der = signer.sign({ key: readFileSync(privatePath, 'utf8'), dsaEncoding: 'der' })

function derToP1363(sig) {
  let at = 2
  const readInt = () => {
    const len = sig[at + 1] ?? 0
    const val = sig.subarray(at + 2, at + 2 + len)
    at += 2 + len
    const out = Buffer.alloc(32)
    let start = 0
    while (start < val.length && val[start] === 0) start += 1
    val.copy(out, 32 - (val.length - start), start)
    return out
  }
  return Buffer.concat([readInt(), readInt()])
}

doc.sig = Buffer.from(derToP1363(der)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

mkdirSync(join(here, '..', 'docs'), { recursive: true })
writeFileSync(docPath, `${JSON.stringify(doc, null, 2)}\n`)
console.log(`已写入 ${docPath}`)
console.log(`码号 ${doc.ids.length} 个，摘要 ${doc.hashes.length} 个，版本 ${updatedAt}`)
console.log('记得提交并推送，否则用户拉到的还是旧名单')
