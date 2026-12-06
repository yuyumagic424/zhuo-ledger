import { Notice, Plugin, type WorkspaceLeaf } from 'obsidian'

import {
  aiClassifyTxns,
  applySuggestions,
  draftsToRecords,
  imageOfBytes,
  parseSuggestionCache,
  recognizeScreenshots,
  serializeSuggestions,
  suggestionKey,
} from './core/ai/index'
import type { AiClassifyResult, AiSuggestion, ChatPort } from './core/ai/index'
import {
  isAiConfigured,
  resolveAiRuntime,
  resolveModel,
  type AiRuntimeConfig,
  type AiSettingsLike,
} from './core/ai/providers'
import { migrateLegacyAi } from './core/ai/migrate'
import { parseChatSessions, serializeChatSessions, type ChatSession } from './core/chat/session'
import { BUILTIN_CATEGORIES } from './core/classify/index'
import { createDefaultParsers } from './core/ingest/index'
import { sniffSource } from './core/ingest/sniff'
import { askLedger } from './core/insight'
import type { AskLedgerResult, LedgerTurn } from './core/insight'
import { importManualEntry as importManualEntryCore } from './core/manual/commit'
import type { ManualEntryInput } from './core/manual/record'
import { applyRefundPairs } from './core/refund/apply'
import { pairRefunds } from './core/refund/pair'
import {
  importBytes,
  importRecords,
  type ImportResult,
} from './core/pipeline/index'
import { JsonlRepo } from './core/store/jsonl-repo'
import type { CommitResult } from './core/pipeline/commit'
import type { Category, RawRecord, SourceId } from './core/model/types'
import type { VisionImage } from './core/ai/index'
import { createAiChatPort } from './platform/ai-service'
import {
  attachmentDirOf,
  backupDirOf,
  inboxDirOf,
  normalizeDataRoot,
  resolveDataRoot,
  storeDirOf,
} from './platform/data-paths'
import { moveRoot } from './platform/data-root-move'
import { flattenStoreDir } from './platform/store-migration'
import { ObsidianFilePort } from './platform/obsidian-file-port'
import { ObsidianInbox } from './platform/obsidian-inbox'
import { AttachmentStore } from './platform/obsidian-attachments'
import { BackupStore } from './platform/obsidian-backup'
import type { BackupResult, RestoreResult } from './platform/obsidian-backup'
import { hostLanguageCode, initLocale } from './i18n/index'
import { categoryDisplayName } from './i18n/labels'
import { t } from './i18n/strings'
import { EntryModal } from './ui/entry-modal'
import { ImportPreviewModal, type ImportChoice } from './ui/import-preview-modal'
import type { PaneId } from './ui/pane'
import { DEFAULT_SETTINGS, normalizeSettings, type BzBillSettings } from './ui/settings-tab'
import { closeTrackedModals } from './ui/modal-registry'
import { SHELL_VIEW_TYPE, ShellView } from './ui/shell-view'

/** 多文件合并导入时，每个文件占用的行号号段 */
const ROW_BLOCK = 10_000

/** 落盘文件的形状校验：缺 batch/txns/decisions 的旧数据直接丢弃 */
function isImportResult(value: unknown): value is ImportResult {
  if (value === null || typeof value !== 'object') return false
  const item = value as { batch?: unknown; txns?: unknown; decisions?: unknown }
  return (
    item.batch !== null &&
    typeof item.batch === 'object' &&
    Array.isArray(item.txns) &&
    Array.isArray(item.decisions)
  )
}

/** 信箱批量导入的攒批窗口：几个文件通常前后脚到齐 */
const INBOX_BATCH_MS = 1_200

interface PendingInboxFile {
  bytes: Uint8Array
  resolve: () => void
  reject: (error: unknown) => void
}

export default class BzBillPlugin extends Plugin {
  override settings: BzBillSettings = { ...DEFAULT_SETTINGS }
  repo!: JsonlRepo
  /** 票据附件（截图/收据）的读写 */
  attachments!: AttachmentStore
  /** 账本备份 / 恢复 */
  backupStore!: BackupStore

  /** 等待审核的批次。一次只显示一批，但导入新文件不会顶掉上一批。 */
  pendingImports: ImportResult[] = []

  /**
   * 最近一批。保留这个 getter/setter 是为了不把现有调用点全改一遍：
   * 读的时候拿最后一批，写 null 表示清空所有待审批次。
   */
  get lastImport(): ImportResult | null {
    return this.pendingImports[this.pendingImports.length - 1] ?? null
  }

  set lastImport(value: ImportResult | null) {
    if (value === null) {
      this.pendingImports = []
      return
    }
    const index = this.pendingImports.findIndex((item) => item.batch.id === value.batch.id)
    if (index >= 0) this.pendingImports[index] = value
    else this.pendingImports.push(value)
  }

