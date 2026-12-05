/**
 * 「和账本对话」：确定性摘要 + 对话上下文 → 模型回答。
 *
 * 这里刻意不做 RAG、不做向量库：一年 995 笔的聚合摘要只有一两千 token，
 * 直接进 system prompt 就够。真正的风险不是上下文不够，而是模型**编数字**，
 * 所以 prompt 里反复强调「只能引用给定统计」。
 */

import { locale, t } from '../../i18n/strings'
import { centsToYuan } from '../normalize/money'
import { summarizeEntries } from './summary'

import type { Entry } from '../model/types'
import type { ChatMessage, ChatPort } from '../ai/types'
import type { InsightOptions, InsightRange, InsightSummary } from './summary'

export interface LedgerTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface AskLedgerDeps {
  port: ChatPort
  model: string
  now?: string
  range?: InsightRange
  categoryNames?: Record<string, string>
  /** 之前的对话，按时间顺序 */
  history?: LedgerTurn[]
  /** 最多带几轮历史，默认 6 条消息 */
  maxHistory?: number
  /** 流式增量回调；给了就走 `port.stream`，通道不支持时自动退回一次性全文 */
  onDelta?: (delta: string) => void
}

export interface AskLedgerResult {
  answer: string
  summary: InsightSummary
}

/** 摘要进 prompt 的字符上限：超了先砍明细，别让首字延迟爆掉 */
const MAX_DIGEST_CHARS = 3_000

/** 默认带 6 条历史（3 轮） */
const DEFAULT_MAX_HISTORY = 6

function percent(share: number): string {
  return `${Math.round(share * 100)}%`
}

function label(categoryId: string, names: Record<string, string> | undefined): string {
  return names?.[categoryId] ?? categoryId
}

/**
 * 摘要 → 紧凑文本。
 *
 * 只写「数字 + 结论」，不写解释：解释是模型的工作，
 * 把解释也写进 prompt 会让模型顺着抄，答不出新东西。
 */
export function buildLedgerDigest(
  summary: InsightSummary,
  categoryNames?: Record<string, string>,
): string {
  const lines: string[] = []

  lines.push(
    `区间 ${summary.range.from} ~ ${summary.range.to}，共 ${summary.entryCount} 笔，` +
      `有支出的 ${summary.activeDays} 天`,
  )
  lines.push(
    `支出 ${centsToYuan(summary.expenseCents)} 元，退款 ${centsToYuan(
      summary.refundCents,
    )} 元，净支出 ${centsToYuan(summary.netExpenseCents)} 元，` +
      `收入 ${centsToYuan(summary.incomeCents)} 元，日均净支出 ${centsToYuan(
        summary.avgDailyCents,
      )} 元`,
  )

  if (summary.months.length > 0) {
    const recent = summary.months.slice(-12)
    lines.push(
      `按月（净支出）：${recent
        .map((month) => `${month.month} ${centsToYuan(month.netCents)}（${month.count} 笔）`)
        .join('；')}`,
    )
  }

  if (summary.currentMonth !== undefined) {
    const month = summary.currentMonth
    const parts = [`本月 ${month.month} 净支出 ${centsToYuan(month.netCents)} 元`]
    if (summary.previousMonth !== undefined) {
      parts.push(`上月净支出 ${centsToYuan(summary.previousMonth.netCents)} 元`)
    }
    if (summary.momRatio !== undefined) {
      parts.push(`环比 ${summary.momRatio >= 0 ? '+' : ''}${Math.round(summary.momRatio * 100)}%`)
    }
    lines.push(parts.join('，'))
  }

  const categories = summary.categories.filter((item) => item.amountCents > 0).slice(0, 8)
  if (categories.length > 0) {
    lines.push(
      `分类（净额/占比）：${categories
        .map(
          (item) =>
            `${label(item.categoryId, categoryNames)} ${centsToYuan(item.amountCents)}（${percent(
              item.share,
            )}，${item.count} 笔）`,
        )
        .join('；')}`,
    )
  }

  if (summary.merchants.length > 0) {
    lines.push(
      `商户 Top：${summary.merchants
        .slice(0, 6)
        .map(
          (item) => `${item.merchant || '无对方'} ${centsToYuan(item.netCents)}（${item.count} 笔）`,
        )
        .join('；')}`,
    )
  }

  if (summary.largest.length > 0) {
    lines.push(
      `最大单笔：${summary.largest
        .map(
          (item) =>
            `${item.date} ${item.merchant || '无对方'} ${centsToYuan(item.amountCents)}${
              item.categoryId === undefined ? '' : `（${label(item.categoryId, categoryNames)}）`
            }`,
        )
        .join('；')}`,
    )
  }

  if (summary.anomalies.length > 0) {
    lines.push(`值得注意：${summary.anomalies.map((item) => item.text).join('；')}`)
  }

  const text = lines.join('\n')
  return text.length <= MAX_DIGEST_CHARS ? text : `${text.slice(0, MAX_DIGEST_CHARS)}…`
}

/**
 * 系统提示词。
 *
 * 指令本身保持中文：账单是中文的，中文指令对中文商户名的识别最稳。
 * 只有「回答用哪种语言」「金额怎么写」跟着界面语言走——否则英文用户
 * 用英文问，模型还是回中文。
 */
