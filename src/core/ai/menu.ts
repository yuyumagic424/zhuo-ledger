/**
 * 分类菜单：把分类树压成「编号 → 分类」的一维列表。
 *
 * 为什么要编号：直接让模型输出 `cat_food_takeout` 这种 ID，flash 级模型
 * 会编造、大小写写错、漏下划线。让它输出一个 1..63 的整数，错法只剩「越界」一种，
 * 而越界是能静态拦住的。
 *
 * 顺序即编号，`buildClassifyPrompt` 与 `parseClassifyResponse` 必须用同一份。
 */

import type { Category } from '../model/types'
import type { MenuEntry } from './types'

/**
 * 构造菜单：一级分类在前，紧跟它的二级分类，各自按 order 升序。
 *
 * 收入分类不进菜单——收入的分类由 `classifyIncome` 的确定性关键词规则处理，
 * 交给模型只会多一种错法。
 */
export function buildMenu(categories: Category[]): MenuEntry[] {
  const expense = categories.filter((category) => category.kind === 'expense' && !category.hidden)

  const tops = expense
    .filter((category) => category.parentId === undefined)
    .sort((a, b) => a.order - b.order)

  const menu: MenuEntry[] = []
  for (const top of tops) {
    menu.push({ id: top.id, categoryId: top.id, label: top.name })

    const children = expense
      .filter((category) => category.parentId === top.id)
      .sort((a, b) => a.order - b.order)

    for (const child of children) {
      menu.push({
        id: child.id,
        categoryId: top.id,
        subCategoryId: child.id,
        label: `${top.name}>${child.name}`,
      })
    }
  }
  return menu
}
