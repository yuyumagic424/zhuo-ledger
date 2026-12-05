/**
 * 解析模型返回的分类结果。纯函数，无 IO，**永不抛错**。
 *
 * 模型输出的形态在真实使用里会有几种：纯 JSON、```json 代码块包裹、
 * 忘了套 `r` 键的裸数组、以及彻底跑题的散文。全都要能接住：
 * 解析失败的代价只是这一批商户留在「未识别」，不能把导入流程带崩。
 */

import type { AiPromptItem, MenuEntry, ParsedSuggestion } from './types'

/** 弃权标记：模型自己约定的「判断不了」 */
const ABSTAIN = 0

/** 从可能带 markdown 围栏的文本里剥出 JSON 主体 */
function stripFence(text: string): string {
  const trimmed = text.trim()
  const fenced = /^```(?:json|JSON)?\s*([\s\S]*?)\s*```$/.exec(trimmed)
  return fenced === null ? trimmed : (fenced[1] ?? '').trim()
}

/** JSON 文本 → 非空对象；任何异常都吞掉返回 null */
function parseJsonObject(text: string): unknown {
  try {
    return JSON.parse(stripFence(text))
  } catch {
    return null
  }
}

/**
 * 从根节点里取出条目数组：优先 `{r: [...]}`，退而求其次接受裸数组。
 * 其余结构一律视为空。
 */
function rowsOf(root: unknown): unknown[] {
  if (Array.isArray(root)) return root
  if (root !== null && typeof root === 'object') {
    const list = (root as Record<string, unknown>).r
    if (Array.isArray(list)) return list
  }
  return []
}

/**
 * 取整数；非整数一律 null。
 *
 * 字符串数字要认：模型经常整批返回 `{"i":"1","c":"2"}`，只认 number 会让
 * 整批弃权，而弃权还会被写进永久缓存——下游再问也问不出东西。
 */
function intOf(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null
  if (typeof value === 'string') {
    const text = value.trim()
    if (!/^-?\d+$/.test(text)) return null
    const parsed = Number(text)
    return Number.isSafeInteger(parsed) ? parsed : null
  }
  return null
}

/**
 * 响应 → 每个商户一条建议。
 *
 * 结果**一定**与 `items` 一一对应、顺序一致：模型漏掉的商户按弃权补齐。
 * 这样调用方不需要再处理「模型少回了几条」——少回就是弃权。
 */
export function parseClassifyResponse(
  content: string,
  items: AiPromptItem[],
  menu: MenuEntry[],
): ParsedSuggestion[] {
  const byIndex = new Map<number, number>()

  for (const row of rowsOf(parseJsonObject(content))) {
    if (row === null || typeof row !== 'object') continue
    const record = row as Record<string, unknown>
    const index = intOf(record.i)
    const choice = intOf(record.c)
    if (index === null || choice === null) continue
    if (index < 1 || index > items.length) continue
    byIndex.set(index, choice)
  }

  return items.map((item, offset) => {
    const choice = byIndex.get(offset + 1)
    // 没回、回了 0、回了越界编号，都当弃权
    if (choice === undefined || choice === ABSTAIN || choice < 1 || choice > menu.length) {
      return { merchantKey: item.merchantKey, flowType: item.flowType, categoryId: null }
    }

    const entry = menu[choice - 1]!
    return entry.subCategoryId === undefined
      ? { merchantKey: item.merchantKey, flowType: item.flowType, categoryId: entry.categoryId }
      : {
          merchantKey: item.merchantKey,
          flowType: item.flowType,
          categoryId: entry.categoryId,
          subCategoryId: entry.subCategoryId,
        }
  })
}
