/**
 * 设置的形状与归一化（纯模块，不 import obsidian）。
 *
 * data.json 是用户能手改的文件，也会被同步工具揉进半份旧值。读回来一律过
 * 这里：坏值夹回默认、未知字段丢掉、库内目录只收相对路径。
 */

import type { LanguagePref } from '../i18n/strings'
import {
  DEFAULT_DATA_ROOT,
  isScatteredLegacyDir,
  normalizeDataRoot,
} from '../platform/data-paths'

export interface BzBillSettings {
  /** 界面语言：跟随 Obsidian，或手动指定中/英 */
  language: LanguagePref
  defaultExportFormat: 'markdown' | 'json' | 'csv'
  keepRawDays: number
  /** 发薪日（1-31）；0 = 不设，让分析页自己从收入记录里猜 */
  payday: number
  /** 已经放行过规则配额的批次（空串 = 从没放行过）；见 core/classify/quota */
  ruleOverflowBatchId: string
  /** 当前 AI 服务商（注册表 id；空串 = 用户主动关掉） */
  aiProvider: string
  /** 各服务商密钥（键 = 注册表 id；DeepSeek 兼容旧的 aiApiKey） */
  aiApiKeys: Record<string, string>
  /** 自定义（OpenAI 兼容 / Anthropic）地址与密钥 */
  aiCustomEndpoint: string
  aiCustomApiKey: string
  aiCustomProtocol: 'openai' | 'anthropic'
  /** 自定义网关要求的附加请求头，一行一个 `Header: value` */
  aiCustomHeaders: string
  /** 按服务商存的模型与最大输出覆盖 */
  aiModelOverrides: Record<string, string>
  aiMaxTokensOverrides: Record<string, number>
  aiThinkingOverrides: Record<string, string>
  /** 自己没配好时借用 bz Reader 的那一份（只读） */
  aiShareReader: boolean
  /**
   * 数据容器（库内相对路径，默认 `bz-bill`）。storage / backup / inbox /
   * attachments 都由插件在这个目录里分配，不再散在库根。
   */
  dataRoot: string
  /** 账单信箱：监听库内文件夹，落进去自动导入；空串 = 跟随数据容器 */
  inboxEnabled: boolean
  inboxDir: string
  /** 信箱导入后自动跑一轮 AI 认商户（会花 token） */
  inboxAutoAi: boolean
  /** 截图/收据附件的库内目录；空串 = 跟随数据容器 */
  attachmentDir: string
  /** 已激活的码原文（data.json 是真相；localStorage 只是兜底） */
  licenseKey: string
  /** 激活时刻（毫秒，0 = 没激活过） */
  licenseActivatedAt: number
  /** 停用名单的本地标记（码 / 版本 / 核对时刻）；形状由 license/revoked 解释 */
  revokedMark: unknown
  /**
   * 这台机器看过哪一版更新日志（空串 = 没记过）。
   *
   * 存 data.json 而不是业务数据：这是「这台设备看过没有」，不随库同步——
   * 电脑上看过之后手机上不该就不弹了。
   */
  changelogSeenVersion: string
}

export const DEFAULT_SETTINGS: BzBillSettings = {
  language: 'auto',
  defaultExportFormat: 'markdown',
  keepRawDays: 90,
  payday: 0,
  ruleOverflowBatchId: '',
  aiProvider: 'deepseek',
  aiApiKeys: {},
  aiCustomEndpoint: '',
  aiCustomApiKey: '',
  aiCustomProtocol: 'openai',
  aiCustomHeaders: '',
  aiModelOverrides: {},
  aiMaxTokensOverrides: {},
  aiThinkingOverrides: {},
  aiShareReader: false,
  dataRoot: DEFAULT_DATA_ROOT,
  inboxEnabled: true,
  inboxDir: '',
  inboxAutoAi: true,
  attachmentDir: '',
  licenseKey: '',
  licenseActivatedAt: 0,
  revokedMark: null,
  changelogSeenVersion: '',
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value.trim() : fallback
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback
}

/** 保留的原始天数：0 表示不保留；上限 10 年，超出当坏值 */
const MAX_KEEP_DAYS = 3650

function keepDays(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return DEFAULT_SETTINGS.keepRawDays
  if (value < 0 || value > MAX_KEEP_DAYS) return DEFAULT_SETTINGS.keepRawDays
  return value
}

/** 发薪日：1-31，0 = 自动推测；坏值回 0，别让分析页拿 99 去猜 */
function paydayOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return 0
  return value >= 1 && value <= 31 ? value : 0
}

