/**
 * bz-bill 核心契约
 *
 * 全局唯一的类型定义来源。所有模块只从这里 import 类型。
 * 修改本文件 = 修改契约，必须先改文档再改代码。
 */

// ============================================================
// 来源
// ============================================================

export type SourceId =
  | 'alipay'
  | 'wechat'
  | 'meituan'
  | 'douyin'
  | 'jd'
  | 'taobao'
  | 'pdd'
  | 'cmb'
  /** 银行储蓄卡/信用卡流水（招行之外的银行都落在这里） */
  | 'bank'
  | 'manual'
  | 'screenshot'
  | 'generic'

// ============================================================
// 账户
// ============================================================

/**
 * wallet  - 支付宝余额 / 微信零钱
 * credit  - 花呗 / 白条 / 信用卡（先花后还，还款是内部转移）
 * debit   - 储蓄卡
 * invest  - 余额宝 / 零钱通（申赎是内部转移）
 * cash    - 现金
 * external- 认不出的支付方式兜底
 */
export type AccountKind =
  | 'wallet'
  | 'credit'
  | 'debit'
  | 'invest'
  | 'cash'
  | 'external'

export interface Account {
  id: string
  name: string
  kind: AccountKind
  institution?: string
  tail4?: string
  /** 归组用，例如「支付宝」下挂余额/余额宝/花呗 */
  parentId?: string
  currency: string
  /** 换卡后归档，永不删除（历史数据会引用） */
  archived: boolean
  /**
   * 期初余额（分）。只用于「推算当前余额」，不参与收支统计。
   *
   * 用户对账时填一次「某天结束时这个账户有多少钱」，之后插件按账本流水
   * 推算现在应该有多少；推不出来是流水缺失，推出来对不上是漏账。
   */
  openingBalanceCents?: number
  /** 期初余额对应的日期（当天结束），`YYYY-MM-DD` */
  balanceAsOf?: string
}

// ============================================================
// 金额与流向
// ============================================================

/**
 * expense  - 支出，参与支出统计
 * income   - 收入，参与收入统计
 * refund   - 退款/冲销，从支出中扣除（统计时符号为负）
 * transfer - 转账/还款/理财申赎，不参与收支统计
 *
 * 金额永远存正整数（分），符号由 flowType 决定。
 * 「退款记成同分类的负支出」在本模型里 = flowType='refund'。
 */
export type FlowType = 'expense' | 'income' | 'refund' | 'transfer'

export type Direction = 'out' | 'in'

// ============================================================
// 原始数据（不可变）
// ============================================================

export interface ImportBatch {
  id: string
  source: SourceId
  /** 原始文件 sha256，同文件重复导入可秒判 */
  fileHash: string
  fileName: string
  parserVersion: string
  periodFrom?: string
  periodTo?: string
  createdAt: string
  stats: BatchStats
}

export interface BatchStats {
  total: number
  parsed: number
  failed: number
}

/** 原始账单的一行，只增不改 */
export interface RawRecord {
  batchId: string
  rowNo: number
  /** 原始字段，键是表头原名 */
  fields: Record<string, string>
  /** 原始行文本，用于回放与排查 */
  rawText: string
  /**
   * 这一行对应的票据/截图，库内相对路径。
   *
   * 截图识别是一张图可能产出多笔，所以附件挂在「行」上而不是「批次」上；
   * 落库后复制到 `Entry.attachments`，账单详情页据此展示原图。
   */
  attachments?: string[]
}

// ============================================================
// 规范化交易（可重算）
// ============================================================

/** Product detail; missing source values remain absent. Monetary values use the transaction's currency. */
export interface ProductDetail {
  id: string
  name?: string
  specification?: string
  quantity?: number
  unit?: string
  unitPriceCents?: number
  originalSubtotalCents?: number
  paidAmountCents?: number
  categoryId?: string
}

export interface PurchaseEvidence {
  platform: string
  orderId?: string
  orderedAt?: string
  paidAt?: string
  orderedCents?: number
  paidCents?: number
  paymentId?: string
}

