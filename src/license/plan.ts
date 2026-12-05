/**
 * 基础版 / 高级版功能对照表（纯数据）。
 *
 * 这是**唯一数据源**：解锁弹层照它渲染，合计照它现算。
 * 加一行就改这里，别在界面里另抄一份。
 */

export type PlanCell = 'yes' | 'part' | 'no'

export interface PlanRow {
  /** 也是 i18n 的键尾：`plan.row.<key>` */
  key: string
  free: PlanCell
  pro: PlanCell
}

export interface PlanGroup {
  /** i18n 的键尾：`plan.group.<key>` */
  key: string
  rows: readonly string[]
}

/**
 * 全表。`free` 是基础版那一列，`pro` 是高级版那一列。
 *
 * 划分原则：清洗链路全免费（导入、查重、审核、账单、备份），收费的是
 * 「看得更深」和「说得更省事」。导出不收费——账本本来就是明文 JSONL，
 * 锁导出等于拿用户自己的数据当人质。
 */
export const PLAN_TABLE: PlanRow[] = [
  // ── 导入与清洗 ──
  { key: 'formats', free: 'yes', pro: 'yes' },
  { key: 'preview', free: 'yes', pro: 'yes' },
  { key: 'inbox', free: 'yes', pro: 'yes' },
  { key: 'dedupe', free: 'yes', pro: 'yes' },
  { key: 'refund', free: 'yes', pro: 'yes' },
  { key: 'conflict', free: 'yes', pro: 'yes' },

  // ── 审核 ──
  { key: 'tier', free: 'yes', pro: 'yes' },
  { key: 'groupConfirm', free: 'yes', pro: 'yes' },
  // 商户规则：基础版 50 条，满了本批仍放行，下一批转高级版（见 quota.ts）
  { key: 'rules', free: 'part', pro: 'yes' },
  { key: 'badRows', free: 'yes', pro: 'yes' },
  { key: 'aiMerchant', free: 'no', pro: 'yes' },
  { key: 'aiReview', free: 'no', pro: 'yes' },

  // ── 账单 ──
  { key: 'views', free: 'yes', pro: 'yes' },
  { key: 'search', free: 'yes', pro: 'yes' },
  { key: 'edit', free: 'yes', pro: 'yes' },
  { key: 'delete', free: 'yes', pro: 'yes' },

  // ── 分析 ──
  { key: 'kpi', free: 'yes', pro: 'yes' },
  { key: 'category', free: 'yes', pro: 'yes' },
  { key: 'merchant', free: 'yes', pro: 'yes' },
  { key: 'trend', free: 'yes', pro: 'yes' },
  // 订阅与异常不整块锁：基础版给浅层，高级版给全
  { key: 'subs', free: 'part', pro: 'yes' },
  { key: 'anomalies', free: 'part', pro: 'yes' },
  { key: 'forecast', free: 'no', pro: 'yes' },
  { key: 'structure', free: 'no', pro: 'yes' },
  { key: 'rhythm', free: 'no', pro: 'yes' },
  { key: 'merchantDeep', free: 'no', pro: 'yes' },
  { key: 'drift', free: 'no', pro: 'yes' },
  { key: 'concentration', free: 'no', pro: 'yes' },
  { key: 'aging', free: 'no', pro: 'yes' },
  { key: 'heatmap', free: 'no', pro: 'yes' },

  // ── 录入 ──
  { key: 'manual', free: 'yes', pro: 'yes' },
  { key: 'screenshot', free: 'no', pro: 'yes' },

  // ── 数据 ──
  { key: 'jsonl', free: 'yes', pro: 'yes' },
  { key: 'backup', free: 'yes', pro: 'yes' },
  { key: 'undo', free: 'yes', pro: 'yes' },
  { key: 'account', free: 'yes', pro: 'yes' },

  // ── 输出与 AI ──
  { key: 'export', free: 'yes', pro: 'yes' },
  { key: 'image', free: 'no', pro: 'yes' },
  { key: 'chat', free: 'no', pro: 'yes' },
]

/** 分组的先后就是弹层里从上到下的顺序 */
export const PLAN_GROUPS: PlanGroup[] = [
  { key: 'import', rows: ['formats', 'preview', 'inbox', 'dedupe', 'refund', 'conflict'] },
  { key: 'review', rows: ['tier', 'groupConfirm', 'rules', 'badRows', 'aiMerchant', 'aiReview'] },
  { key: 'bills', rows: ['views', 'search', 'edit', 'delete'] },
  {
    key: 'insight',
    rows: [
      'kpi',
      'category',
      'merchant',
      'trend',
      'subs',
      'anomalies',
      'forecast',
      'structure',
      'rhythm',
      'merchantDeep',
      'drift',
      'concentration',
      'aging',
      'heatmap',
    ],
  },
  { key: 'entry', rows: ['manual', 'screenshot'] },
  { key: 'data', rows: ['jsonl', 'backup', 'undo', 'account'] },
  { key: 'out', rows: ['export', 'image', 'chat'] },
]

/**
 * 带副标的行：渲染时读 `plan.row.<key>.note`。
 *
 * 不在文案里用「找不到 key 就返回 key 本身」来试探——那样少写一条文案
 * 会静默把 `plan.row.rules.note` 印到界面上。
 */
export const PLAN_NOTES: ReadonlySet<string> = new Set([
  'rules',
  'aiMerchant',
  'aiReview',
  'subs',
  'anomalies',
  'forecast',
  'structure',
  'rhythm',
  'merchantDeep',
  'drift',
  'screenshot',
  'jsonl',
  'chat',
])

/**
 * 两列的合计。
 *
 * `part` 两边都不计：它既不是白给（基础版有上限），也不是全锁
 * （高级版里是完整的）。把它算进任一边都会让数字说谎。
 */
export function planTotals(): { free: number; pro: number } {
  return {
    free: PLAN_TABLE.filter((row) => row.free === 'yes').length,
    pro: PLAN_TABLE.filter((row) => row.pro === 'yes').length,
  }
}
