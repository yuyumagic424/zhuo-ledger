/**
 * 设置界面。
 *
 * 以前它挂在 Obsidian 原生的「设置 → 第三方插件 → bz bill」里：用户要在两个
 * 窗口之间来回跳，改完一个开关还得关掉设置窗才能看见效果。现在设置是主界面
 * 的第六个 pane，和账单、分析同一层，改完立刻能回去看。
 *
 * 控件仍然用 Obsidian 的 `Setting`：原生开关、原生下拉，配色跟着主题走。
 */

import { Notice, Setting } from 'obsidian'

import { accountDisplayName } from '../i18n/labels'
import { LOCALE_NAMES, t, type LanguagePref } from '../i18n/strings'
import {
  AI_PROVIDER_REGISTRY,
  getProviderDescriptor,
  isAiConfigured,
  providerKeyDescOf,
  providerKeyLabelOf,
  providerLabelOf,
  resolveModel,
  resolveProviderId,
  type AiSettingsLike,
} from '../core/ai/providers'
import { fetchProviderModels, testAiConnection } from '../platform/ai-service'
import { computeAccountBalance } from '../core/account/balance'
import { sha1Hex } from '../core/util/sha1'
import type { Category, Rule } from '../core/model/types'
import type BzBillPlugin from '../main'
import { AccountBalanceModal } from './account-balance-modal'
import { confirmAction } from './confirm-modal'
import { formatCents } from './format'
import { Pane, type ShellHost } from './pane'
import { ModelPickerModal } from './model-picker-modal'
import { normalizeDataRoot } from '../platform/data-paths'
import { folderLabel, pickFolder } from './folder-pick'
import { renderAboutBar as renderReaderAboutBar } from './about-strip'


/** 目录只给一个选择按钮：路径直接写在设置项的描述里，不给输入框。 */
function folderSetting(
  container: HTMLElement,
  plugin: BzBillPlugin,
  setting: Setting,
  current: string,
  apply: (dir: string) => Promise<void>,
): void {
  setting.addButton((btn) => {
    btn.setButtonText(t('settings.data.dir.btn'))
    btn.onClick(async () => {
      const picked = await pickFolder(plugin.app, current)
      if (picked === null) return
      await apply(picked)
      renderSettings(container, plugin)
    })
  })
}

/* 类型与默认值在 settings-schema（纯模块，不 import obsidian）：
   设置页与 loadSettings 共用同一份归一化，读坏 data.json 不会白屏。 */
import { DEFAULT_SETTINGS, normalizeSettings, type BzBillSettings } from './settings-schema'

const API_ENDPOINT_PLACEHOLDER = 'https://api.example.com/v1'

export { DEFAULT_SETTINGS, normalizeSettings }
export type { BzBillSettings }

/* ============================================================
 * 设置页主体：关于条 + 双栏分组卡片
 *
 * 版式照 bz Reader / bz Review 的内页设置：顶部一条「关于」，
 * 下面两列分组卡片，每张卡一个主题。控件仍用 Obsidian 原生 Setting，
 * 由下面的 CSS 把它映射成同一套行样式，不再另造一套交互。
 * ============================================================ */

function settingsGroup(
  parent: HTMLElement,
  title: string,
  english: string,
  step: number,
): HTMLElement {
  const card = parent.createEl('section', { cls: 'bzs-setgrp' })
  card.setAttr('data-en', english)
  const heading = card.createEl('h3', { text: title })
  // 两列各自成流后 CSS counter 会在每列重置（并排出现两个 01）；
  // 显式编号，移动端合回单列时也是连续序号
  heading.setAttr('data-step', String(step).padStart(2, '0'))
  return card
}

function renderAboutBar(page: HTMLElement, plugin: BzBillPlugin): void {
  renderReaderAboutBar(page, plugin)
}

