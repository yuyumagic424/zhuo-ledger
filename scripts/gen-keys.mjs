#!/usr/bin/env node
/**
 * 生成 bz bill 自己的激活码密钥对（ECDSA P-256）。
 *
 * 一次性动作：跑一次，把打印出来的公钥填进 `src/license/verify.ts`，
 * 私钥留在 `scripts/keys/private.pem`（.gitignore，永不提交）。
 *
 * 私钥丢了 = 以后签不了新码，老码仍能用（公钥没变）；私钥泄露 = 谁都能签码。
 *
 *   node scripts/gen-keys.mjs
 *   node scripts/gen-keys.mjs --force     # 已有密钥时覆盖（会让所有旧码失效）
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const keyDir = join(here, 'keys')
const privatePath = join(keyDir, 'private.pem')
const force = process.argv.includes('--force')

if (existsSync(privatePath) && !force) {
  console.error(`私钥已存在：${privatePath}`)
  console.error('要重新生成（会让所有旧激活码失效）请加 --force')
  process.exit(1)
}

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' })
const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')

mkdirSync(keyDir, { recursive: true })
writeFileSync(privatePath, pem, { mode: 0o600 })

console.log('私钥已写入：', privatePath)
console.log('')
console.log('把下面这行公钥填进 src/license/verify.ts 的 PUBKEY_SPKI_B64：')
console.log('')
console.log(spki)
console.log('')