  /** AI 分类进行中：挡住连点重复发请求 */
  private aiRunning = false

  /** 自定义分类（内置之外的），启动时加载，新增/删除后刷新 */
  private customCategories: Category[] = []
  /** 内置 + 自定义的合并结果；分类名在列表里被逐行查询，不能每次重建 */
  private categoryCache: Category[] | null = null

  /** 账单信箱监听器 */
  private inbox: ObsidianInbox | null = null
  /** 信箱攒批缓冲：一次导入多个文件才能在同一个批次里去重 */
  private inboxPending = new Map<string, PendingInboxFile>()
  private inboxTimer: number | null = null
  /** 挂在 body 上的临时文件选择框，取消/卸载时都要清掉 */
  private filePicker: HTMLInputElement | null = null

  override async onload(): Promise<void> {
    await this.loadSettings()
    initLocale(this.settings.language, hostLanguageCode())

    // Independent fork: never automatically migrate upstream data.
    await flattenStoreDir(this.app.vault.adapter, this.settings.dataRoot)

    this.repo = new JsonlRepo(this.storeDir(), new ObsidianFilePort(this.app.vault.adapter))

    // 坏行不阻断启动，但必须让用户知道：静默跳过只会让人觉得「怎么少了几笔」。
    // 先触发一次索引构建，坏行计数才有值。
    void this.repo
      .listEntries()
      .then(() => {
        const bad = this.repo.takeBadLines()
        if (bad > 0) new Notice(t('main.notice.badRows', { n: bad }))
        /* 盘上的账本比本插件新：用户降级回了旧版。不阻断使用，但必须说一句——
           旧版重写整月分片时会把它不认识的字段抹掉。 */
        if (this.repo.storeIsNewer()) new Notice(t('main.notice.storeNewer'), 12000)
      })
      .catch(() => undefined)
    this.attachments = new AttachmentStore(this.app)
    this.backupStore = new BackupStore(this.app)
    await this.loadCustomCategories()

    this.registerView(SHELL_VIEW_TYPE, (leaf: WorkspaceLeaf) => new ShellView(leaf, this))

    // 侧边栏只留两个：进主面板、记一笔。页面切换在面板自己的顶栏里，
    // 不必在 Obsidian 的图标栏上再摆一遍。
    this.addRibbonIcon('layout-dashboard', t('app.name'), () => {
      void this.openPane('home')
    })
    this.addRibbonIcon('plus-circle', t('ribbon.entry'), () => {
      // 记一笔默认落在截图识别，手动输入是次要入口
      this.openEntryModal('screenshot')
    })

    this.addCommand({
      id: 'open-home',
      name: t('cmd.openHome'),
      callback: () => void this.openHome(),
    })
    this.addCommand({
      id: 'open-review',
      name: t('cmd.openReview'),
      callback: () => void this.openReview(),
    })
    this.addCommand({
      id: 'open-bills',
      name: t('cmd.openBills'),
      callback: () => void this.openBills(),
    })
    this.addCommand({
      id: 'open-insight',
      name: t('cmd.openInsight'),
      callback: () => void this.openInsight(),
    })
    this.addCommand({
      id: 'open-chat',
      name: t('cmd.openChat'),
      callback: () => void this.openChat(),
    })
    this.addCommand({
      id: 'import-file',
      name: t('cmd.importFile'),
      callback: () => this.pickFile(),
    })
    this.addCommand({
      id: 'entry-manual',
      name: t('cmd.entryManual'),
      callback: () => this.openEntryModal('manual'),
    })
    this.addCommand({
      id: 'entry-screenshot',
      name: t('cmd.entryScreenshot'),
      callback: () => this.openEntryModal('screenshot'),
    })
    // 设置不再是 Obsidian 原生设置里的一个页签：它搬进了主界面，
    // 改完一个开关切回账单就能看见效果，不用在两个窗口之间来回跳。
    this.restartInbox()

    // 「原始账单保留天数」不能只是个设置项：启动时清掉过期的 raw 分片。
    // 先恢复待审批次，待审的原始行不能删——用户还没审就补不回来了。
    this.pendingImports = await this.restoreImports()
    void this.pruneRawRecords()
  }

  override onunload(): void {
    /* 宿主不会替我们关弹窗：不禁用这两行，重载后旧日志窗还挂在页面上，
       里面是旧代码渲染的数字（2026-11-30 真机撞到）。 */
    closeTrackedModals()
    this.inbox?.stop()
    this.inbox = null
    if (this.inboxTimer !== null) window.clearTimeout(this.inboxTimer)
    this.inboxTimer = null
    this.filePicker?.remove()
    this.filePicker = null
  }