export function renderSettings(container: HTMLElement, plugin: BzBillPlugin): void {
  container.empty()
  container.addClass('bz-settings')

  const page = container.createDiv({ cls: 'bzs-set-page' })
  page.createEl('h2', { cls: 'bzs-set-title', text: t('settings.title') })
  renderAboutBar(page, plugin)

  const grid = page.createDiv({ cls: 'bzs-set-grid' })

  const left = grid.createDiv({ cls: 'bzs-set-col' })
  const right = grid.createDiv({ cls: 'bzs-set-col' })

  const ai = settingsGroup(left, t('settings.section.ai'), 'AI', 1)
  renderAiSection(ai, plugin)

  // ── 通用 ──
  const general = settingsGroup(left, t('settings.section.general'), 'GENERAL', 2)
  new Setting(general)
    .setName(t('language.name'))
    .setDesc(t('language.desc'))
    .addDropdown((dropdown) => {
      dropdown.addOption('auto', t('language.auto'))
      dropdown.addOption('zh', LOCALE_NAMES.zh)
      dropdown.addOption('en', LOCALE_NAMES.en)
      dropdown.setValue(plugin.settings.language)
      dropdown.onChange(async (value) => {
        plugin.settings.language = value as LanguagePref
        await plugin.saveSettings()
        await plugin.applyLanguage()
      })
    })

  new Setting(general)
    .setName(t('settings.exportFormat.name'))
    .setDesc(t('settings.exportFormat.desc'))
    .addDropdown((dropdown) => {
      dropdown.addOption('markdown', t('settings.exportFormat.markdown'))
      dropdown.addOption('json', t('settings.exportFormat.json'))
      dropdown.addOption('csv', t('settings.exportFormat.csv'))
      dropdown.setValue(plugin.settings.defaultExportFormat)
      dropdown.onChange(async (value) => {
        plugin.settings.defaultExportFormat = value as BzBillSettings['defaultExportFormat']
        await plugin.saveSettings()
      })
    })

  new Setting(general)
    .setName(t('settings.payday.name'))
    .setDesc(t('settings.payday.desc'))
    .addText((text) => {
      text.inputEl.type = 'number'
      text.inputEl.min = '1'
      text.inputEl.max = '31'
      text
        .setPlaceholder(t('settings.payday.placeholder'))
        .setValue(plugin.settings.payday > 0 ? String(plugin.settings.payday) : '')
        .onChange(async (value) => {
          const day = Number(value)
          // 留空 = 让分析页自己猜；填了就越界归到 1–31
          plugin.settings.payday = Number.isFinite(day) && day >= 1 && day <= 31 ? Math.floor(day) : 0
          await plugin.saveSettings()
        })
    })

  new Setting(general)
    .setName(t('settings.keepRaw.name'))
    .setDesc(t('settings.keepRaw.desc'))
    .addText((text) => {
      text.inputEl.type = 'number'
      text.inputEl.min = '0'
      text
        .setPlaceholder('90')
        .setValue(String(plugin.settings.keepRawDays))
        .onChange(async (value) => {
          const days = Number(value)
          plugin.settings.keepRawDays = Number.isFinite(days) && days >= 0 ? Math.floor(days) : 90
          await plugin.saveSettings()
        })
    })

  // ── 账单信箱 ──
  const inbox = settingsGroup(left, t('settings.section.inbox'), 'INBOX', 3)
  new Setting(inbox)
    .setName(t('settings.inbox.enable.name'))
    .setDesc(t('settings.inbox.enable.desc', { path: plugin.inboxDir() }))
    .addToggle((toggle) => {
      toggle.setValue(plugin.settings.inboxEnabled).onChange(async (value) => {
        plugin.settings.inboxEnabled = value
        await plugin.saveSettings()
        plugin.restartInbox()
      })
    })

  new Setting(inbox)
    .setName(t('settings.inbox.autoAi.name'))
    .setDesc(t('settings.inbox.autoAi.desc'))
    .addToggle((toggle) => {
      toggle.setValue(plugin.settings.inboxAutoAi).onChange(async (value) => {
        plugin.settings.inboxAutoAi = value
        await plugin.saveSettings()
      })
    })

  new Setting(inbox)
    .setName(t('settings.inbox.scan.name'))
    .setDesc(t('settings.inbox.scan.desc'))
    .addButton((button) => {
      button.setButtonText(t('settings.inbox.scan.btn')).onClick(async () => {
        button.setDisabled(true)
        try {
          const count = await plugin.scanInboxNow()
          new Notice(count === 0 ? t('settings.inbox.scan.none') : t('settings.inbox.scan.done', { n: count }))
        } catch (error) {
          new Notice(
            t('settings.inbox.scan.fail', {
              reason: error instanceof Error ? error.message : String(error),
            }),
          )
        } finally {
          button.setDisabled(false)
        }
      })
    })

  // ── 数据 ──
  const data = settingsGroup(right, t('settings.section.data'), 'DATA', 5)
  folderSetting(
    container,
    plugin,
    new Setting(data).setName(t('settings.data.dir.name')).setDesc(folderLabel(plugin.settings.dataRoot)),
    plugin.settings.dataRoot,
    async (dir) => {
      const to = normalizeDataRoot(dir)
      const ok = await confirmAction(plugin.app, {
        title: t('settings.data.dir.confirmTitle'),
        body: t('settings.data.dir.confirmBody', { from: plugin.settings.dataRoot, to }),
        confirmLabel: t('settings.data.dir.btn'),
        danger: true,
        icon: 'folder',
      })
      if (!ok) return
      const moved = await plugin.changeDataRoot(to)
      new Notice(moved.message)
    },
  )

  new Setting(data)
    .setName(t('settings.data.backup.name'))
    .setDesc(t('settings.data.backup.desc', { path: plugin.backupDir() }))
    .addButton((btn) => {
      btn.setButtonText(t('settings.data.backup.btn')).onClick(async () => {
        btn.setDisabled(true)
        try {
          const result = await plugin.backupNow()
          new Notice(t('settings.data.backup.done', { path: result.path, size: (result.bytes / 1024).toFixed(1) }))
        } catch (error) {
          new Notice(
            t('settings.data.backup.fail', {
              reason: error instanceof Error ? error.message : String(error),
            }),
          )
        } finally {
          btn.setDisabled(false)
        }
      })
    })

  new Setting(data)
    .setName(t('settings.data.restore.name'))
    .setDesc(t('settings.data.restore.desc'))
    .addButton((btn) => {
      btn.setButtonText(t('settings.data.restore.btn')).onClick(() => {
        const input = createEl('input')
        input.type = 'file'
        input.accept = '.zip'
        input.addEventListener('change', () => {
          const file = input.files?.[0]
          if (file === undefined) return
          void (async () => {
            try {
              const bytes = new Uint8Array(await file.arrayBuffer())
              const createdAt = await plugin.backupStore.inspect(bytes)
              const ok = await confirmAction(plugin.app, {
                title: t('confirm.restore.title'),
                body: t('settings.data.restore.confirm', {
                  at: createdAt ?? t('settings.data.restore.unknownTime'),
                }),
                confirmLabel: t('confirm.restore.ok'),
                danger: true,
                icon: 'refresh',
              })
              if (!ok) return
              const result = await plugin.restoreBackup(bytes)
              const cleared =
                result.removed > 0 ? t('settings.data.restore.cleared', { n: result.removed }) : ''
              new Notice(t('settings.data.restore.done', { files: result.files, cleared }))
              renderSettings(container, plugin)
            } catch (error) {
              new Notice(
                t('settings.data.restore.fail', {
                  reason: error instanceof Error ? error.message : String(error),
                }),
              )
            }
          })()
        })
        input.click()
      })
    })

  const accountBox = data.createDiv({ cls: 'bz-account-list' })
  void renderAccounts(accountBox, container, plugin)

  const batchBox = data.createDiv({ cls: 'bz-batch-list' })
  void renderBatchHistory(batchBox, container, plugin)

  new Setting(data)
    .setName(t('settings.data.clear.name'))
    .setDesc(t('settings.data.clear.desc'))
    .addButton((button) => {
      button.buttonEl.addClass('mod-warning')
      button
        .setButtonText(t('settings.data.clear.btn'))
        .onClick(async () => {
          const entries = await plugin.repo.listEntries()
          if (entries.length === 0) return
          const ok = await confirmAction(plugin.app, {
            title: t('confirm.clear.title'),
            body: t('settings.data.clear.confirm', { n: entries.length }),
            confirmLabel: t('confirm.clear.ok'),
            danger: true,
            icon: 'trash',
          })
          if (!ok) return
          await plugin.repo.removeEntries(entries.map((entry) => entry.id))
          if (plugin.lastImport) {
            plugin.lastImport = null
            await plugin.persistImport()
          }
          new Notice(t('settings.data.clear.done', { n: entries.length }))
          renderSettings(container, plugin)
        })
    })

  // ── 分类规则 / 分类（通栏） ──
  const rules = settingsGroup(grid, t('settings.section.rules'), 'RULES', 6)
  rules.addClass('wide')
  rules.createDiv({ cls: 'bz-set-note', text: t('settings.rules.note') })
  void renderRules(rules, container, plugin)

  const categories = settingsGroup(grid, t('settings.section.categories'), 'CATEGORIES', 7)
  categories.addClass('wide')
  categories.createDiv({ cls: 'bz-set-note', text: t('settings.categories.note') })
  void renderCategories(categories, container, plugin)
}

