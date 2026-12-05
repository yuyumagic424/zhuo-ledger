import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

import { saveMerchantRule } from '../src/core/classify/merchant-rule'
import { JsonlRepo } from '../src/core/store/jsonl-repo'
import { NodeFilePort } from './helpers/node-file-port'

it('persists merchant rules beyond 50 across reopen and updates without duplicates', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-finance-rules-'))
  const reopen = () => new JsonlRepo(root, new NodeFilePort())
  try {
    const firstSession = reopen()
    for (let n = 0; n < 51; n += 1) {
      await saveMerchantRule(firstSession, `merchant-${n}`, { id: 'food' })
    }
    const nextSession = reopen()
    await saveMerchantRule(nextSession, 'merchant-51', { id: 'transport' })
    await saveMerchantRule(nextSession, 'merchant-0', { id: 'groceries', parentId: 'food' })
    const rules = await reopen().listRules()
    expect(rules).toHaveLength(52)
    expect(rules.find((rule) => rule.scope.type === 'merchant' && rule.scope.value === 'merchant-51')?.categoryId).toBe('transport')
    expect(rules.filter((rule) => rule.scope.type === 'merchant' && rule.scope.value === 'merchant-0')).toMatchObject([
      { categoryId: 'food', subCategoryId: 'groceries' },
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
