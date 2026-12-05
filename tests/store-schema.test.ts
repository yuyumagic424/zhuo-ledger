import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { JsonlRepo } from '../src/core/store/index'
import { NodeFilePort } from './helpers/node-file-port'
import {
  STORE_SCHEMA,
  formatManifest,
  isNewerSchema,
  parseManifest,
} from '../src/core/store/schema'

/* ============================================================
 * 账本格式版本（tests/store-schema.test.ts）
 *
 * 账本是个多文件 JSONL：字段加删都在分片上，旧版插件读到新版写的行只认识
 * 自己那几个字段，一旦重写整月分片（改一笔 / 删一笔），不认识的字段就被抹掉，
 * 且没有任何报错。manifest 只做一件事：**把「这份账本是第几版写的」留在盘上**。
 *
 * 2026-12-01 只记录 + 启动提示，不阻断写入：阻断做错了会把用户卡在只读，
 * 代价比「提示一句去升级」大。等真有跨版本迁移需求时再收紧。
 * ============================================================ */

let base: string | null = null
let caseNo = 0

async function makeRepo(): Promise<{ root: string; repo: JsonlRepo }> {
  if (!base) base = await mkdtemp(join(tmpdir(), 'bz-bill-schema-'))
  caseNo += 1
  const root = join(base, `case-${caseNo}`)
  await mkdir(root, { recursive: true })
  return { root, repo: new JsonlRepo(root, new NodeFilePort()) }
}

afterAll(async () => {
  if (base) await rm(base, { recursive: true, force: true })
})

describe('manifest 解析', () => {
  it('认得出自己的 manifest', () => {
    const text = formatManifest({ app: 'bz-bill', schema: 3, updatedAt: 123 })
    expect(parseManifest(text)).toEqual({ app: 'bz-bill', schema: 3, updatedAt: 123 })
  })

  it('不是自己的 / 形状不对 / 空文件，一律 null', () => {
    expect(parseManifest(null)).toBeNull()
    expect(parseManifest('')).toBeNull()
    expect(parseManifest('not json')).toBeNull()
    expect(parseManifest('{"app":"bz-reader","schema":3}')).toBeNull()
    expect(parseManifest('{"app":"bz-bill"}')).toBeNull()
    expect(parseManifest('{"app":"bz-bill","schema":"3"}')).toBeNull()
  })

  it('「比我新」只认更大的 schema', () => {
    expect(isNewerSchema(null)).toBe(false)
    expect(isNewerSchema({ app: 'bz-bill', schema: STORE_SCHEMA, updatedAt: 0 })).toBe(false)
    expect(isNewerSchema({ app: 'bz-bill', schema: STORE_SCHEMA - 1, updatedAt: 0 })).toBe(false)
    expect(isNewerSchema({ app: 'bz-bill', schema: STORE_SCHEMA + 1, updatedAt: 0 })).toBe(true)
  })
})

describe('仓库落盘时写 manifest', () => {
  it('第一笔写入后 manifest 就在 storage 里', async () => {
    const { root, repo } = await makeRepo()
    await repo.putCategories([])
    const text = await readFile(join(root, 'manifest.json'), 'utf8')
    const manifest = parseManifest(text)
    expect(manifest?.schema).toBe(STORE_SCHEMA)
    expect(repo.storeIsNewer()).toBe(false)
  })

  it('盘上是更高版本时，仓库认得出「这份账本比我新」', async () => {
    const { root, repo } = await makeRepo()
    await writeFile(
      join(root, 'manifest.json'),
      formatManifest({ app: 'bz-bill', schema: STORE_SCHEMA + 1, updatedAt: 1 }),
      'utf8',
    )
    await repo.putCategories([])
    expect(repo.storeIsNewer()).toBe(true)
    /* 关键：读的时候不能把盘上那份更高的版本号改回自己去 */
    const text = await readFile(join(root, 'manifest.json'), 'utf8')
    expect(parseManifest(text)?.schema).toBe(STORE_SCHEMA + 1)
  })

  it('没有 manifest 的老账本按当前版本补齐，不报错', async () => {
    const { root, repo } = await makeRepo()
    await repo.listEntries()
    await repo.putCategories([])
    await expect(access(join(root, 'manifest.json'))).resolves.toBeUndefined()
    expect(repo.storeIsNewer()).toBe(false)
  })
})