/* ============================================================
 * AI 设置
 * ============================================================ */

function setProviderValue(
  plugin: BzBillPlugin,
  map: 'aiModelOverrides' | 'aiMaxTokensOverrides',
  providerId: string,
  raw: string,
): void {
  const target = plugin.settings[map] as Record<string, string | number>
  const value = raw.trim()
  if (value === '' || value === '0') delete target[providerId]
  else target[providerId] = map === 'aiMaxTokensOverrides' ? Number(value) : value
}

function secretRow(
  host: HTMLElement,
  name: string,
  desc: string,
  placeholder: string,
  initial: string,
  onCommit: (value: string) => Promise<void>,
  extra?: (setting: Setting) => void,
): void {
  const setting = new Setting(host).setName(name).setDesc(desc)
  setting.addText((text) => {
    text.inputEl.type = 'password'
    text.inputEl.autocomplete = 'off'
    text.setPlaceholder(placeholder).setValue(initial)
    text.onChange((value) => {
      void onCommit(value.trim())
    })
  })
  setting.addExtraButton((button) => {
    button.setIcon('eye').setTooltip(t('settings.ai.reveal'))
    button.onClick(() => {
      const input = setting.controlEl.querySelector('input')
      if (input !== null) input.type = input.type === 'password' ? 'text' : 'password'
    })
  })
  extra?.(setting)
}

