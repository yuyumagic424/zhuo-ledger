/**
 * 对话记录的持久化格式。
 *
 * 纯函数、无 IO：文件读写留给插件层，这里只负责「怎么存、怎么读回来」，
 * 所以损坏的 JSON、缺字段的旧记录都能单独测。
 */

import { t } from '../../i18n/strings'

export interface ChatMessageRecord {
  role: 'user' | 'assistant'
  content: string
  /** ISO 时间，展示用 */
  at: string
}

export interface ChatSession {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  messages: ChatMessageRecord[]
}

/** 最多留多少个会话：再多也不会有人翻，只会让文件变大 */
export const MAX_SESSIONS = 30

/** 标题最长多少字：超过就截断加省略号 */
export const MAX_TITLE = 26

const ROLES: ReadonlySet<string> = new Set(['user', 'assistant'])

/** 从消息里取第一条用户提问当标题 */
export function sessionTitle(messages: readonly ChatMessageRecord[]): string {
  const first = messages.find((message) => message.role === 'user')
  if (first === undefined) return t('chat.newTitle')

  // 压掉换行和连续空白：标题栏只有一行，带 \n 会撑出两行
  const flat = first.content.replace(/\s+/g, ' ').trim()
  if (flat === '') return t('chat.newTitle')
  return flat.length <= MAX_TITLE ? flat : `${flat.slice(0, MAX_TITLE)}…`
}

export function createChatSession(id: string, at: string): ChatSession {
  return { id, title: t('chat.newTitle'), createdAt: at, updatedAt: at, messages: [] }
}

function isMessage(value: unknown): value is ChatMessageRecord {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return (
    typeof record['role'] === 'string' &&
    ROLES.has(record['role']) &&
    typeof record['content'] === 'string' &&
    typeof record['at'] === 'string'
  )
}

function isSession(value: unknown): value is ChatSession {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (typeof record['id'] !== 'string' || record['id'] === '') return false
  if (typeof record['title'] !== 'string') return false
  if (typeof record['createdAt'] !== 'string' || typeof record['updatedAt'] !== 'string') {
    return false
  }
  if (!Array.isArray(record['messages'])) return false
  return record['messages'].every(isMessage)
}

/**
 * 读回会话列表，坏数据一律丢弃而不是整份报错。
 *
 * 对话记录是「有了更好、没了也能用」的附属数据，不值得因为它读不出来
 * 就让整个面板打不开。
 */
export function parseChatSessions(raw: string): ChatSession[] {
  if (raw.trim() === '') return []

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }

  const list = Array.isArray(parsed)
    ? parsed
    : typeof parsed === 'object' && parsed !== null
      ? (parsed as { sessions?: unknown }).sessions
      : undefined
  if (!Array.isArray(list)) return []

  return list.filter(isSession).slice(0, MAX_SESSIONS)
}

export function serializeChatSessions(sessions: readonly ChatSession[]): string {
  return JSON.stringify({ version: 1, sessions: sessions.slice(0, MAX_SESSIONS) }, null, 1)
}

/** 新会话放最前，同一 id 覆盖旧记录，超过上限的尾巴丢掉 */
export function upsertChatSession(
  sessions: readonly ChatSession[],
  session: ChatSession,
): ChatSession[] {
  const rest = sessions.filter((item) => item.id !== session.id)
  return [session, ...rest].slice(0, MAX_SESSIONS)
}
