/**
 * bzr-data.json 里的路线图与反馈（更新日志窗的三视图用）。
 *
 * 口径 2026-11-30 作者定：
 *   · **路线图只留账单自己的**（plugin 为 bill / bz-bill）——那是「这个插件
 *     接下来做什么」，混进 reader 的计划会让人以为账单要出 PDF 阅读；
 *   · **功能建议 / 问题反馈显示三个插件的全部**——作者只维护一份处理记录，
 *     用户能从同类问题里看到「作者已经知道 / 已经修了」，卡片上各自标归属。
 *
 * 这里只做形状校验：远端内容不可信，缺字段的条目丢掉而不是让整份数据作废。
 */

export interface RoadmapItem {
  plugin?: string
  title: string
  state: string
  src?: string
  fb?: { kind: string; label: string; href: string }
}

export interface RoadmapTheme {
  theme: string
  color: string
  order: number
  items: RoadmapItem[]
}

export interface FeedbackItem {
  plugin?: string
  domain?: string
  title: string
  [key: string]: unknown
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 路线图写 `plugin: "bill"`，反馈写 `plugin: "bz-bill"`，两种都认 */
const isBill = (plugin: unknown): boolean => plugin === 'bill' || plugin === 'bz-bill'

function item(value: unknown): RoadmapItem | null {
  if (!isObject(value) || typeof value.title !== 'string' || typeof value.state !== 'string') {
    return null
  }
  return value as unknown as RoadmapItem
}

/** 路线图：只留账单自己的条目，空主题不留壳 */
export function roadmapThemes(doc: unknown): RoadmapTheme[] {
  if (!isObject(doc) || !Array.isArray(doc.roadmap)) return []
  const themes: RoadmapTheme[] = []
  for (const raw of doc.roadmap) {
    if (!isObject(raw) || typeof raw.theme !== 'string' || !Array.isArray(raw.items)) continue
    const items = raw.items
      .map(item)
      .filter((it): it is RoadmapItem => it !== null && isBill(it.plugin))
    if (items.length === 0) continue
    themes.push({
      theme: raw.theme,
      color: typeof raw.color === 'string' ? raw.color : '#2f7dde',
      order: typeof raw.order === 'number' ? raw.order : 99,
      items,
    })
  }
  return themes.sort((a, b) => a.order - b.order)
}

/** 反馈：按 bug / feature 分桶，包含全部插件的条目 */
export function feedbackItems(doc: unknown, key: 'bug' | 'feature'): FeedbackItem[] {
  if (!isObject(doc) || !Array.isArray(doc.feedback)) return []
  const group = doc.feedback.find(
    (entry): entry is Record<string, unknown> => isObject(entry) && entry.key === key,
  )
  if (group === undefined || !Array.isArray(group.items)) return []
  return group.items.filter(
    (value): value is FeedbackItem => isObject(value) && typeof value.title === 'string',
  )
}

/**
 * 统计卡的人数：在线数据里给了就用，没给就别冒充一个假数字。
 * 共用文件里的 `pro` 是 Reader 的高级用户数；账单没有分档，高级用户就是赞助人。
 */
export function sharedStats(doc: unknown): { reward: number; pro: number; patrons: number } | null {
  if (!isObject(doc) || !isObject(doc.stats)) return null
  const stats = doc.stats
  const number = (key: string): number =>
    typeof stats[key] === 'number' && Number.isFinite(stats[key]) ? stats[key] : 0
  const patrons = number('patrons')
  return { reward: number('reward'), pro: patrons, patrons }
}