function renderAiSection(host: HTMLElement, plugin: BzBillPlugin): void {
  const body = host.createDiv({ cls: 'bz-ai-settings' })

  const paint = (): void => {
    body.empty()
    const settings = plugin.settings as unknown as AiSettingsLike
    const providerId = resolveProviderId(plugin.settings.aiProvider)
    const descriptor = getProviderDescriptor(providerId)
    const ownReady = isAiConfigured(settings)

    const summary = body.createDiv({ cls: 'bz-ai-summary' })
    summary.createSpan({ cls: 'bz-ai-summary-provider', text: providerLabelOf(descriptor) })
    summary.createSpan({ cls: 'bz-ai-summary-model', text: resolveModel(settings) || '—' })
    summary.createSpan({
      cls: `bz-ai-summary-status${ownReady ? ' is-ok' : ' is-warn'}`,
      text: ownReady ? t('settings.ai.summary.ok') : t('settings.ai.summary.noKey'),
    })

    new Setting(body)
      .setName(t('settings.ai.provider.name'))
      .setDesc(t('settings.ai.provider.desc'))
      .addDropdown((dropdown) => {
        for (const provider of AI_PROVIDER_REGISTRY) {
          dropdown.addOption(provider.id, providerLabelOf(provider))
        }
        dropdown.setValue(providerId)
        dropdown.onChange(async (value) => {
          plugin.settings.aiProvider = value
          await plugin.saveSettings()

          paint()
        })
      })

    if (providerId === 'custom') {
      new Setting(body)
        .setName(t('settings.ai.customEndpoint.name'))
        .setDesc(t('settings.ai.customEndpoint.desc'))
        .addText((text) => {
          text.inputEl.type = 'url'
          text
            .setPlaceholder(API_ENDPOINT_PLACEHOLDER)
            .setValue(plugin.settings.aiCustomEndpoint)
            .onChange(async (value) => {
              plugin.settings.aiCustomEndpoint = value.trim().replace(/\/+$/, '')
              await plugin.saveSettings()
            })
        })

      new Setting(body)
        .setName(t('settings.ai.customProtocol.name'))
        .setDesc(t('settings.ai.customProtocol.desc'))
        .addDropdown((dropdown) => {
          dropdown.addOption('openai', t('settings.ai.customProtocol.openai'))
          dropdown.addOption('anthropic', t('settings.ai.customProtocol.anthropic'))
          dropdown.setValue(plugin.settings.aiCustomProtocol)
          dropdown.onChange(async (value) => {
            plugin.settings.aiCustomProtocol = value === 'anthropic' ? 'anthropic' : 'openai'
            await plugin.saveSettings()
          })
        })

      new Setting(body)
        .setName(t('settings.ai.customHeaders.name'))
        .setDesc(t('settings.ai.customHeaders.desc'))
        .addTextArea((area) => {
          area
            .setPlaceholder(t('settings.ai.customHeaders.placeholder'))
            .setValue(plugin.settings.aiCustomHeaders)
            .onChange(async (value) => {
              plugin.settings.aiCustomHeaders = value
              await plugin.saveSettings()
            })
          area.inputEl.rows = 2
        })
    }

    const needsKey = providerId !== 'ollama' && providerId !== 'lmstudio'
    const keyName =
      providerId === 'custom' ? t('settings.ai.customKey.name') : providerKeyLabelOf(descriptor)
    const keyDesc =
      providerId === 'custom' ? t('settings.ai.customKey.desc') : providerKeyDescOf(descriptor) ?? ''

    if (needsKey) {
      secretRow(
        body,
        keyName,
        keyDesc,
        t('settings.ai.pasteKey'),
        providerId === 'custom'
          ? plugin.settings.aiCustomApiKey
          : String(plugin.settings.aiApiKeys[providerId] ?? ''),
        async (value) => {
          if (providerId === 'custom') {
            plugin.settings.aiCustomApiKey = value
          } else if (value === '') {
            delete plugin.settings.aiApiKeys[providerId]
          } else {
            plugin.settings.aiApiKeys[providerId] = value
          }
          await plugin.saveSettings()

        },
        (setting) => {
          setting.addButton((button) => {
            button.setButtonText(t('settings.ai.test.btn')).onClick(async () => {
              button.setDisabled(true)
              button.setButtonText(t('settings.ai.test.running'))
              try {
                const config = await plugin.aiRuntimeFor(providerId)
                await testAiConnection(config)
                button.setButtonText(t('settings.ai.test.okShort'))
                new Notice(t('settings.ai.test.ok'))
              } catch (error) {
                button.setButtonText(t('settings.ai.test.failShort'))
                new Notice(
                  t('settings.ai.test.fail', {
                    reason: error instanceof Error ? error.message : String(error),
                  }),
                )
              } finally {
                button.setDisabled(false)
              }
            })
          })
        },
      )
    } else {
      body.createDiv({ cls: 'bz-set-note', text: t('settings.ai.local.noKey') })
    }

    const model = resolveModel(settings)
    new Setting(body)
      .setName(t('settings.ai.model.name'))
      .setDesc(t('settings.ai.model.desc'))
      .addText((text) => {
        text
          .setPlaceholder(descriptor.model || t('settings.ai.modelPlaceholder'))
          .setValue(model)
          .onChange(async (value) => {
            setProviderValue(plugin, 'aiModelOverrides', providerId, value)
            await plugin.saveSettings()
          })
      })
      .addButton((button) => {
        button.setButtonText(t('settings.ai.fetchModels'))
        button.onClick(async () => {
          button.setDisabled(true)
          button.setButtonText(t('settings.ai.fetching'))
          try {
            const config = await plugin.aiRuntimeFor(providerId)
            const models = await fetchProviderModels(config)
            new ModelPickerModal(plugin.app, {
              title: t('settings.ai.models.title', { provider: providerLabelOf(descriptor) }),
              current: model,
              models,
              onPick: (id) => {
                setProviderValue(plugin, 'aiModelOverrides', providerId, id)
                void plugin.saveSettings()
                paint()
              },
            }).open()
          } catch (error) {
            new Notice(
              t('settings.ai.models.fail', {
                reason: error instanceof Error ? error.message : String(error),
              }),
            )
          } finally {
            button.setDisabled(false)
            button.setButtonText(t('settings.ai.fetchModels'))
          }
        })
      })

    /* 最大输出 token 不再给用户调：按服务商 / 模型取官方最大档即可。
       旧的 aiMaxTokensOverrides 兼容读取仍留在 resolveMaxTokens 里，不删数据。 */

    /* 思考档位也不给用户调：各服务商的默认值已够用。
       旧的 aiThinkingOverrides 兼容读取仍留在 providers 里，不删数据。 */

    // 「共享 bz Reader」开关只从界面隐藏：默认关闭，借用逻辑保留，
    // 老配置里已经打开的人不受影响；以后要放回来就在这一处补一行 Setting。
  }

  paint()
}

