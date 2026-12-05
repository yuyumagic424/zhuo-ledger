import { describe, expect, it } from 'vitest'

import { borrowAiFromReader, isUsableAiPatch, readerDataPath } from '../src/core/ai/share'
import { migrateLegacyAi } from '../src/core/ai/migrate'
import type { AiSettingsLike } from '../src/core/ai/providers'

describe('borrowAiFromReader：Reader 的配置 → 账单的 AI 字段', () => {
  it('自定义通道三件套翻过来，模型落到 override', () => {
    const patch = borrowAiFromReader({
      ai: {
        provider: 'custom',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-x',
        model: 'my-model',
        customProtocol: 'anthropic',
      },
    })
    expect(patch).not.toBeNull()
    expect(patch!.aiProvider).toBe('custom')
    expect(patch!.aiCustomEndpoint).toBe('https://api.example.com/v1')
    expect(patch!.aiCustomApiKey).toBe('sk-x')
    expect(patch!.aiModelOverrides?.custom).toBe('my-model')
    expect(patch!.aiCustomProtocol).toBe('anthropic')
  })

  it('注册表服务商：密钥按 id 搬，模型覆盖保留', () => {
    const patch = borrowAiFromReader({
      ai: { provider: 'deepseek', apiKeys: { deepseek: 'sk-r' }, modelOverrides: { deepseek: 'deepseek-chat' } },
    })
    expect(patch!.aiProvider).toBe('deepseek')
    expect(patch!.aiApiKeys?.deepseek).toBe('sk-r')
    expect(patch!.aiModelOverrides?.deepseek).toBe('deepseek-chat')
  })

  it('Reader 的 data.json 把设置包在 settings 里', () => {
    const patch = borrowAiFromReader({
      version: 1,
      settings: {
        ai: { provider: 'custom', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-real', model: 'deepseek-flash' },
      },
    })
    expect(patch!.aiCustomApiKey).toBe('sk-real')
    expect(patch!.aiModelOverrides?.custom).toBe('deepseek-flash')
  })

  it('空服务商 + 有地址：当自定义通道', () => {
    expect(borrowAiFromReader({ ai: { baseUrl: 'https://x.test/v1', apiKey: 'k' } })!.aiProvider).toBe('custom')
  })

  it('没填任何东西 / 结构不对：没有可借的', () => {
    expect(borrowAiFromReader({})).toBeNull()
    expect(borrowAiFromReader({ ai: {} })).toBeNull()
    expect(borrowAiFromReader(null)).toBeNull()
    expect(borrowAiFromReader('nope')).toBeNull()
  })

  it('选了服务商但没密钥：不借半成品', () => {
    expect(borrowAiFromReader({ ai: { provider: 'openai' } })).toBeNull()
  })

  it('Ollama 没密钥也借', () => {
    const patch = borrowAiFromReader({ ai: { provider: 'ollama', modelOverrides: { ollama: 'qwen3' } } })
    expect(patch).not.toBeNull()
    expect(isUsableAiPatch(patch!)).toBe(true)
  })
})

describe('readerDataPath：manifest.dir 有两种形态', () => {
  it('已是全路径：不重复拼 configDir/plugins', () => {
    expect(readerDataPath('.obsidian', '.obsidian/plugins/bz-reader')).toBe(
      '.obsidian/plugins/bz-reader/data.json',
    )
  })

  it('只是裸目录名：补前缀', () => {
    expect(readerDataPath('.obsidian', 'bz-reader')).toBe('.obsidian/plugins/bz-reader/data.json')
  })
})

describe('旧版账单 AI 设置迁移', () => {
  it('旧 DeepSeek 三件套落成服务商 + 密钥表 + 模型覆盖', () => {
    const next = migrateLegacyAi({
      aiEndpoint: 'https://api.deepseek.com',
      aiApiKey: 'sk-old',
      aiModel: 'deepseek-chat',
    })
    expect(next.aiProvider).toBe('deepseek')
    expect(next.aiApiKeys?.deepseek).toBe('sk-old')
    expect(next.aiModelOverrides?.deepseek).toBe('deepseek-chat')
    expect(next.aiEndpoint).toBeUndefined()
  })

  it('旧的非 DeepSeek 地址落成自定义通道', () => {
    const next = migrateLegacyAi({
      aiEndpoint: 'https://my-gateway.test/v1',
      aiApiKey: 'sk-gw',
      aiModel: 'gw-model',
    })
    expect(next.aiProvider).toBe('custom')
    expect(next.aiCustomEndpoint).toBe('https://my-gateway.test/v1')
    expect(next.aiCustomApiKey).toBe('sk-gw')
    expect(next.aiModelOverrides?.custom).toBe('gw-model')
  })

  it('已经选过服务商的不再迁移', () => {
    const next = migrateLegacyAi({ aiProvider: 'ollama', aiEndpoint: 'https://api.deepseek.com' })
    expect(next.aiProvider).toBe('ollama')
  })

  it('没有任何旧字段时不乱写服务商', () => {
    expect(migrateLegacyAi({}).aiProvider).toBeUndefined()
  })
})
