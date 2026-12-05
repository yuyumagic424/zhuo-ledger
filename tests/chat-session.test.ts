import { describe, expect, it } from 'vitest'

import {
  createChatSession,
  MAX_SESSIONS,
  MAX_TITLE,
  parseChatSessions,
  serializeChatSessions,
  sessionTitle,
  upsertChatSession,
} from '../src/core/chat/session'
import type { ChatSession } from '../src/core/chat/session'

function message(role: 'user' | 'assistant', content: string) {
  return { role, content, at: '2026-11-27T10:00:00.000Z' }
}

describe('sessionTitle', () => {
  it('取第一条用户提问', () => {
    expect(sessionTitle([message('user', '这个月花在哪了？'), message('assistant', '餐饮')])).toBe(
      '这个月花在哪了？',
    )
  })

  it('压掉换行与连续空白', () => {
    expect(sessionTitle([message('user', '  这个月\n\n花在  哪了 ')])).toBe('这个月 花在 哪了')
  })

  it('超长标题截断并加省略号', () => {
    const long = '花'.repeat(MAX_TITLE + 10)
    const title = sessionTitle([message('user', long)])
    expect(title.length).toBe(MAX_TITLE + 1)
    expect(title.endsWith('…')).toBe(true)
  })

  it('没有用户消息时用占位标题', () => {
    expect(sessionTitle([])).toBe('新对话')
    expect(sessionTitle([message('assistant', '你好')])).toBe('新对话')
    expect(sessionTitle([message('user', '   ')])).toBe('新对话')
  })
})

describe('parseChatSessions', () => {
  it('读回写出去的会话', () => {
    const session: ChatSession = {
      ...createChatSession('s1', '2026-11-27T10:00:00.000Z'),
      messages: [message('user', '问题'), message('assistant', '回答')],
    }
    const round = parseChatSessions(serializeChatSessions([session]))
    expect(round).toHaveLength(1)
    expect(round[0]?.messages).toHaveLength(2)
    expect(round[0]?.title).toBe('新对话')
  })

  it('坏 JSON 返回空数组而不是抛错', () => {
    expect(parseChatSessions('{ not json')).toEqual([])
    expect(parseChatSessions('')).toEqual([])
    expect(parseChatSessions('null')).toEqual([])
  })

  it('丢弃缺字段的会话，保留好数据', () => {
    const raw = JSON.stringify({
      version: 1,
      sessions: [
        { id: 'ok', title: 't', createdAt: 'a', updatedAt: 'b', messages: [] },
        { id: '', title: 't', createdAt: 'a', updatedAt: 'b', messages: [] },
        { title: 'no id', createdAt: 'a', updatedAt: 'b', messages: [] },
        {
          id: 'bad-message',
          title: 't',
          createdAt: 'a',
          updatedAt: 'b',
          messages: [{ role: 'wizard', content: 'x', at: 'y' }],
        },
      ],
    })
    const parsed = parseChatSessions(raw)
    expect(parsed.map((item) => item.id)).toEqual(['ok'])
  })

  it('顶层数组也能读', () => {
    const one = { id: 'a', title: 't', createdAt: 'a', updatedAt: 'b', messages: [] }
    expect(parseChatSessions(JSON.stringify([one]))).toHaveLength(1)
  })
})

describe('upsertChatSession', () => {
  it('同 id 覆盖并置顶', () => {
    const first: ChatSession = { ...createChatSession('a', '1'), title: '旧' }
    const second: ChatSession = { ...createChatSession('b', '2'), title: '乙' }
    const updated: ChatSession = { ...createChatSession('a', '3'), title: '新' }

    const list = upsertChatSession(upsertChatSession([first], second), updated)
    expect(list.map((item) => item.id)).toEqual(['a', 'b'])
    expect(list[0]?.title).toBe('新')
  })

  it('超过上限时丢掉最老的', () => {
    let list: ChatSession[] = []
    for (let index = 0; index < MAX_SESSIONS + 5; index += 1) {
      list = upsertChatSession(list, createChatSession(`s${index}`, String(index)))
    }
    expect(list).toHaveLength(MAX_SESSIONS)
    expect(list[0]?.id).toBe(`s${MAX_SESSIONS + 4}`)
  })
})