export class SettingsPane extends Pane {
  constructor(plugin: BzBillPlugin, host: ShellHost, contentEl: HTMLElement) {
    super(plugin, host, contentEl)
  }

  override async onOpen(): Promise<void> {
    this.contentEl.addClass('bz-settings-pane')
    renderSettings(this.contentEl, this.plugin)
  }
}

/**
 * 最近的导入批次 + 撤销本批。
 *
 * 「可回滚」是三个卖点之一，之前只有「清空全部」；这里按 batchId 精确删掉
 * 某一次导入写入的账目，同时把它从待审队列里移除。
 */
async function renderBatchHistory(
  host: HTMLElement,
  page: HTMLElement,
  plugin: BzBillPlugin,
): Promise<void> {
  const batches = (await plugin.repo.listBatches()).slice(-8).reverse()
  if (!host.isConnected) return
  if (batches.length === 0) {
    host.createDiv({ cls: 'bz-set-note', text: t('settings.batches.empty') })
    return
  }

  host.createDiv({ cls: 'bz-set-note', text: t('settings.batches.hint') })

  for (const batch of batches) {
    if (!host.isConnected) return
    const entries = await plugin.repo.listEntries({ batchId: batch.id })
    const row = new Setting(host)
    row.setName(batch.fileName)
    row.setDesc(
      t('settings.batches.meta', {
        time: batch.createdAt.slice(0, 16).replace('T', ' '),
        parsed: batch.stats.parsed,
        stored: entries.length,
      }),
    )

    if (entries.length > 0) {
      row.addButton((btn) => {
        btn.buttonEl.addClass('mod-warning')
        btn
          .setButtonText(t('settings.batches.undo'))
          .onClick(async () => {
            const ok = await confirmAction(plugin.app, {
              title: t('confirm.undoBatch.title'),
              body: t('settings.batches.undoConfirm', { file: batch.fileName, n: entries.length }),
              confirmLabel: t('confirm.undoBatch.ok'),
              danger: true,
              icon: 'refresh',
            })
            if (!ok) return
            // 撤销整批：entries、原始行、待审 txn、批次记录、变更记录一起清掉。
            // 只删 entries 会把整份账单原文留在数据目录里，审核页也会留一批
            // 没有来源的待审数据。
            await plugin.repo.removeBatch(batch.id)
            await plugin.removePendingImport(batch.id)
            new Notice(t('settings.batches.undone', { n: entries.length }))
            await plugin.refreshViews()
            renderSettings(page, plugin)
          })
      })
    }
  }
}

