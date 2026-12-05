/**
 * 账单信箱监听层（IO）。
 *
 * 职责只有三件事：
 * 1. 监听库内收件箱目录的新文件 / 修改事件
 * 2. 等文件写完（大小与 mtime 稳定）再读字节
 * 3. 交给上层导入，成功后移进 `已导入/`
 *
 * 规则判断全在 `core/inbox/rules.ts`，这一层不做业务决策。
 *
 * 移动端限制：`adapter` 只能访问库内路径。所以收件箱必须是**库内普通文件夹**，
 * 不能是系统下载目录。桌面端同样按库内处理，保证两端行为一致。
 */

import { TFile, type App } from 'obsidian'

import {
  createInboxConfig,
  doneDirOf,
  donePathFor,
  isFileStable,
  isInboxCandidate,
} from '../core/inbox'
import type { FileObservation } from '../core/inbox'
import { t } from '../i18n/strings'

/** 事件到达后先等一会儿再读：复制/解压时 create 会先于写完触发 */
const FIRST_DELAY_MS = 700

/** 最多重试多少次（约 20 秒）。超过就放弃并提示，避免无限轮询 */
const MAX_ATTEMPTS = 28

/** 稳定判定窗口 */
const STABLE_MS = 500

export type InboxHandler = (path: string, fileName: string, bytes: Uint8Array) => Promise<void>

export interface ObsidianInboxOptions {
  app: App
  /** 每次事件都重新取，用户改了设置立刻生效 */
  getInboxDir: () => string
  onFile: InboxHandler
  /** 导入失败/文件读不出时的提示 */
  onError?: (message: string) => void
}

export class ObsidianInbox {
  private readonly app: App
  private readonly options: ObsidianInboxOptions
  private started = false
  private readonly timers = new Map<string, number>()
  private readonly observations = new Map<string, FileObservation>()
  private readonly attempts = new Map<string, number>()
  /** 本进程内已处理（成功或明确失败）的路径，防止同一文件反复触发 */
  private readonly settled = new Set<string>()
  private readonly listeners: { event: 'create' | 'modify' | 'delete'; handler: (file: unknown) => void }[] = []

  constructor(options: ObsidianInboxOptions) {
    this.options = options
    this.app = options.app
  }

  /** 收件箱目录（每次都从设置读，避免改了设置要重启插件） */
  private config(): ReturnType<typeof createInboxConfig> {
    return createInboxConfig({ inboxDir: this.options.getInboxDir() })
  }

  start(): void {
    if (this.started) return
    this.started = true

    const onCreate = (file: unknown): void => this.onEvent(file)
    const onModify = (file: unknown): void => this.onEvent(file)
    const onDelete = (file: unknown): void => this.onDelete(file)

    this.app.vault.on('create', onCreate)
    this.app.vault.on('modify', onModify)
    this.app.vault.on('delete', onDelete)
    this.listeners.push(
      { event: 'create', handler: onCreate },
      { event: 'modify', handler: onModify },
      { event: 'delete', handler: onDelete },
    )

    // 插件启动时先扫一遍：用户可能在 Obsidian 关着的时候把账单丢进去了
    void this.scan()
  }

  stop(): void {
    if (!this.started) return
    this.started = false

    for (const listener of this.listeners) {
      this.app.vault.off(listener.event, listener.handler)
    }
    this.listeners.length = 0

    for (const timer of this.timers.values()) window.clearTimeout(timer)
    this.timers.clear()
    this.observations.clear()
    this.attempts.clear()
  }

  /**
   * 存量扫描：处理插件启动/手动点击时已经在收件箱里的文件。
   *
   * 返回「排进队列的文件数」，不是「已导入数」——导入是异步的，
   * 设置页只需要给用户一个「有 / 没有」的反馈。
   */
  async scan(): Promise<number> {
    const config = this.config()
    try {
      if (!(await this.app.vault.adapter.exists(config.inboxDir))) return 0
      const listing = await this.app.vault.adapter.list(config.inboxDir)
      let count = 0
      for (const path of listing.files) {
        if (!isInboxCandidate(path, config)) continue
        if (this.settled.has(path)) continue
        this.schedule(path, 0)
        count += 1
      }
      return count
    } catch {
      /* 目录不存在或不可读：等 create 事件即可 */
      return 0
    }
  }