  /** 账本目录（相对 vault 根），跨桌面与移动端一致 */
  storeDir(): string {
    return storeDirOf(this.settings.dataRoot)
  }

  /** 收件箱与附件的实际路径：空串表示跟随数据容器 */
  inboxDir(): string {
    return inboxDirOf(this.settings.dataRoot)
  }

  attachmentDir(): string {
    return attachmentDirOf(this.settings.dataRoot)
  }

  /**
   * 改数据容器：先把整棵目录搬到新位置，逐份校验通过后才切指针。
   * 中途失败时旧目录和旧指针都原样保留——账本不能因为换目录而看起来空了。
   */
  async changeDataRoot(raw: string): Promise<{ ok: boolean; message: string }> {
    const next = normalizeDataRoot(raw)
    const from = this.settings.dataRoot
    if (next === from) return { ok: true, message: t('settings.data.sameDir') }
    /* 搬之前先停监听器：否则它可能一边读旧目录、文件一边被复制走。
       失败时按原设置重新监听，成功时下面切完指针再重启。 */
    this.inbox?.stop()
    this.inbox = null
    const result = await moveRoot(this.app.vault.adapter, from, next, () => undefined)
    if (!result.ok) {
      this.restartInbox()
      return { ok: false, message: result.message }
    }

    this.settings.dataRoot = next
    await this.saveSettings()

    await flattenStoreDir(this.app.vault.adapter, next)
    this.repo = new JsonlRepo(this.storeDir(), new ObsidianFilePort(this.app.vault.adapter))
    this.categoryCache = null
    this.restartInbox()
    for (const leaf of this.app.workspace.getLeavesOfType(SHELL_VIEW_TYPE)) {
      if (leaf.view instanceof ShellView) await leaf.view.refreshAll()
    }
    return { ok: true, message: result.message }
  }

  /**
   * 内置 + 自定义分类。
   *
   * 内置优先：用户即使从备份里导入了同 id 的记录，也不能覆盖内置分类的
   * 名称与层级——否则历史账目的分类会整体漂移。
   */
  allCategories(): Category[] {
    if (this.categoryCache !== null) return this.categoryCache
    const byId = new Map(
      BUILTIN_CATEGORIES.map((category) => [
        category.id,
        { ...category, name: categoryDisplayName(category) },
      ]),
    )
    for (const category of this.customCategories) {
      if (!byId.has(category.id)) byId.set(category.id, category)
    }
    this.categoryCache = [...byId.values()]
    return this.categoryCache
  }

  categoryById(id: string | undefined): Category | undefined {
    if (id === undefined || id === '') return undefined
    return this.allCategories().find((category) => category.id === id)
  }

  async loadCustomCategories(): Promise<void> {
    try {
      const stored = await this.repo.listCategories()
      this.customCategories = stored.filter((category) => !category.builtin && !category.hidden)
    } catch {
      this.customCategories = []
    }
    this.categoryCache = null
  }

  /** 分类增删后调用：重新加载并刷新界面 */
  async refreshCategories(): Promise<void> {
    await this.loadCustomCategories()
    await this.refreshViews()
  }

  backupDir(): string {
    return backupDirOf(this.settings.dataRoot)
  }

  /** 备份账本到库内 zip */
  async backupNow(): Promise<BackupResult> {
    return this.backupStore.create(this.storeDir(), this.backupDir())
  }

  /**
   * 从备份恢复。
   *
   * 覆盖当前 store 后必须重置仓库索引：不清的话，内存里的 id→分片、
   * 指纹集合还是恢复前的旧数据，读出来的账目会对不上。
   */
  async restoreBackup(zipBytes: Uint8Array): Promise<RestoreResult> {
    const result = await this.backupStore.restore(this.storeDir(), zipBytes)
    this.repo.reset()
    this.pendingImports = await this.restoreImports()
    await this.loadCustomCategories()
    await this.refreshViews()
    return result
  }

  /**
   * 清理超过 `keepRawDays` 的原始行。
   *
   * 只删 `raw/<batchId>.jsonl`：已入库账目、去重指纹、审核队列都不动。
   * 待审批次哪怕很旧也保留，否则用户还没审就补不回来了。
   */
  async pruneRawRecords(): Promise<void> {
    const days = this.settings.keepRawDays
    if (!Number.isFinite(days) || days <= 0) return

    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000
    const pending = new Set(this.pendingImports.map((item) => item.batch.id))
    const adapter = this.app.vault.adapter

    try {
      for (const batch of await this.repo.listBatches()) {
        if (pending.has(batch.id)) continue
        const created = Date.parse(batch.createdAt)
        if (Number.isNaN(created) || created >= cutoff) continue
        const path = `${this.storeDir()}/raw/${batch.id}.jsonl`
        if (await adapter.exists(path)) await adapter.remove(path)
      }
    } catch {
      /* 清理失败不影响启动 */
    }
  }