const ACCOUNT_KIND_KEYS = {
  wallet: 'settings.account.kind.wallet',
  credit: 'settings.account.kind.credit',
  debit: 'settings.account.kind.debit',
  invest: 'settings.account.kind.invest',
  cash: 'settings.account.kind.cash',
  external: 'settings.account.kind.external',
} as const

function accountKindLabel(kind: string): string {
  const key = ACCOUNT_KIND_KEYS[kind as keyof typeof ACCOUNT_KIND_KEYS]
  return key ? t(key) : kind
}

/**
 * 账户列表：支付方式自动归档的结果。
 *
 * 只读展示，不做余额对账——清洗器的目标是「知道钱从哪出」，
 * 不是替用户维护账户余额。
 */
async function renderAccounts(
  host: HTMLElement,
  page: HTMLElement,
  plugin: BzBillPlugin,
): Promise<void> {
  const accounts = await plugin.repo.listAccounts()
  if (!host.isConnected) return
  if (accounts.length === 0) {
    host.createDiv({ cls: 'bz-set-note', text: t('settings.accounts.empty') })
    return
  }

  const entries = await plugin.repo.listEntries()
  const counts = new Map<string, number>()
  for (const entry of entries) {
    counts.set(entry.fromAccountId, (counts.get(entry.fromAccountId) ?? 0) + 1)
  }

  host.createDiv({
    cls: 'bz-set-note',
    text: t('settings.accounts.hint'),
  })

  for (const account of accounts) {
    if (!host.isConnected) return
    const row = host.createDiv({ cls: 'bz-account-row' })
    const main = row.createDiv({ cls: 'bz-account-main' })
    main.createSpan({ cls: 'bz-account-name', text: accountDisplayName(account) })

    const balance = computeAccountBalance(entries, account)
    const meta = t('settings.accounts.meta', {
      kind: accountKindLabel(account.kind),
      n: counts.get(account.id) ?? 0,
    })
    main.createSpan({
      cls: 'bz-account-meta',
      text:
        balance === null
          ? meta
          : t('settings.accounts.balanceMeta', {
              meta,
              amount: formatCents(balance.currentCents),
              date: account.balanceAsOf ?? '',
            }),
    })

    const buttonEl = row.createEl('button', {
      cls: 'bz-btn bz-btn-sm bz-btn-quiet',
      text: t(
        account.balanceAsOf === undefined
          ? 'settings.accounts.reconcile'
          : 'settings.accounts.reconcileAgain',
      ),
    })
    buttonEl.type = 'button'
    buttonEl.addEventListener('click', () => {
      new AccountBalanceModal(plugin.app, plugin, account, () => renderSettings(page, plugin)).open()
    })
  }
}

