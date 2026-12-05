import { describe, expect, it } from 'vitest'

import {
  DEFAULT_AI_PROVIDER,
  DEFAULT_AI_MODEL,
  getProviderDescriptor,
  isAiConfigured,
  maxOutputCapOf,
  resolveApiKey,
  resolveEndpoint,
  resolveMaxTokens,
  resolveModel,
  resolveProtocol,
  resolveProviderId,
  resolveThinkingBody,
  thinkingLevelsOf,
} from '../src/core/ai/providers'

describe('服务商 id', () => {
  it('字段缺失时用缺省服务商', () => {
    expect(resolveProviderId(undefined)).toBe(DEFAULT_AI_PROVIDER)
    expect(DEFAULT_AI_PROVIDER).toBe('deepseek')
  })

  it('空串是用户主动关掉，不兜底成缺省服务商', () => {
    expect(resolveProviderId('')).toBe('')
    expect(resolveProviderId('   ')).toBe('')
  })

  it('未登记的 id 回退缺省服务商描述', () => {
    expect(getProviderDescriptor('not-a-provider').id).toBe(DEFAULT_AI_PROVIDER)
  })
})

describe('模型与端点解析', () => {
  it('没填模型时 DeepSeek 用插件默认模型', () => {
    expect(resolveModel({ aiProvider: 'deepseek' })).toBe(DEFAULT_AI_MODEL)
    expect(DEFAULT_AI_MODEL).toBe('deepseek-flash')
  })

  it('per-provider 模型覆盖优先于注册表默认', () => {
    const settings = {
      aiProvider: 'deepseek',
      aiModelOverrides: { deepseek: 'deepseek-v4-pro' },
    }
    expect(resolveModel(settings)).toBe('deepseek-v4-pro')
  })

  it('自定义没填模型时保持空串，交给用户填', () => {
    expect(resolveModel({ aiProvider: 'custom', aiCustomEndpoint: 'https://x.test/v1' })).toBe('')
  })

  it('自定义端点与协议读自己的两个键', () => {
    const settings = {
      aiProvider: 'custom',
      aiCustomEndpoint: 'https://x.test/v1',
      aiCustomProtocol: 'anthropic',
    }
    expect(resolveEndpoint(settings)).toBe('https://x.test/v1')
    expect(resolveProtocol(settings)).toBe('anthropic')
  })

  it('自定义协议只认 anthropic，其余一律 OpenAI 兼容', () => {
    expect(resolveProtocol({ aiProvider: 'custom', aiCustomProtocol: 'openai' })).toBe('openai')
    expect(resolveProtocol({ aiProvider: 'custom', aiCustomProtocol: '' })).toBe('openai')
    expect(resolveProtocol({ aiProvider: 'anthropic' })).toBe('anthropic')
  })
})

describe('密钥', () => {
  it('新密钥表优先，旧 DeepSeek 单键兜底', () => {
    expect(resolveApiKey({ aiProvider: 'deepseek', aiApiKeys: { deepseek: 'new' }, aiApiKey: 'old' })).toBe(
      'new',
    )
    expect(resolveApiKey({ aiProvider: 'deepseek', aiApiKey: 'old' })).toBe('old')
  })

  it('本地服务不需要密钥也算配置好', () => {
    expect(isAiConfigured({ aiProvider: 'ollama' })).toBe(true)
    expect(isAiConfigured({ aiProvider: 'lmstudio' })).toBe(true)
  })

  it('云端缺密钥、自定义缺地址或密钥都算没配好', () => {
    expect(isAiConfigured({ aiProvider: 'deepseek' })).toBe(false)
    expect(isAiConfigured({ aiProvider: 'custom', aiCustomEndpoint: 'https://x.test' })).toBe(false)
    expect(
      isAiConfigured({ aiProvider: 'custom', aiCustomEndpoint: 'https://x.test', aiCustomApiKey: 'k' }),
    ).toBe(true)
  })

  it('关掉 AI（空服务商）不算配置好', () => {
    expect(isAiConfigured({ aiProvider: '' })).toBe(false)
  })
})

describe('最大输出 token', () => {
  it('未填覆盖时按当前模型查官方档位', () => {
    expect(resolveMaxTokens({ aiProvider: 'deepseek' }, 'deepseek-flash')).toBe(393216)
    expect(resolveMaxTokens({ aiProvider: 'zhipu' }, 'glm-5.3-flash')).toBe(131072)
  })

  it('面板覆盖优先', () => {
    expect(
      resolveMaxTokens({ aiProvider: 'deepseek', aiMaxTokensOverrides: { deepseek: 2048 } }, 'deepseek-flash'),
    ).toBe(2048)
  })

  it('0 等于没填，回落默认档', () => {
    expect(
      resolveMaxTokens({ aiProvider: 'deepseek', aiMaxTokensOverrides: { deepseek: 0 } }, 'deepseek-flash'),
    ).toBe(393216)
  })

  it('本地 Ollama 的不收录模型回退注册表兜底档', () => {
    expect(resolveMaxTokens({ aiProvider: 'ollama' }, 'my-local-model')).toBe(8192)
  })

  it('输出上限护栏不会低于模型档位', () => {
    expect(maxOutputCapOf('deepseek')).toBe(393216)
    expect(maxOutputCapOf('ollama')).toBeUndefined()
  })
})

describe('思考档位', () => {
  it('DeepSeek 提供关、低、高、最高，没有中', () => {
    const values = thinkingLevelsOf('deepseek').map((level) => level.value)
    expect(values).toEqual(['auto', 'off', 'low', 'high', 'max'])
  })

  it('智谱 Plan 没有关闭档', () => {
    expect(thinkingLevelsOf('zhipu-plan').map((level) => level.value)).not.toContain('off')
  })

  it('跟随默认不注入任何参数', () => {
    expect(resolveThinkingBody({ aiProvider: 'deepseek' })).toBeNull()
    expect(resolveThinkingBody({ aiProvider: 'deepseek', aiThinkingOverrides: { deepseek: 'auto' } })).toBeNull()
  })

  it('选关闭时按该家的参数名注入', () => {
    expect(
      resolveThinkingBody({ aiProvider: 'deepseek', aiThinkingOverrides: { deepseek: 'off' } }),
    ).toEqual({ thinking: { type: 'disabled' } })
    expect(
      resolveThinkingBody({ aiProvider: 'ollama', aiThinkingOverrides: { ollama: 'off' } }),
    ).toEqual({ reasoning_effort: 'none' })
  })

  it('自定义没有档位表，永不注入', () => {
    expect(thinkingLevelsOf('custom')).toEqual([])
    expect(resolveThinkingBody({ aiProvider: 'custom', aiThinkingOverrides: { custom: 'high' } })).toBeNull()
  })
})
