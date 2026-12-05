import { describe, expect, it } from 'vitest'

import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  type BzBillSettings,
} from '../src/ui/settings-schema'

/* ============================================================
 * 设置归一化（tests/settings-normalize.test.ts）
 *
 * data.json 是用户能手改的文件，也会被同步工具揉进半份旧值。
 * 以前 loadSettings 只做浅合并：少一个字段就是 undefined，设置页读到
 * `s.aiCustomProtocol.toUpperCase()` 直接白屏；目录写成 `C:\账单` 会让
 * 插件往库外写。这里钉住「坏值夹回默认、好值一个不动」。
 * ============================================================ */

const good: BzBillSettings = {
  ...DEFAULT_SETTINGS,
  language: 'en',
  defaultExportFormat: 'json',
  keepRawDays: 30,
  aiProvider: 'openai',
  aiApiKeys: { deepseek: 'sk-1' },
  aiCustomEndpoint: 'https://api.example.com/v1',
  aiCustomApiKey: 'sk-2',
  aiCustomProtocol: 'anthropic',
  inboxEnabled: false,
  inboxDir: 'my-inbox',
  licenseKey: 'BZB2.abc.def',
  licenseActivatedAt: 1700000000000,
}

describe('合法设置原样保留', () => {
  it('全字段合法时逐字段相等', () => {
    expect(normalizeSettings(good)).toEqual(good)
  })
})