  // ============================================================
  // 导入
  // ============================================================

  /**
   * 从字节导入。测试与真机验证都走这里，不经过文件选择框。
   */
  async importFromBytes(fileName: string, bytes: Uint8Array): Promise<ImportResult> {
    const result = await importBytes({ fileName, bytes }, this.repo, {
      parsers: createDefaultParsers(),
    })
    this.lastImport = result
    await this.persistImport()
    return result
  }

  /**
   * 多文件合并导入。
   *
   * 为什么要合成**一个**批次：`matchTxns` 只做「同批次内 + 已入库」两段查重，
   * 分开导两次的话，两份重叠的导出（比如支付宝和微信都记了同一笔转账）
   * 互相看不见，会重复入账。合成一批后，跨文件重复能在批内自比对里抓到。
   *
   * 行号按 `ROW_BLOCK` 分段，避免两个文件的第 2 行撞成同一个 Txn.id。
   */
  async importFiles(
    files: { name: string; bytes: Uint8Array }[],
    choices?: Map<string, ImportChoice>,
  ): Promise<ImportResult> {
    if (files.length === 0) throw new Error(t('main.err.noFiles'))
    const first = files[0]!
    if (files.length === 1 && choices === undefined) {
      return this.importFromBytes(first.name, first.bytes)
    }

    const parsers = createDefaultParsers()
    const records: RawRecord[] = []
    const sourceOf = new Map<RawRecord, SourceId>()
    const warnings: string[] = []
    const failedRows: number[] = []

    for (let index = 0; index < files.length; index += 1) {
      const file = files[index]!
      const choice = choices?.get(file.name)
      const input = {
        fileName: file.name,
        bytes: file.bytes,
        ...(choice?.columns === undefined ? {} : { columnOverrides: choice.columns }),
      }
      const sniffed = sniffSource(input, parsers)
      // 用户在预览里手选了来源，就以他选的为准：通用解析器认错时这是唯一出口
      const forced = choice?.source
      const parser =
        forced === undefined ? sniffed.parser : (parsers.find((item) => item.id === forced) ?? sniffed.parser)
      if (parser === null) {
        warnings.push(t('main.warn.unknownSource', { file: file.name }))
        continue
      }

      const parsed = await parser.parse(input, 'pending')
      const base = index * ROW_BLOCK
      for (const raw of parsed.records) {
        const shifted: RawRecord = { ...raw, batchId: '', rowNo: base + raw.rowNo }
        records.push(shifted)
        sourceOf.set(shifted, parsed.source)
      }
      for (const row of parsed.failedRows) failedRows.push(base + row)
      for (const warning of parsed.warnings) {
        warnings.push(t('common.joinColon', { a: file.name, b: warning }))
      }
    }

    if (records.length === 0) {
      throw new Error(
        warnings.length > 0 ? warnings.join(t('common.listSep')) : t('main.err.noRecords'),
      )
    }

    const result = await importRecords(
      {
        source: (record) => sourceOf.get(record) ?? 'generic',
        fileName: t('main.fileCount', { n: files.length }),
        records,
        warnings,
        failedRows,
      },
      this.repo,
      { parsers },
    )
    this.lastImport = result
    await this.persistImport()
    return result
  }

  /** 审核队列落盘路径。不落盘的话，切个标签页或重载插件，995 笔审核结果就没了。 */
  private pendingPath(): string {
    return `${this.storeDir()}/last-import.json`
  }

  async persistImport(): Promise<void> {
    const path = this.pendingPath()
    try {
      if (this.pendingImports.length === 0) {
        if (await this.app.vault.adapter.exists(path)) await this.app.vault.adapter.remove(path)
        return
      }
      // v2：数组，多批共存；旧版本是单个 ImportResult，restore 里兼容
      await this.app.vault.adapter.write(
        path,
        JSON.stringify({ version: 2, batches: this.pendingImports }),
      )
    } catch {
      /* 落盘失败不影响当前会话 */
    }
  }

  /** 读回待审核批次；兼容旧版单对象格式 */
  async restoreImports(): Promise<ImportResult[]> {
    const path = this.pendingPath()
    try {
      if (!(await this.app.vault.adapter.exists(path))) return []
      const parsed = JSON.parse(await this.app.vault.adapter.read(path)) as unknown

      if (
        parsed !== null &&
        typeof parsed === 'object' &&
        Array.isArray((parsed as { batches?: unknown }).batches)
      ) {
        return ((parsed as { batches: unknown[] }).batches).filter(isImportResult)
      }
      if (isImportResult(parsed)) return [parsed]
      return []
    } catch {
      return []
    }
  }