/** 规则动作的中文名 */
function ruleActionLabel(action: Rule['action']): string {
  if (action === 'drop') return t('settings.rules.action.drop')
  if (action === 'mark_transfer') return t('settings.rules.action.transfer')
  return t('settings.rules.action.categorize')
}

/** 分类下拉的平铺选项：一级 + 缩进的二级 */
function flatCategoryOptions(plugin: BzBillPlugin): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = []
  for (const top of plugin.allCategories().filter((category) => category.parentId === undefined)) {
    out.push({ value: top.id, label: top.name })
    for (const child of plugin.allCategories().filter((category) => category.parentId === top.id)) {
      out.push({ value: child.id, label: `  ${child.name}` })
    }
  }
  return out
}

/** 核对时刻：本地时区的「YYYY-MM-DD HH:mm」，不显示秒 */
async function renderRules(
  host: HTMLElement,
  page: HTMLElement,
  plugin: BzBillPlugin,
): Promise<void> {
  const rules = (await plugin.repo.listRules()).sort((a, b) => b.priority - a.priority)
  if (!host.isConnected) return

  if (rules.length === 0) {
    host.createDiv({
      cls: 'bz-set-note',
      text: t('settings.rules.empty'),
    })
    return
  }

  const options = flatCategoryOptions(plugin)
  for (const rule of rules) {
    if (!host.isConnected) return
    const row = new Setting(host)
    row.setName(ruleScopeText(rule))

    const categoryName = plugin.categoryById(rule.categoryId)?.name
    row.setDesc(
      `${ruleActionLabel(rule.action)}${categoryName === undefined ? '' : ` → ${categoryName}`}` +
        (rule.enabled ? '' : ` · ${t('settings.rules.disabled')}`),
    )

    if (rule.action === 'categorize') {
      row.addDropdown((dropdown) => {
        dropdown.addOption('', t('settings.rules.noCategory'))
        for (const option of options) dropdown.addOption(option.value, option.label)
        dropdown.setValue(rule.categoryId ?? '')
        dropdown.onChange(async (value) => {
          await plugin.repo.putRule({
            ...rule,
            categoryId: value === '' ? undefined : value,
            subCategoryId: undefined,
          })
          renderSettings(page, plugin)
        })
      })
    }

    row.addToggle((toggle) => {
      toggle.setValue(rule.enabled).onChange(async (value) => {
        await plugin.repo.putRule({ ...rule, enabled: value })
        renderSettings(page, plugin)
      })
    })

    row.addButton((btn) => {
      btn.buttonEl.addClass('mod-warning')
      btn
        .setButtonText(t('common.delete'))
        .onClick(async () => {
          const ok = await confirmAction(plugin.app, {
            title: t('confirm.ruleDelete.title'),
            body: t('settings.rules.deleteConfirm', { scope: ruleScopeText(rule) }),
            confirmLabel: t('common.delete'),
            danger: true,
            icon: 'trash',
          })
          if (!ok) return
          await plugin.repo.deleteRule(rule.id)
          renderSettings(page, plugin)
        })
    })
  }
}