/**
 * 库内目录：只收相对路径。
 *
 * 绝对路径（`C:\账单`、`/tmp/x`）会让插件往库外写；`..` 能爬出去。空串也回默认，
 * 否则监听根目录、把整库都当信箱。
 */
function vaultDir(value: unknown, fallback: string): string {
  const text = str(value, '')
  if (text === '') return fallback
  if (text.startsWith('/') || text.startsWith('\\')) return fallback
  if (/^[A-Za-z]:/.test(text)) return fallback
  const parts = text.split('/')
  if (parts.some((part) => part === '..' || part === '')) return fallback
  return text
}

/**
 * 旧版默认目录名（bz-bill-inbox / bz-bill-attachments）等价于「跟随容器」；
 * 老用户从 data.json 读回来不会继续把文件散在库根。
 */
function followRootDir(value: unknown): string {
  const text = str(value, '')
  return isScatteredLegacyDir(text) ? '' : vaultDir(text, '')
}

/** 键值表：只留字符串值，空键丢掉 */
function stringMap(value: unknown): Record<string, string> {
  if (!isObject(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (key.trim() === '' || typeof item !== 'string') continue
    out[key] = item
  }
  return out
}

/** token 上限表：只留正整数值 */
function countMap(value: unknown): Record<string, number> {
  if (!isObject(value)) return {}
  const out: Record<string, number> = {}
  for (const [key, item] of Object.entries(value)) {
    if (key.trim() === '' || typeof item !== 'number') continue
    if (!Number.isInteger(item) || item <= 0) continue
    out[key] = item
  }
  return out
}

/**
 * 把 data.json 读回来的东西夹成一份可用设置。
 *
 * 逐字段校验而不是浅合并：少一个字段就是 undefined，设置页读到
 * `s.aiCustomProtocol.toUpperCase()` 会整页白屏；类型错了（数字存成字符串）
 * 不会白屏，但会让「保留 90 天」变成 NaN 天，静默删数据。
 */
export function normalizeSettings(raw: unknown): BzBillSettings {
  const d = isObject(raw) ? raw : {}
  return {
    language: oneOf(d.language, ['auto', 'zh', 'en'] as const, DEFAULT_SETTINGS.language),
    defaultExportFormat: oneOf(
      d.defaultExportFormat,
      ['markdown', 'json', 'csv'] as const,
      DEFAULT_SETTINGS.defaultExportFormat,
    ),
    keepRawDays: keepDays(d.keepRawDays),
    payday: paydayOf(d.payday),
    ruleOverflowBatchId: str(d.ruleOverflowBatchId, ''),
    /* provider 允许空串（用户主动关掉 AI），非字符串才回默认 */
    aiProvider: typeof d.aiProvider === 'string' ? d.aiProvider.trim() : DEFAULT_SETTINGS.aiProvider,
    aiApiKeys: stringMap(d.aiApiKeys),
    aiCustomEndpoint: str(d.aiCustomEndpoint, DEFAULT_SETTINGS.aiCustomEndpoint),
    aiCustomApiKey: str(d.aiCustomApiKey, DEFAULT_SETTINGS.aiCustomApiKey),
    aiCustomProtocol: oneOf(
      d.aiCustomProtocol,
      ['openai', 'anthropic'] as const,
      DEFAULT_SETTINGS.aiCustomProtocol,
    ),
    aiCustomHeaders: str(d.aiCustomHeaders, DEFAULT_SETTINGS.aiCustomHeaders),
    aiModelOverrides: stringMap(d.aiModelOverrides),
    aiMaxTokensOverrides: countMap(d.aiMaxTokensOverrides),
    aiThinkingOverrides: stringMap(d.aiThinkingOverrides),
    aiShareReader: bool(d.aiShareReader, DEFAULT_SETTINGS.aiShareReader),
    dataRoot: normalizeDataRoot(typeof d.dataRoot === 'string' ? d.dataRoot : ''),
    inboxEnabled: bool(d.inboxEnabled, DEFAULT_SETTINGS.inboxEnabled),
    inboxDir: followRootDir(d.inboxDir),
    inboxAutoAi: bool(d.inboxAutoAi, DEFAULT_SETTINGS.inboxAutoAi),
    attachmentDir: followRootDir(d.attachmentDir),
    licenseKey: str(d.licenseKey, ''),
    licenseActivatedAt:
      typeof d.licenseActivatedAt === 'number' && Number.isFinite(d.licenseActivatedAt)
        ? d.licenseActivatedAt
        : 0,
    revokedMark: isObject(d.revokedMark) ? d.revokedMark : null,
    changelogSeenVersion: str(d.changelogSeenVersion, ''),
  }
}