export interface TransactionCore {
  purchase?: PurchaseEvidence
  /** Optional itemization; the transaction total remains authoritative. */
  productDetails?: ProductDetail[]
  /** 交易发生时间，ISO 8601，带时区偏移 */
  occurredAt: string
  /** 记账日期 YYYY-MM-DD（默认取 occurredAt 的本地日期） */
  date: string
  /** 金额绝对值，单位：分 */
  amountCents: number
  direction: Direction
  flowType: FlowType
  merchant: string
  /** 归一化后的商户名，用于指纹与规则匹配 */
  merchantKey: string
  description?: string
  categoryId?: string
  subCategoryId?: string
  payMethod?: string
  note?: string
  tags: string[]
  /**
   * 票据附件，库内相对路径（截图、收据照片）。
   *
   * 存路径而不是字节：JSONL 只放文本，原图落在 vault 文件夹里，
   * 用户能直接看、能随库同步，导出备份也不必把二进制塞进账本。
   */
  attachments?: string[]
  /**
   * 平台原始状态文本，例如「交易成功」「已全额退款」。
   * 变更检测依赖它：不存这个字符串，就发现不了「成功 → 已退款」。
   */
  sourceStatus?: string
  /**
   * 平台原始交易类型，例如微信的「转账」「转入零钱通-来自零钱」。
   * 「不计收支」的细分理由（还款 / 理财 / 转账）依赖它，
   * 不能用支付方式代替——支付方式「零钱通」不代表这笔是理财申赎。
   */
  tradeType?: string
}

export interface Txn extends TransactionCore {
  id: string
  batchId: string
  /** 来源定位：哪个文件第几行 */
  sourceRef: SourceRef
  /**
   * 支付方式归档出的账户 ID（`acct_wechat_wallet` 等）。
   *
   * 只用于入库时写 `Entry.fromAccountId`，不参与指纹——指纹仍用固定的
   * `external`，否则同一笔账在两次导入里会因为账户解析变化而换指纹，
   * 无单号的记录会重复入账。
   */
  accountId?: string
  /** 平台自己的交易号/订单号，没有则 null */
  externalId: string | null
  /** 用于去重的指纹 */
  fingerprint: string
  /** 头部强 ID（同源唯一） */
  dedupKey: string
}

export interface SourceRef {
  source: SourceId
  batchId: string
  rowNo: number
}

// ============================================================
// 审核
// ============================================================

export type ReviewAction = 'accept' | 'merge' | 'drop' | 'unknown'

/**
 * red    - 与已入库数据硬冲突，最高优先
 * orange - 合并或删除（动金额/丢数据），无论置信度多高都必须看见
 * yellow - AI 拿不准，或分类置信不足
 * green  - 新增录入 + 分类高置信 + 无任何候选
 */
export type ReviewTier = 'red' | 'orange' | 'yellow' | 'green'

export type MergeKind =
  /** 完全重复 */
  | 'dup'
  /** 一个订单多笔支付，金额求和 */
  | 'split'
  /** 退款与原消费配对，算净额 */
  | 'refund'
  /** 跨源同一事件，取实付不求和 */
  | 'cross'

/** 黄色区的分组类型。由规则先归类，归不了类才问 AI。 */
export type IssueGroup =
  | 'dup_suspect'
  | 'refund_unpaired'
  | 'wechat_transfer'
  | 'purchase_review'
  | 'purchase_conflict'
  | 'merchant_unknown'
  | 'category_conflict'
  | 'amount_anomaly'
  | 'cross_source'

/** 删除理由固定枚举，用户可见文案由 UI 层映射 */
export type DropReason =
  | 'refunded'
  | 'closed'
  | 'transfer'
  | 'card_repay'
  | 'wealth'
  | 'coupon'
  | 'duplicate'
  | 'invalid'
  | 'reversal'
  | 'self_transfer'

export type DecisionOrigin = 'rule' | 'ai' | 'user' | 'fallback'

export type ReviewState =
  | 'pending'
  | 'reviewing'
  | 'confirmed'
  | 'posted'
  | 'reverted'

export interface MatchGroup {
  id: string
  kind: MergeKind
  /** 组成员的 txnId */
  memberTxnIds: string[]
  /** 合并后保留谁的明细 */
  keepTxnId: string
  /** 合并后的金额（分），按 MergeKind 规则计算 */
  amountCents: number
  confidence: number
  reason: string
}

export interface Decision {
  txnId: string
  action: ReviewAction
  confidence: number
  origin: DecisionOrigin
  /** 用户手改过就锁死，AI 不得覆盖 */
  locked: boolean
  state: ReviewState
  mergeGroupId?: string
  dropReason?: DropReason
  /** 短reason，用户可见，一句话 */
  reasonText?: string
  /** 黄色区所属分组 */
  issueGroup?: IssueGroup
  /** 与已入库数据冲突 */
  conflict?: boolean
  /** 候选对象（供 UI 展开） */
  candidates?: string[]
  purchaseUpdate?: { id: string; expected: Entry; manual?: true }
  purchaseOptions?: Entry[]
}

