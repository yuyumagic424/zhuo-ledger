/**
 * 分类 prompt 构造。纯函数，无 IO。
 *
 * prompt 的三个关键设计（都是拿真实账单试出来的）：
 *
 * 1. **分类给编号，不给 ID**，理由见 menu.ts。
 * 2. **明确允许填 0**。不写这句，flash 模型会对「天豪」「大马猴」这种人名
 *    硬塞一个分类，而错分类比没分类更坏——用户根本发现不了。
 * 3. **交易类型单独一列**。微信红包的商户名是「发给某某」，光看名字必错，
 *    但交易类型写着「微信红包（单发）」。
 */

import { buildMenu } from './menu'

import type { Category } from '../model/types'
import type { AiPromptItem, ClassifyPrompt } from './types'

/**
 * 单元格清洗：竖线是行分隔符，换行会打断一行一条的格式。
 * 商户名里真的出现过竖线（`张金龙丨禹州市`），不换掉会让模型把名字截断。
 */
function cleanCell(value: string | undefined): string {
  return (value ?? '').replace(/[|\n\r]+/g, ' ').trim()
}

function menuLinesOf(menu: ClassifyPrompt['menu']): string[] {
  return menu.map((entry, index) => `${index + 1}. ${entry.label}（${entry.id}）`)
}

function itemLinesOf(items: AiPromptItem[]): string[] {
  return items.map((item, index) =>
    [index + 1, cleanCell(item.merchant), cleanCell(item.description), cleanCell(item.tradeType)].join(
      '|',
    ),
  )
}

export function buildClassifyPrompt(
  items: AiPromptItem[],
  categories: Category[],
): ClassifyPrompt {
  const menu = buildMenu(categories)

  const prompt = [
    '给中国账单里的支出记录分类。',
    '',
    '## 可选分类（编号 分类名）',
    ...menuLinesOf(menu),
    '',
    '## 待分类商户',
    '每行格式：编号|商户名|备注|交易类型',
    '',
    ...itemLinesOf(items),
    '',
    '## 规则',
    '- 每个商户选一个编号，能填二级就不填一级。',
    '- 从商户名、备注、交易类型都判断不出消费内容时（只有人名、昵称、手机号），编号填 0。',
    '- 商户名是公司全称、从名字看不出实际卖什么（例如「XX网络科技有限公司」），编号也填 0。',
    '- 判断不了就填 0，不要猜。猜错比留空更糟。',
    '- 只输出 JSON，格式 {"r":[{"i":1,"c":25},{"i":2,"c":0}]}，不要任何解释。',
  ].join('\n')

  return { prompt, items, menu }
}
