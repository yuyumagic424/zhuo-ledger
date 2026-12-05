/**
 * 商户首字色块：颜色只由名字决定，同一个商户每次都是同一个颜色。
 *
 * 不用随机色：列表重建一次颜色就跳一次，用户会以为换了一批商户。
 * 这里不碰 DOM，Node 下能直接测。
 */

const PALETTE = [
  '#1d5b4b',
  '#a6600f',
  '#35507b',
  '#7a4a8a',
  '#8a5a2b',
  '#4f7a68',
  '#9a4b3b',
  '#5d6b3a',
] as const

/** 取首字：中文取第一个字，英文转大写，空名给一个占位点 */
export function initialOf(text: string): string {
  const trimmed = text.trim()
  // 用展开而不是 charAt：生僻字可能落在代理对里，按 code unit 取会切半个字
  const first = [...trimmed][0]
  return first === undefined ? '·' : first.toUpperCase()
}

/** 同名同色；空名字也要给一个合法颜色 */
export function avatarColor(text: string): string {
  const key = text.trim()
  let hash = 0
  for (let index = 0; index < key.length; index += 1) {
    hash = (hash * 31 + key.charCodeAt(index)) >>> 0
  }
  return PALETTE[hash % PALETTE.length] ?? PALETTE[0]
}