// ============================================================
// 入库条目（真相源）
// ============================================================

export interface Entry extends TransactionCore {
  id: string
  txnId?: string
  batchId: string
  /** 钱从哪出 */
  fromAccountId: string
  /** 转账/还款时非空 */
  toAccountId?: string
  accountOrigin: 'rule' | 'user' | 'fallback'
  /** 退款指向的原条目 */
  refundOf?: string
  /** 信用卡/花呗汇总单，不参与消费统计 */
  isStatement?: boolean
  /**
   * 报销状态。出差垫付这类支出仍然是真花出去的钱，只是会被还回来，
   * 所以不改变 `flowType`，只在账单页单独标记、单独汇总。
   */
  reimbursement?: 'pending' | 'done'
  sourceRef: SourceRef
  externalId: string | null
  fingerprint: string
  dedupKey: string
  createdAt: string
  updatedAt: string
}

// ============================================================
// 变更与消失（M1 实现，M0 只预留类型）
// ============================================================

/**
 * 增量导入不只是「新增」，还有两种情况：
 * - 同一笔的字段变了（平台改了状态/金额）
 * - 同一笔在本次账单里消失了（平台撤销，或导出范围不同）
 *
 * disappeared 必须满足：本次批次时间范围完全覆盖该笔日期，且来源相同。
 * 否则用户只导 3 月，就会把 2 月全判成消失。
 */
export type ChangeKind =
  | 'status_changed'
  | 'amount_changed'
  | 'direction_changed'
  | 'disappeared'

export interface ChangeRecord {
  id: string
  /** 指向已入库的 Entry */
  entryId: string
  /** 检测到变更的批次 */
  batchId: string
  kind: ChangeKind
  before: Record<string, unknown>
  after: Record<string, unknown>
  detectedAt: string
  state: 'detected' | 'applied' | 'ignored'
}

// ============================================================
// 分类
// ============================================================

export interface Category {
  id: string
  name: string
  parentId?: string
  kind: 'expense' | 'income' | 'transfer'
  /** 内置分类不可删除 */
  builtin: boolean
  hidden: boolean
  order: number
}

/** 分类预算。`month` 为空串表示「每月通用」，具体月份优先。 */
export interface Budget {
  id: string
  /** `YYYY-MM`；空串表示每月通用 */
  month: string
  /** 一级或二级分类 ID */
  categoryId: string
  limitCents: number
  createdAt: string
  updatedAt: string
}

// ============================================================
// 规则
// ============================================================

export type RuleScope =
  | { type: 'merchant'; value: string }
  | { type: 'keyword'; value: string }
  | { type: 'regex'; value: string }
  | { type: 'amount'; minCents?: number; maxCents?: number }

export interface Rule {
  id: string
  scope: RuleScope
  /** 命中的动作 */
  action: 'categorize' | 'drop' | 'mark_transfer'
  categoryId?: string
  /**
   * 二级分类。只对 `categorize` 有意义。
   *
   * 必须单独存：用户审核时选的是「医疗>门诊」，只记一级的话，
   * 下次命中规则会退成「医疗」，用户还得再选一次二级分类。
   */
  subCategoryId?: string
  dropReason?: DropReason
  origin: 'user' | 'builtin' | 'imported'
  hitCount: number
  priority: number
  enabled: boolean
}

// ============================================================
// 解析器
// ============================================================

export interface ParseInput {
  fileName: string
  bytes: Uint8Array
  /**
   * 用户手选的列映射：统一字段名 → 表头原文。
   *
   * 只对通用 App / 银行流水解析器生效（它们的列名本来就不统一）；
   * 支付宝/微信的表头是平台固定的，不走覆盖。空值表示「没有这一列」。
   */
  columnOverrides?: Record<string, string>
}

export interface ParseResult {
  source: SourceId
  /** 嗅探置信度 0..1 */
  confidence: number
  records: RawRecord[]
  warnings: string[]
  /** 解析不了的行号，允许部分成功 */
  failedRows: number[]
}

export interface Parser {
  id: SourceId
  /** 返回 0..1 的嗅探置信度 */
  sniff(input: ParseInput): number
  parse(input: ParseInput, batchId: string): Promise<ParseResult>
}

