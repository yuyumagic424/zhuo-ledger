import type {
  Account,
  Budget,
  Category,
  ChangeRecord,
  Entry,
  EntryFilter,
  ImportBatch,
  RawRecord,
  Repo,
  Rule,
  Txn,
} from '../model/types'

/** 深拷贝，避免调用方改到仓库内部状态 */
function clone<T>(value: T): T {
  return structuredClone(value)
}

/**
 * EntryFilter 的匹配规则（MemoryRepo 与 JsonlRepo 共用）。
 *
 * - from / to 是记账日期闭区间，格式 YYYY-MM-DD
 * - accountId 命中 fromAccountId 或 toAccountId
 * - amountCents 闭区间，单位分
 * - text 在 merchant / merchantKey / note 里不区分大小写模糊匹配
 */
export function matchesEntryFilter(entry: Entry, filter?: EntryFilter): boolean {
  if (!filter) return true

  if (filter.from !== undefined && entry.date < filter.from) return false
  if (filter.to !== undefined && entry.date > filter.to) return false

  if (filter.categoryId !== undefined) {
    const matches = entry.productDetails?.length
      ? entry.productDetails.some(item => item.categoryId === filter.categoryId)
      : entry.categoryId === filter.categoryId || entry.subCategoryId === filter.categoryId
    if (!matches) return false
  }

  if (filter.accountId !== undefined) {
    const sameAccount =
      entry.fromAccountId === filter.accountId || entry.toAccountId === filter.accountId
    if (!sameAccount) return false
  }

  if (filter.source !== undefined && entry.sourceRef.source !== filter.source) return false

  if (filter.batchId !== undefined && entry.batchId !== filter.batchId) return false

  if (filter.tag !== undefined && !(entry.tags ?? []).includes(filter.tag)) return false

  if (filter.reimbursement !== undefined && entry.reimbursement !== filter.reimbursement) {
    return false
  }

  if (filter.hasAttachment === true && (entry.attachments ?? []).length === 0) return false

  if (filter.minAmountCents !== undefined && entry.amountCents < filter.minAmountCents) {
    return false
  }
  if (filter.maxAmountCents !== undefined && entry.amountCents > filter.maxAmountCents) {
    return false
  }

  const text = filter.text?.trim()
  if (text) {
    const needle = text.toLowerCase()
    const haystacks = [entry.merchant, entry.merchantKey, entry.note, ...(entry.productDetails ?? []).flatMap(item => [item.name, item.specification])]
    if (!haystacks.some((field) => field !== undefined && field.toLowerCase().includes(needle))) {
      return false
    }
  }

  return true
}

/** listEntries 的统一顺序：记账日期 → 发生时间；稳定排序保留同键条目的写入顺序 */
export function sortEntries(entries: Entry[]): Entry[] {
  return [...entries].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1
    if (a.occurredAt !== b.occurredAt) return a.occurredAt < b.occurredAt ? -1 : 1
    return 0
  })
}

/** 全内存实现，测试与演示用。 */
export class MemoryRepo implements Repo {
  private readonly batches = new Map<string, ImportBatch>()
  private readonly rawRecords = new Map<string, RawRecord[]>()
  private readonly txns = new Map<string, Txn[]>()
  private readonly entries = new Map<string, Entry>()
  private readonly dedupIndex = new Map<string, string>()
  private readonly fingerprints = new Set<string>()
  private readonly rules = new Map<string, Rule>()
  private readonly categories = new Map<string, Category>()
  private readonly accounts = new Map<string, Account>()
  private readonly changes = new Map<string, ChangeRecord>()
  private readonly budgets = new Map<string, Budget>()

  // -------- 批次 --------

  async putBatch(batch: ImportBatch): Promise<void> {
    this.batches.set(batch.id, clone(batch))
  }

  async listBatches(): Promise<ImportBatch[]> {
    return [...this.batches.values()].map((batch) => clone(batch))
  }

  async hasFileHash(hash: string): Promise<boolean> {
    for (const batch of this.batches.values()) {
      if (batch.fileHash === hash) return true
    }
    return false
  }

  // -------- 原始记录 --------

  async putRawRecords(records: RawRecord[]): Promise<void> {
    for (const record of records) {
      const list = this.rawRecords.get(record.batchId)
      if (list) list.push(clone(record))
      else this.rawRecords.set(record.batchId, [clone(record)])
    }
  }

  async getRawRecords(batchId: string): Promise<RawRecord[]> {
    return (this.rawRecords.get(batchId) ?? []).map((record) => clone(record))
  }

  // -------- 待审核交易 --------

  async putTxns(txns: Txn[]): Promise<void> {
    for (const txn of txns) {
      const list = this.txns.get(txn.batchId)
      if (list) list.push(clone(txn))
      else this.txns.set(txn.batchId, [clone(txn)])
    }
  }

  async listTxns(batchId: string): Promise<Txn[]> {
    return (this.txns.get(batchId) ?? []).map((txn) => clone(txn))
  }

  // -------- 入库条目 --------

  async appendEntries(entries: Entry[]): Promise<void> {
    for (const entry of entries) {
      this.entries.set(entry.id, clone(entry))
      if (entry.dedupKey !== '') this.dedupIndex.set(entry.dedupKey, entry.id)
      // 指纹索引的真相源是 entries：入库即可去重，不依赖调用方另外 addFingerprints
      if (entry.fingerprint !== '') this.fingerprints.add(entry.fingerprint)
    }
  }