/**
 * 分类管理：内置只读，自定义可增可删。
 *
 * 删除用 hidden=true 而不是真删：历史账目里的 categoryId 还指着它，
 * 真删了那些账目就会显示成一串 ID。
 */
async function renderCategories(
  host: HTMLElement,
  page: HTMLElement,
  plugin: BzBillPlugin,
): Promise<void> {
  const all = plugin.allCategories()
  const custom = all.filter((category) => !category.builtin)
  if (!host.isConnected) return

  host.createDiv({
    cls: 'bz-set-note',
    text: t('settings.categories.count', { builtin: all.length - custom.length, custom: custom.length }),
  })

  for (const category of custom) {
    if (!host.isConnected) return
    const row = new Setting(host)
    row.setName(category.name)
    row.setDesc(
      `${t(category.parentId === undefined ? 'settings.categories.level.top' : 'settings.categories.level.sub')} · ${t(
        category.kind === 'expense'
          ? 'settings.categories.kind.expense'
          : category.kind === 'income'
            ? 'settings.categories.kind.income'
            : 'settings.categories.kind.transfer',
      )}`,
    )
    row.addButton((btn) => {
      btn.buttonEl.addClass('mod-warning')
      btn
        .setButtonText(t('common.delete'))
        .onClick(async () => {
          const ok = await confirmAction(plugin.app, {
            title: t('confirm.categoryHide.title'),
            body: t('settings.categories.hideConfirm', { name: category.name }),
            confirmLabel: t('confirm.categoryHide.ok'),
            danger: true,
            icon: 'trash',
          })
          if (!ok) return
          await plugin.repo.putCategories([{ ...category, hidden: true }])
          await plugin.refreshCategories()
          renderSettings(page, plugin)
        })
    })
  }

  const form = host.createDiv({ cls: 'bz-cat-form' })
  const nameInput = form.createEl('input', {
    cls: 'bz-input',
    type: 'text',
    placeholder: t('settings.categories.placeholder'),
  })

  const parentSelect = form.createEl('select', { cls: 'bz-input' })
  const topOption = parentSelect.createEl('option', { text: t('settings.categories.asTop') })
  topOption.value = ''
  for (const top of all.filter(
    (category) => category.parentId === undefined && category.kind !== 'transfer',
  )) {
    const option = parentSelect.createEl('option', { text: top.name })
    option.value = top.id
  }

  const add = form.createEl('button', { cls: 'bz-btn bz-btn-ink', text: t('settings.categories.add') })
  add.type = 'button'
  add.addEventListener('click', () => {
    const name = nameInput.value.trim()
    if (name === '') {
      new Notice(t('settings.categories.needName'))
      return
    }

    const parentId = parentSelect.value
    const parent = plugin.categoryById(parentId)
    const category: Category = {
      id: `cat_user_${sha1Hex(`${name}\u0000${parentId}`).slice(0, 8)}`,
      name,
      kind: parent?.kind ?? 'expense',
      builtin: false,
      hidden: false,
      order: 100,
    }
    if (parentId !== '') category.parentId = parentId

    void (async () => {
      await plugin.repo.putCategories([category])
      await plugin.refreshCategories()
      renderSettings(page, plugin)
    })()
  })
}

/** 规则作用域的可读文本；金额规则没有 value 字段 */
function ruleScopeText(rule: Rule): string {
  const scope = rule.scope
  if (scope.type === 'amount') {
    const min =
      scope.minCents === undefined
        ? ''
        : t('common.amountYuan', { amount: (scope.minCents / 100).toFixed(2) })
    const max =
      scope.maxCents === undefined
        ? ''
        : t('common.amountYuan', { amount: (scope.maxCents / 100).toFixed(2) })
    return t('settings.rules.scope.amount', { min, max })
  }
  const type = t(
    scope.type === 'merchant'
      ? 'settings.rules.scope.merchant'
      : scope.type === 'keyword'
        ? 'settings.rules.scope.keyword'
        : 'settings.rules.scope.regex',
  )
  return t('settings.rules.scope.text', { type, value: scope.value })
}