// ============================================================
// 存储
// ============================================================

export interface EntryFilter {
  from?: string
  to?: string
  categoryId?: string
  accountId?: string
  source?: SourceId
  minAmountCents?: number
  maxAmountCents?: number
  text?: string
  /** 只取某次导入写入的账目：批次回滚、核对本批用 */
  batchId?: string
  /** 标签精确匹配（`Entry.tags` 中任意一项） */
  tag?: string
  reimbursement?: 'pending' | 'done'
  /** 只看带附件的条目（截图/收据） */
  hasAttachment?: boolean
}

/**
 * 存储抽象。Obsidian 实现为 JSONL 分片，未来独立 App 实现为 SQLite。
 * 上层只依赖这个接口。
 */
export interface Repo {
  // 批次
  putBatch(batch: ImportBatch): Promise<void>
  listBatches(): Promise<ImportBatch[]>
  hasFileHash(hash: string): Promise<boolean>
  /**
   * 彻底删掉一批：批次记录、原始行、待审 txn、该批写入的 entries 与变更记录。
   *
   * 只删 entries 不够——原始账单文本仍留在插件目录里（隐私），变更记录也会
   * 变成永远没人处理的孤儿。「撤销本批」应该是整批消失，不是只把账删掉。
   */
  removeBatch(batchId: string): Promise<void>

  // 原始记录
  putRawRecords(records: RawRecord[]): Promise<void>
  getRawRecords(batchId: string): Promise<RawRecord[]>

  // 交易（待审核）
  putTxns(txns: Txn[]): Promise<void>
  listTxns(batchId: string): Promise<Txn[]>

  // 入库条目
  appendEntries(entries: Entry[]): Promise<void>
  listEntries(filter?: EntryFilter): Promise<Entry[]>
  getEntry(id: string): Promise<Entry | null>
  /** If supplied, expected is the editor snapshot; changed or deleted entries reject as stale. */
  updateEntry(id: string, patch: Partial<Entry>, expected?: Entry): Promise<void>
  /**
   * 批量改多条，只用于**不改指纹 / 去重键**的字段（分类、标签、备注）。
   *
   * 账单页「应用到选中」一次改几百笔时，逐条 `updateEntry` 会把同一个月份
   * 分片重写几百次；JSONL 实现按分片合并成一次读改写。
   */
  updateEntries(patches: { id: string; patch: Partial<Entry> }[]): Promise<void>
  removeEntries(ids: string[]): Promise<void>

  // 去重索引
  hasFingerprint(fp: string): Promise<boolean>
  addFingerprints(fps: string[]): Promise<void>
  findByDedupKey(key: string): Promise<Entry | null>
  /** 指纹反查：L2 候选要能展开「对应哪一条已入库记录」，变更检测也要它 */
  findByFingerprint(fp: string): Promise<Entry | null>

  // 账户（支付方式归档）
  listAccounts(): Promise<Account[]>
  putAccount(account: Account): Promise<void>

  // 变更记录（design §8.5）
  putChanges(records: ChangeRecord[]): Promise<void>
  listChanges(): Promise<ChangeRecord[]>
  updateChange(id: string, patch: Partial<ChangeRecord>): Promise<void>

  // 预算
  listBudgets(): Promise<Budget[]>
  putBudget(budget: Budget): Promise<void>

  // 配置
  listRules(): Promise<Rule[]>
  putRule(rule: Rule): Promise<void>
  /** 删除规则；不存在时静默成功 */
  deleteRule(id: string): Promise<void>
  listCategories(): Promise<Category[]>
  putCategories(cats: Category[]): Promise<void>
}

// ============================================================
// 审核分档（纯函数契约）
// ============================================================

export interface SubmitItem {
  tier: ReviewTier
  state: ReviewState
  /** 仅 yellow 项允许显式跳过；red 永不可跳 */
  skipped?: boolean
}

/** 审核分档函数签名，实现位于 src/core/review/ */
export type TierOfFn = (d: Decision) => ReviewTier
export type GroupOfFn = (d: Decision) => IssueGroup | null

/**
 * 只看数据状态，不看 UI 状态。
 *
 * 「橙色区必须展开过」「绿色区必须滚到底」属于 UI 约束，
 * 是「把 state 改成 confirmed」这个动作的前置条件，不进入核心判定。
 * 否则刷新页面丢 UI 状态，会导致数据都确认了却提交不了。
 */
export type CanSubmitFn = (items: SubmitItem[]) => boolean