  private onDelete(file: unknown): void {
    if (!(file instanceof TFile)) return
    const path = file.path
    const timer = this.timers.get(path)
    if (timer !== undefined) window.clearTimeout(timer)
    this.timers.delete(path)
    this.observations.delete(path)
    this.attempts.delete(path)
  }

  private onEvent(file: unknown): void {
    if (!(file instanceof TFile)) return
    const config = this.config()
    const path = file.path
    if (!isInboxCandidate(path, config)) return
    if (this.settled.has(path)) return
    this.schedule(path, FIRST_DELAY_MS)
  }

  private schedule(path: string, delay: number): void {
    const existing = this.timers.get(path)
    if (existing !== undefined) window.clearTimeout(existing)

    const timer = window.setTimeout(() => {
      this.timers.delete(path)
      void this.tryHandle(path)
    }, delay)
    this.timers.set(path, timer)
  }

  /**
   * 读文件前的稳定性检查。
   *
   * 每个文件最多尝试 MAX_ATTEMPTS 次；超过后仍不稳定就放弃并提示，
   * 不要把用户的大文件读成半截。
   */
  private async tryHandle(path: string): Promise<void> {
    if (!this.started) return
    if (this.settled.has(path)) return

    const config = this.config()
    if (!isInboxCandidate(path, config)) return

    const adapter = this.app.vault.adapter
    let stat: FileObservation
    try {
      const info = await adapter.stat(path)
      if (info === null) return
      stat = { size: info.size, mtime: info.mtime }
    } catch {
      return
    }

    const attempt = (this.attempts.get(path) ?? 0) + 1
    this.attempts.set(path, attempt)

    const previous = this.observations.get(path)
    this.observations.set(path, stat)

    if (!isFileStable(previous, stat, Date.now(), STABLE_MS)) {
      if (attempt >= MAX_ATTEMPTS) {
        this.settled.add(path)
        this.options.onError?.(t('err.inbox.stuck', { path }))
        return
      }
      this.schedule(path, FIRST_DELAY_MS)
      return
    }

    await this.importOne(path, config)
  }

  private async importOne(path: string, config: ReturnType<typeof createInboxConfig>): Promise<void> {
    const adapter = this.app.vault.adapter

    let bytes: Uint8Array
    try {
      const buffer = await adapter.readBinary(path)
      bytes = new Uint8Array(buffer)
    } catch (error) {
      this.settled.add(path)
      this.options.onError?.(
        t('err.inbox.read', { path, reason: error instanceof Error ? error.message : String(error) }),
      )
      return
    }

    const name = path.slice(path.lastIndexOf('/') + 1)

    try {
      await this.options.onFile(path, name, bytes)
    } catch (error) {
      // 认不出格式之类：文件留在收件箱，用户可以自己移走或改设置
      this.settled.add(path)
      this.options.onError?.(
        t('err.inbox.import', { name, reason: error instanceof Error ? error.message : String(error) }),
      )
      return
    }

    this.settled.add(path)
    await this.moveToDone(path, config)
  }

  /** 成功导入后移入 `已导入/`，同名加序号，绝不覆盖 */
  private async moveToDone(path: string, config: ReturnType<typeof createInboxConfig>): Promise<void> {
    const adapter = this.app.vault.adapter
    const doneDir = doneDirOf(config)

    try {
      if (!(await adapter.exists(doneDir))) await adapter.mkdir(doneDir)

      const listing = await adapter.list(doneDir)
      const taken = new Set(listing.files.map((file) => file.replace(/\\/g, '/')))
      const target = donePathFor(path, config, taken)

      await adapter.rename(path, target)

      this.observations.delete(path)
      this.attempts.delete(path)
      // 新路径不应再被当成候选（在 done 子目录里，规则本身已经排除）
      this.settled.add(target)
    } catch (error) {
      this.options.onError?.(
        t('err.inbox.move', { reason: error instanceof Error ? error.message : String(error) }),
      )
    }
  }
}