  /** 兼容旧调用：只关心「最近一批」的代码继续用这个 */
  async restoreImport(): Promise<ImportResult | null> {
    const batches = await this.restoreImports()
    return batches[batches.length - 1] ?? null
  }

  /** 从待审队列里移除一批（提交或放弃时） */
  async removePendingImport(batchId: string): Promise<void> {
    this.pendingImports = this.pendingImports.filter((item) => item.batch.id !== batchId)
    await this.persistImport()
  }

  /** 打开系统文件选择框，导入后跳到审核页 */
  pickFile(): void {
    const input = createEl('input')
    input.type = 'file'
    input.accept = '.csv,.xlsx,.zip'
    input.multiple = true
    input.setCssProps({ display: 'none' })
    document.body.appendChild(input)
    // 用户取消系统选择框时 change 不触发；把 input 存下来，cancel 与插件
    // 卸载时都能清掉，避免 body 里攒一堆隐藏 input。
    this.filePicker = input
    input.addEventListener('cancel', () => {
      input.remove()
      if (this.filePicker === input) this.filePicker = null
    })

    input.addEventListener('change', () => {
      input.remove()
      if (this.filePicker === input) this.filePicker = null
      const files = Array.from(input.files ?? [])
      if (files.length === 0) return

      void (async () => {
        try {
          const payload: { name: string; bytes: Uint8Array }[] = []
          for (const file of files) {
            payload.push({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })
          }

          // 先预览再导：来源认错时用户能在这一步改，而不是等几百行失败
          new ImportPreviewModal(this.app, payload, (choices) => {
            void (async () => {
              try {
                const result = await this.importFiles(payload, choices)
                new Notice(t('main.notice.parsedPending', { n: result.stats.parsed }))
                await this.openReview()
              } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                new Notice(t('main.notice.importFail', { reason: message }))
              }
            })()
          }).open()
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          new Notice(t('main.notice.importFail', { reason: message }))
        }
      })()
    })