describe('坏输入夹回默认', () => {
  it('null / 字符串 / 数组都当空设置', () => {
    for (const raw of [null, 'nope', 42, []]) {
      expect(normalizeSettings(raw)).toEqual(DEFAULT_SETTINGS)
    }
  })

  it('缺字段时用默认值补齐，不产生 undefined', () => {
    const out = normalizeSettings({ language: 'zh' })
    expect(out.language).toBe('zh')
    expect(out.inboxDir).toBe(DEFAULT_SETTINGS.inboxDir)
    expect(out.aiCustomProtocol).toBe(DEFAULT_SETTINGS.aiCustomProtocol)
  })

  it('枚举值不认识就回默认', () => {
    const out = normalizeSettings({ language: 'jp', defaultExportFormat: 'xlsx', aiCustomProtocol: 'grpc' })
    expect(out.language).toBe(DEFAULT_SETTINGS.language)
    expect(out.defaultExportFormat).toBe(DEFAULT_SETTINGS.defaultExportFormat)
    expect(out.aiCustomProtocol).toBe(DEFAULT_SETTINGS.aiCustomProtocol)
  })

  it('数字只收正整数且在范围内', () => {
    expect(normalizeSettings({ keepRawDays: -1 }).keepRawDays).toBe(DEFAULT_SETTINGS.keepRawDays)
    expect(normalizeSettings({ keepRawDays: 1.5 }).keepRawDays).toBe(DEFAULT_SETTINGS.keepRawDays)
    expect(normalizeSettings({ keepRawDays: 999999 }).keepRawDays).toBe(DEFAULT_SETTINGS.keepRawDays)
    expect(normalizeSettings({ keepRawDays: '30' }).keepRawDays).toBe(DEFAULT_SETTINGS.keepRawDays)
    expect(normalizeSettings({ keepRawDays: 0 }).keepRawDays).toBe(0)
  })

  it('库内相对目录：绝对路径 / 盘符 / .. / 空串一律回默认', () => {
    for (const bad of ['C:\\账单', '/tmp/x', '../out', '', '   ', 'a/../../b']) {
      expect(normalizeSettings({ inboxDir: bad }).inboxDir).toBe(DEFAULT_SETTINGS.inboxDir)
      expect(normalizeSettings({ attachmentDir: bad }).attachmentDir).toBe(DEFAULT_SETTINGS.attachmentDir)
    }
    expect(normalizeSettings({ inboxDir: '账单/信箱' }).inboxDir).toBe('账单/信箱')
  })

  it('数据容器：坏值回 ob-personal-finance，合法值原样保留', () => {
    expect(normalizeSettings({}).dataRoot).toBe('ob-personal-finance')
    expect(normalizeSettings({ dataRoot: '账单/数据' }).dataRoot).toBe('账单/数据')
    for (const bad of ['/', '../outside', '.hidden', 'C:\\账单', 'a//b']) {
      expect(normalizeSettings({ dataRoot: bad }).dataRoot).toBe('ob-personal-finance')
    }
  })

  it('旧版散在库根的目录名当作「跟随数据容器」', () => {
    expect(normalizeSettings({ inboxDir: 'bz-bill-inbox' }).inboxDir).toBe('')
    expect(normalizeSettings({ attachmentDir: 'bz-bill-attachments' }).attachmentDir).toBe('')
    /* 用户自己取的同名目录不在这里，别误伤——只有完整旧默认值才映射 */
    expect(normalizeSettings({ inboxDir: '收件箱' }).inboxDir).toBe('收件箱')
  })

  it('布尔字段只认 true / false', () => {
    const out = normalizeSettings({ inboxEnabled: 'yes', aiShareReader: 0, inboxAutoAi: null })
    expect(out.inboxEnabled).toBe(DEFAULT_SETTINGS.inboxEnabled)
    expect(out.aiShareReader).toBe(DEFAULT_SETTINGS.aiShareReader)
    expect(out.inboxAutoAi).toBe(DEFAULT_SETTINGS.inboxAutoAi)
  })

  it('键值表丢掉非字符串的项，不让脏值进请求头', () => {
    const out = normalizeSettings({
      aiApiKeys: { deepseek: 'sk-1', bad: 42, nil: null },
      aiModelOverrides: { deepseek: 'deepseek-chat', bad: {} },
      aiMaxTokensOverrides: { deepseek: 8192, bad: 'x', neg: -1, zero: 0 },
      aiThinkingOverrides: { deepseek: 'high', bad: 1 },
    })
    expect(out.aiApiKeys).toEqual({ deepseek: 'sk-1' })
    expect(out.aiModelOverrides).toEqual({ deepseek: 'deepseek-chat' })
    expect(out.aiMaxTokensOverrides).toEqual({ deepseek: 8192 })
    expect(out.aiThinkingOverrides).toEqual({ deepseek: 'high' })
  })

  it('激活码与时刻：只收字符串 / 有限数字', () => {
    const out = normalizeSettings({ licenseKey: 42, licenseActivatedAt: Number.NaN })
    expect(out.licenseKey).toBe('')
    expect(out.licenseActivatedAt).toBe(0)
    expect(normalizeSettings({ licenseKey: '  BZB2.x  ' }).licenseKey).toBe('BZB2.x')
  })

  it('停用标记只收对象，其余当没有', () => {
    expect(normalizeSettings({ revokedMark: 'x' }).revokedMark).toBeNull()
    expect(normalizeSettings({ revokedMark: { code: 'x' } }).revokedMark).toEqual({ code: 'x' })
  })

  it('日志已读版本：只收字符串，认不出的当没记过', () => {
    expect(normalizeSettings({ changelogSeenVersion: ' 0.0.3 ' }).changelogSeenVersion).toBe('0.0.3')
    expect(normalizeSettings({ changelogSeenVersion: 3 }).changelogSeenVersion).toBe('')
  })

  it('未知字段不进结果（不把远端脏字段带回来）', () => {
    const out = normalizeSettings({ ...good, evil: 'x' }) as unknown as Record<string, unknown>
    expect(out.evil).toBeUndefined()
  })
})

// ============================================================
// 版本划分新增的两个设置字段（rebase 后补）
// schema 是逐字段白名单：字段不在 normalizeSettings 里就会被静默丢掉，
// 规则配额的放行批次与发薪日都会永远回到默认值。
// ============================================================

describe('版本划分的字段不被归一化丢掉', () => {
  it('发薪日只收 1-31，坏值回 0', () => {
    expect(normalizeSettings({ payday: 10 }).payday).toBe(10)
    expect(normalizeSettings({ payday: 0 }).payday).toBe(0)
    for (const bad of [99, -1, 1.5, '10', null]) {
      expect(normalizeSettings({ payday: bad }).payday).toBe(0)
    }
  })

  it('规则放行批次只收字符串，不认识就回空串', () => {
    expect(normalizeSettings({ ruleOverflowBatchId: 'batch_b' }).ruleOverflowBatchId).toBe('batch_b')
    expect(normalizeSettings({ ruleOverflowBatchId: 42 }).ruleOverflowBatchId).toBe('')
  })

  it('两个字段都在 good 里，合法设置仍逐字段相等', () => {
    const full = { ...good, payday: 15, ruleOverflowBatchId: 'batch_x' }
    expect(normalizeSettings(full)).toEqual(full)
  })
})
