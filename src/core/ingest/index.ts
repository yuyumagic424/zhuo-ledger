/**
 * 解析器注册表。
 *
 * 全项目**唯一**装配解析器的地方：上层只依赖 `Parser` 接口，
 * 新增平台时改这里就行。
 */

import type { Parser } from '../model/types'

import { AlipayParser } from './alipay'
import { BankParser } from './bank'
import { GenericParser } from './generic'
import { WechatParser } from './wechat'

/**
 * 默认解析器集合。数组顺序即嗅探同分时的优先级。
 *
 * 顺序有讲究：平台专属解析器在前，通用解析器垫底。
 * 通用解析器最高只给 0.68，理论上不会抢单，但顺序仍然是最后一道保险。
 */
export function createDefaultParsers(): Parser[] {
  return [new AlipayParser(), new WechatParser(), new BankParser(), new GenericParser()]
}