    input.click()
  }

  // ============================================================
  // 手动 / 截图录入
  // ============================================================

  openEntryModal(tab: 'manual' | 'screenshot'): void {
    new EntryModal(this.app, this, tab).open()
  }

  /**
   * 手动记一笔：直接入库。
   *
   * 手动录入不经过审核页——用户亲手敲的数字不需要再审一遍。
   * 但**重复判定照走**：同一笔重复记两次会被指纹拦住，实现见 core/manual/commit.ts。
   */
  async importManualEntry(input: ManualEntryInput): Promise<CommitResult> {
    const result = await importManualEntryCore(input, this.repo)
    if (result.added > 0) {
      await this.pairRefundsNow()
      await this.refreshViews()
      // 记完一笔就跳到账单列表：确认这笔真的写进去了，比停在弹窗上更有用
      await this.openBills()
    }
    return result
  }

  /**
   * 截图识别 → 走审核页。
   *
   * 不直接入库：OCR 会认错金额和商户，必须给用户一次过目的机会。
   *
   * 不再单独配置「视觉模型」：现在这类模型直接看图，同一个模型名既能认商户
   * 也能读截图。多一个设置项只会多一个配错的地方。
   */
  async importScreenshotImages(
    images: { mime: string; bytes: Uint8Array; name: string }[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<{ drafts: number; warnings: string[] }> {
    const port = await this.chatPort()
    if (port === null) throw new Error(t('main.err.noKey'))
    const model = await this.aiModelName()

    const visionImages: VisionImage[] = images.map((image) =>
      imageOfBytes(image.mime, image.bytes, image.name),
    )
    const recognized = await recognizeScreenshots(visionImages, {
      port,
      model,
      ...(onProgress === undefined ? {} : { onProgress }),
    })

    if (recognized.drafts.length === 0) {
      return { drafts: 0, warnings: recognized.warnings }
    }

    // 截图随账保存：每张有交易的图只存一次，同一张图识别出的多笔共用这份附件。
    // 存图失败不挡识别——账目比原图重要，用户至少还能入库。
    const attachmentsByImage = new Map<number, string[]>()
    const usedImages = new Set(
      recognized.drafts
        .map((draftItem) => draftItem.imageIndex)
        .filter((index): index is number => index !== undefined),
    )
    for (const index of usedImages) {
      const image = images[index]
      if (image === undefined) continue
      try {
        const path = await this.attachments.save({
          dir: this.attachmentDir(),
          date: new Date().toISOString().slice(0, 10),
          fileName: image.name,
          mime: image.mime,
          bytes: image.bytes,
        })
        attachmentsByImage.set(index, [path])
      } catch {
        recognized.warnings.push(t('main.warn.attachFail', { name: image.name }))
      }
    }

    const records = draftsToRecords(recognized.drafts, 1, attachmentsByImage)
    const result = await importRecords(
      {
        source: 'screenshot',
        fileName: t('main.fileScreenshots', { n: images.length }),
        records,
        warnings: recognized.warnings,
      },
      this.repo,
      { parsers: [] },
    )

    this.lastImport = result
    await this.persistImport()
    await this.openReview()
    return { drafts: recognized.drafts.length, warnings: recognized.warnings }
  }

  // ============================================================
  // 视图
  // ============================================================

  /**
   * 打开面板并切到某一页。
   *
   * 整个插件只有一个视图：以前 openBills 会新开一个标签页，现在只是把
   * 已经开着的外壳切到账单页；没开就先开外壳。
   */
  async openPane(pane: PaneId, opts: { refresh?: boolean } = {}): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(SHELL_VIEW_TYPE)
    const first = existing[0]
    if (first) {
      this.app.workspace.setActiveLeaf(first, { focus: true })
      const view = first.view
      if (view instanceof ShellView) view.go(pane, opts)
      return
    }
    const leaf = this.app.workspace.getLeaf('tab')
    await leaf.setViewState({ type: SHELL_VIEW_TYPE, active: true })
    void this.app.workspace.revealLeaf(leaf)
    const view = leaf.view
    if (view instanceof ShellView) view.go(pane, opts)
  }

  async openHome(): Promise<void> {
    await this.openPane('home')
  }

  async openReview(): Promise<void> {
    await this.openPane('review')
  }

  async openBills(): Promise<void> {
    await this.openPane('bills')
  }

  async openInsight(): Promise<void> {
    await this.openPane('insight')
  }

  async openChat(): Promise<void> {
    await this.openPane('chat')
  }

  async openSettingsPane(): Promise<void> {
    await this.openPane('settings')
  }

  /** 入库/清空后刷新正在看的那一页 */
  async refreshViews(): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType(SHELL_VIEW_TYPE)) {
      const view = leaf.view
      if (view instanceof ShellView) await view.refreshAll()
    }
  }

  /**
   * 切换界面语言：先按新偏好算出 locale，再把每个打开的外壳整副重建。
   *
   * 只 `refreshAll()` 不够——顶栏 tab、手机菜单、各页标题都是渲染时取词的，
   * 不重建会留下一半旧语言的按钮。
   */
  async applyLanguage(): Promise<void> {
    initLocale(this.settings.language, hostLanguageCode())
    // 分类名是渲染时从 allCategories() 现取的，缓存里还是旧语言，必须作废
    this.categoryCache = null
    for (const leaf of this.app.workspace.getLeavesOfType(SHELL_VIEW_TYPE)) {
      const view = leaf.view
      if (view instanceof ShellView) await view.rebuildForLocale()
    }
  }

  /**
   * 退款配对：把「退款」和它冲的那笔消费挂起来。
   *
   * 在每次入库后跑一遍。已经是配对的退款会跳过，重复跑只花一次全表读，
   * 不会反复写。
   */
  async pairRefundsNow(): Promise<number> {
    try {
      const entries = await this.repo.listEntries()
      return await applyRefundPairs(this.repo, pairRefunds(entries))
    } catch {
      // 配对是锦上添花，失败不能影响入库结果
      return 0
    }
  }

  /**
   * 读设置。
   *
   * 两道处理，顺序不能反：
   *   1. `migrateLegacyAi` 把旧版的「地址 + 密钥 + 模型」搬进新结构（只搬一次）；
   *   2. `normalizeSettings` 逐字段夹回合法值——data.json 是用户能手改的文件，
   *      也会被同步工具揉进半份旧值。以前这里是浅合并：少一个字段就是
   *      undefined，设置页读到 `s.aiCustomProtocol.toUpperCase()` 整页白屏。
   */
  async loadSettings(): Promise<void> {
    const stored = (await this.loadData()) as Record<string, unknown> | null
    const migrated = stored === null ? {} : migrateLegacyAi(stored)
    this.settings = normalizeSettings(migrated)
    this.settings.dataRoot = await resolveDataRoot(migrated.dataRoot, (path) => this.app.vault.adapter.exists(path))
    // 旧版「地址 + 密钥 + 模型」只迁一次：迁完立刻落盘，下次启动不再重复判断
    if (stored !== null && migrated !== stored) await this.saveSettings()
  }
  async saveSettings(): Promise<void> {
    await this.saveData(this.settings)
  }

  // ============================================================
  // 账单信箱
  // ============================================================

  /** 设置变更后重启监听（改了目录/开关时调用） */
  restartInbox(): void {
    this.inbox?.stop()
    this.inbox = null

    if (!this.settings.inboxEnabled) return

    this.inbox = new ObsidianInbox({
      app: this.app,
      getInboxDir: () => this.inboxDir(),
      onFile: (path, name, bytes) => this.enqueueInbox(name, bytes),
      onError: (message) => new Notice(t('main.notice.inbox', { message })),
    })
    this.inbox.start()
  }

  /** 设置页的「立即扫描」。自动导入关着时也能手动扫一次 */
  async scanInboxNow(): Promise<number> {
    if (this.inbox !== null) return this.inbox.scan()

    const scanner = new ObsidianInbox({
      app: this.app,
      getInboxDir: () => this.inboxDir(),
      onFile: (path, name, bytes) => this.enqueueInbox(name, bytes),
      onError: (message) => new Notice(t('main.notice.inbox', { message })),
    })
    scanner.start()
    const count = await scanner.scan()

    if (this.settings.inboxEnabled) {
      this.inbox = scanner
    } else {
      // 自动导入是关的：扫完就停，别在后台继续监听
      scanner.stop()
    }
    return count
  }

  /**
   * 信箱文件入队。
   *
   * 攒一小会儿再一起导：一次拖进三个文件时，分开导会让后一个覆盖前一个的
   * 审核队列，而且跨文件重复抓不到。返回的 Promise 在导入结束后才 resolve，
   * 监听器据此决定要不要把文件移进「已导入」。
   */
  private enqueueInbox(name: string, bytes: Uint8Array): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.inboxPending.set(name, { bytes, resolve, reject })
      if (this.inboxTimer !== null) window.clearTimeout(this.inboxTimer)
      this.inboxTimer = window.setTimeout(() => void this.flushInbox(), INBOX_BATCH_MS)
    })
  }

  private async flushInbox(): Promise<void> {
    this.inboxTimer = null
    const batch = [...this.inboxPending.entries()]
    this.inboxPending.clear()
    if (batch.length === 0) return

    try {
      const result = await this.importFiles(
        batch.map(([name, item]) => ({ name, bytes: item.bytes })),
      )

      if (this.settings.inboxAutoAi) {
        try {
          await this.runAiClassify()
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          // 「没有需要识别的商户」是正常情况（整批都自动分好类了），不要当失败弹提示
          if (!message.includes(t('main.err.noMerchants'))) {
            new Notice(t('main.notice.autoAiFail', { reason: message }))
          }
        }
      }

      new Notice(t('main.notice.inboxParsed', { n: result.stats.parsed }))
      await this.openReview()
      for (const [, item] of batch) item.resolve()
    } catch (error) {
      for (const [, item] of batch) item.reject(error)
    }
  }

  // ============================================================
  // AI 分类
  // ============================================================

  /** 分类结果缓存。同一商户问过一次就不再花钱 */
  private aiCachePath(): string {
    return `${this.storeDir()}/ai-cache.jsonl`
  }

  /** Only this plugin's explicitly configured provider may receive requests. */
  private currentAiSettings(): AiSettingsLike {
    return this.settings
  }

  aiConfigured(): boolean {
    return isAiConfigured(this.currentAiSettings())
  }

  aiModelLabel(): string {
    return resolveModel(this.currentAiSettings())
  }

  async aiModelName(): Promise<string> {
    return this.aiModelLabel()
  }

  async aiRuntimeFor(providerId?: string): Promise<AiRuntimeConfig> {
    return resolveAiRuntime(this.currentAiSettings(), providerId)
  }

  /** 没配好时返回 null，调用方据此提示用户去设置 */
  async chatPort(): Promise<ChatPort | null> {
    const settings = this.currentAiSettings()
    if (!isAiConfigured(settings)) return null
    return createAiChatPort(resolveAiRuntime(settings))
  }

  async loadAiCache(): Promise<AiSuggestion[]> {
    const path = this.aiCachePath()
    try {
      if (!(await this.app.vault.adapter.exists(path))) return []
      return parseSuggestionCache(await this.app.vault.adapter.read(path))
    } catch {
      // 缓存读不出来只是多花点钱，不能挡着导入
      return []
    }
  }

  /**
   * 落盘缓存。按 `flowType + merchantKey` 合并：新结果覆盖旧的同键记录，
   * 其余保留。这意味着商户改名、模型升级都不会让整份缓存作废。
   */
  async saveAiCache(fresh: AiSuggestion[]): Promise<void> {
    if (fresh.length === 0) return
    const path = this.aiCachePath()
    try {
      const merged = new Map<string, AiSuggestion>()
      for (const item of await this.loadAiCache()) {
        merged.set(suggestionKey(item.flowType, item.merchantKey), item)
      }
      for (const item of fresh) {
        merged.set(suggestionKey(item.flowType, item.merchantKey), item)
      }
      await this.app.vault.adapter.write(path, serializeSuggestions([...merged.values()]))
    } catch {
      /* 缓存写失败不影响本次结果 */
    }
  }

  /**
   * 跑一轮 AI 分类，结果直接落到 `lastImport` 的 txn / decision 上。
   *
   * 抛错交给调用方提示；返回 null 表示没有待审核数据或正在跑。
   */
  async runAiClassify(
    onProgress?: (done: number, total: number) => void,
    scope: 'unknown' | 'all' = 'unknown',
    target?: ImportResult,
  ): Promise<AiClassifyResult | null> {
    // 多批次共存时，AI 必须作用在「当前正在看的那一批」上，不能默认最新一批
    const result = target ?? this.lastImport
    if (!result) return null
    if (this.aiRunning) return null

    const port = await this.chatPort()
    if (port === null) {
      throw new Error(t('main.err.noKeyClassify'))
    }

    this.aiRunning = true
    try {
      // unknown：只问「商户未识别」的那批，省钱；
      // all：复核整批可录入的行，AI 与现有分类不一致时只标冲突、不覆盖
      const targets = new Set(
        result.decisions
          .filter(
            (decision) =>
              decision.action === 'accept' &&
              !decision.locked &&
              (scope === 'all' || decision.issueGroup === 'merchant_unknown'),
          )
          .map((decision) => decision.txnId),
      )
      const pool = result.txns.filter((txn) => targets.has(txn.id))
      if (pool.length === 0) throw new Error(t('main.err.noMerchants'))

      const cache = await this.loadAiCache()
      const outcome = await aiClassifyTxns(pool, {
        port,
        model: await this.aiModelName(),
        categories: this.allCategories(),
        cache,
        ...(onProgress === undefined ? {} : { onProgress }),
      })

      // 缓存命中的记录重写一遍也无害（值完全相同），省掉一次比对的复杂度
      await this.saveAiCache(outcome.suggestions)

      const applied = applySuggestions(result.txns, result.decisions, outcome.suggestions, {
        mode: scope === 'all' ? 'review' : 'unknown',
      })
      result.txns = applied.txns
      result.decisions = applied.decisions
      await this.persistImport()
      return outcome
    } finally {
      this.aiRunning = false
    }
  }

  // ============================================================
  // AI 对话
  // ============================================================

  /**
   * 基于当前账本问一句。
   *
   * 只把**统计摘要**发给模型，不发 995 行原文：token 省两个数量级，
   * 而且加减法由确定性代码先算好，模型改不了数字。
   *
   * 给了 `onDelta` 就走流式；通道不支持流式时 `askLedger` 会自动退回一次性全文。
   *
   * 返回的不只是回答：摘要一并带回去，对话面板要用它把 `chart` 代码块
   * 画成图。重算一遍太浪费——刚算好的这份就是最新的。
   */
  async askLedgerAi(
    question: string,
    history: LedgerTurn[] = [],
    onDelta?: (delta: string) => void,
  ): Promise<AskLedgerResult> {
    const port = await this.chatPort()
    if (port === null) throw new Error(t('main.err.noKeyChat'))

    const entries = await this.repo.listEntries()
    if (entries.length === 0) throw new Error(t('main.err.emptyLedger'))

    const categoryNames: Record<string, string> = {}
    for (const category of this.allCategories()) categoryNames[category.id] = category.name

    return askLedger(question, entries, {
      port,
      model: await this.aiModelName(),
      history,
      categoryNames,
      ...(onDelta === undefined ? {} : { onDelta }),
    })
  }

  /** 对话记录落盘路径。和审核队列、AI 缓存放在同一个 store 目录下。 */
  private chatSessionsPath(): string {
    return `${this.storeDir()}/chat-sessions.json`
  }

  async loadChatSessions(): Promise<ChatSession[]> {
    const path = this.chatSessionsPath()
    try {
      if (!(await this.app.vault.adapter.exists(path))) return []
      return parseChatSessions(await this.app.vault.adapter.read(path))
    } catch {
      // 读不出来就当没有历史：不能因为附属数据坏了让对话面板打不开
      return []
    }
  }

  async saveChatSessions(sessions: ChatSession[]): Promise<void> {
    const path = this.chatSessionsPath()
    try {
      const dir = this.storeDir()
      if (!(await this.app.vault.adapter.exists(dir))) {
        await this.app.vault.adapter.mkdir(dir)
      }
      await this.app.vault.adapter.write(path, serializeChatSessions(sessions))
    } catch {
      /* 会话保存失败不该打断对话本身 */
    }
  }
}