  async listEntries(filter?: EntryFilter): Promise<Entry[]> {
    const matched: Entry[] = []
    for (const entry of this.entries.values()) {
      if (matchesEntryFilter(entry, filter)) matched.push(clone(entry))
    }
    return sortEntries(matched)
  }

  async getEntry(id: string): Promise<Entry | null> {
    const entry = this.entries.get(id)
    return entry ? clone(entry) : null
  }

  async updateEntry(id: string, patch: Partial<Entry>, expected?: Entry): Promise<void> {
    const current = this.entries.get(id)
    if (expected !== undefined && (!current || JSON.stringify(current) !== JSON.stringify(expected))) {
      throw new Error('stale-entry')
    }
    if (!current) return

    const next: Entry = {
      ...current,
      ...patch,
      updatedAt: patch.updatedAt ?? new Date().toISOString(),
    }
    this.entries.set(id, next)

    if (current.dedupKey !== next.dedupKey && this.dedupIndex.get(current.dedupKey) === id) {
      this.dedupIndex.delete(current.dedupKey)
    }
    if (next.dedupKey !== '') this.dedupIndex.set(next.dedupKey, id)

    if (current.fingerprint !== next.fingerprint) {
      if (current.fingerprint !== '' && !this.isFingerprintUsed(current.fingerprint)) {
        this.fingerprints.delete(current.fingerprint)
      }
      if (next.fingerprint !== '') this.fingerprints.add(next.fingerprint)
    }
  }

  async updateEntries(patches: { id: string; patch: Partial<Entry> }[]): Promise<void> {
    for (const item of patches) await this.updateEntry(item.id, item.patch)
  }

  async removeEntries(ids: string[]): Promise<void> {
    for (const id of ids) {
      const entry = this.entries.get(id)
      if (!entry) continue
      this.entries.delete(id)
      if (this.dedupIndex.get(entry.dedupKey) === id) {
        this.dedupIndex.delete(entry.dedupKey)
      }
      // 删掉的账目要能把指纹一起带走，否则重导会被判重复、补不回来
      if (entry.fingerprint !== '' && !this.isFingerprintUsed(entry.fingerprint)) {
        this.fingerprints.delete(entry.fingerprint)
      }
    }
  }

  async removeBatch(batchId: string): Promise<void> {
    const ids: string[] = []
    for (const entry of this.entries.values()) {
      if (entry.batchId === batchId) ids.push(entry.id)
    }
    await this.removeEntries(ids)

    this.batches.delete(batchId)
    this.rawRecords.delete(batchId)
    this.txns.delete(batchId)
    for (const [id, change] of this.changes) {
      if (change.batchId === batchId) this.changes.delete(id)
    }
  }

  private isFingerprintUsed(fingerprint: string): boolean {
    for (const entry of this.entries.values()) {
      if (entry.fingerprint === fingerprint) return true
    }
    return false
  }

  // -------- 去重索引 --------

  async hasFingerprint(fp: string): Promise<boolean> {
    return this.fingerprints.has(fp)
  }

  async addFingerprints(fps: string[]): Promise<void> {
    for (const fp of fps) this.fingerprints.add(fp)
  }

  async findByDedupKey(key: string): Promise<Entry | null> {
    const id = this.dedupIndex.get(key)
    if (id === undefined) return null
    return this.getEntry(id)
  }

  async findByFingerprint(fp: string): Promise<Entry | null> {
    const key = typeof fp === 'string' ? fp.trim() : ''
    if (key === '') return null
    for (const entry of this.entries.values()) {
      if (entry.fingerprint === key) return clone(entry)
    }
    return null
  }

  // -------- 账户 --------

  async listAccounts(): Promise<Account[]> {
    return [...this.accounts.values()].map((account) => clone(account))
  }

  async putAccount(account: Account): Promise<void> {
    // 合并而不是覆盖：导入时重算的账户对象没有期初余额，直接覆盖会把用户
    // 在设置里填的对账基准抹掉。
    const previous = this.accounts.get(account.id)
    this.accounts.set(account.id, clone({ ...(previous ?? {}), ...account }))
  }

  // -------- 变更记录 --------

  async putChanges(records: ChangeRecord[]): Promise<void> {
    for (const record of records) this.changes.set(record.id, clone(record))
  }

  async listChanges(): Promise<ChangeRecord[]> {
    return [...this.changes.values()].map((record) => clone(record))
  }

  async updateChange(id: string, patch: Partial<ChangeRecord>): Promise<void> {
    const current = this.changes.get(id)
    if (!current) return
    this.changes.set(id, { ...current, ...patch })
  }

  // -------- 预算 --------

  async listBudgets(): Promise<Budget[]> {
    return [...this.budgets.values()].map((budget) => clone(budget))
  }

  async putBudget(budget: Budget): Promise<void> {
    this.budgets.set(budget.id, clone(budget))
  }

  // -------- 配置 --------

  async listRules(): Promise<Rule[]> {
    return [...this.rules.values()].map((rule) => clone(rule))
  }

  async putRule(rule: Rule): Promise<void> {
    this.rules.set(rule.id, clone(rule))
  }

  async deleteRule(id: string): Promise<void> {
    this.rules.delete(id)
  }

  async listCategories(): Promise<Category[]> {
    return [...this.categories.values()].map((category) => clone(category))
  }

  async putCategories(cats: Category[]): Promise<void> {
    for (const category of cats) this.categories.set(category.id, clone(category))
  }
}