function systemPrompt(): string {
  const zh = locale() === 'zh'
  const lines = [
  '你是用户的私人记账助手，名字叫 bz。',
  '',
  '## 铁律',
  '- 只能引用下面给定的统计数字。不要编造交易、商户、金额。',
  '- 统计里没有的东西（某个具体商户的某一天、某笔订单的详情），直接说「这份统计里看不到」，并建议用户换个问法。',
  '- 不要给投资、贷款、信用卡套现类建议。',
  '',
  '## 图表',
  '需要摆数据时用下面的代码块要一张图，**不要在代码块里写任何数字**——',
  '图上的数字由本地账本填，你写了也会被丢弃。',
  '',
  '```chart',
  '{"kind":"categories","limit":5}',
  '```',
  '',
  '可用的 kind：',
  '- categories：支出分类占比。「钱花哪了」这类问题用它。',
  '- months：月度净支出走势。「趋势」「和上个月比」这类问题用它。',
  '- merchants：商户 Top。「花给谁」这类问题用它。',
  '- flow：收支构成。「结余」「收支平衡」这类问题用它。',
  '',
  '规则：',
  '- 一次回答最多 2 张图，且**紧跟在相关结论后面**，不要全堆在末尾。',
  '- 一张图能说清就不要配三段文字；反过来，一句话能说清也不需要图。',
  '- 拿不准要不要图时，不要图。',
  '',
  '## 回答风格',
  zh ? '- 中文，先给结论，再给两三条依据。' : '- 用英文回答，先给结论，再给两三条依据。',
  zh
    ? '- 金额一律写成「12.34 元」，保留两位小数。'
    : '- Write amounts as "12.34" with the unit CNY, two decimals.',
  '- 不要复述整份统计，只挑和问题相关的部分。',
  '- 全文控制在 400 字以内；需要列举时用短横线列表。',
  ]
  return lines.join('\n')
}

/** 摘要 + 历史 + 问题 → 一次请求的消息数组 */
export function buildAskMessages(
  question: string,
  summary: InsightSummary,
  options: {
    categoryNames?: Record<string, string>
    history?: LedgerTurn[]
    maxHistory?: number
  } = {},
): ChatMessage[] {
  const digest = buildLedgerDigest(summary, options.categoryNames)
  const limit = Math.max(0, options.maxHistory ?? DEFAULT_MAX_HISTORY)
  const history = (options.history ?? []).slice(-limit)

  const messages: ChatMessage[] = [
    { role: 'system', content: `${systemPrompt()}\n\n# 账本统计\n${digest}` },
  ]

  for (const turn of history) {
    if (turn.content.trim() === '') continue
    messages.push({ role: turn.role, content: turn.content })
  }

  messages.push({ role: 'user', content: question.trim() })
  return messages
}

/**
 * 问一句账本。
 *
 * 每次请求都重算摘要（幂等纯函数，995 笔约 1ms），而不是缓存：
 * 用户提交新账目后立刻提问，缓存反而会让答案用过期的数字。
 */
export async function askLedger(
  question: string,
  entries: Entry[],
  deps: AskLedgerDeps,
): Promise<AskLedgerResult> {
  const summaryOptions: InsightOptions = {}
  if (deps.now !== undefined) summaryOptions.now = deps.now
  if (deps.range?.from !== undefined) summaryOptions.from = deps.range.from
  if (deps.range?.to !== undefined) summaryOptions.to = deps.range.to
  if (deps.categoryNames !== undefined) summaryOptions.categoryNames = deps.categoryNames

  const summary = summarizeEntries(entries, summaryOptions)
  const messages = buildAskMessages(question, summary, {
    ...(deps.categoryNames === undefined ? {} : { categoryNames: deps.categoryNames }),
    ...(deps.history === undefined ? {} : { history: deps.history }),
    ...(deps.maxHistory === undefined ? {} : { maxHistory: deps.maxHistory }),
  })

  const request = {
    model: deps.model,
    messages,
    temperature: 0.3,
    maxTokens: 900,
  }

  // 有流式回调就优先流式：模型第一个字通常 1 秒内就到，
  // 非流式要等十几秒才能看到任何东西，观感差一个量级。
  // eslint-disable-next-line @typescript-eslint/unbound-method -- 下面显式 .call 绑定，this 不会丢
  const stream = deps.port.stream
  if (deps.onDelta !== undefined && stream !== undefined) {
    const response = await stream.call(deps.port, request, deps.onDelta)
    return { answer: response.content.trim(), summary }
  }

  const response = await deps.port.chat(request)

  return { answer: response.content.trim(), summary }
}

/**
 * 首页快捷问题。
 *
 * 有异常时把「看看异常」放第一个：用户不知道可以问什么，
 * 但一定想知道「这个月怎么花了这么多」。
 */
export function suggestQuestions(summary: InsightSummary): string[] {
  const questions: string[] = []
  if (summary.anomalies.length > 0) questions.push(t('insight.ask.anomaly'))
  questions.push(t('chat.suggest.spend'))
  if (summary.momRatio !== undefined) {
    questions.push(t('chat.suggest.compare'))
  }
  questions.push(t('chat.suggest.subs'))
  return questions.slice(0, 4)
}
