/**
 * 商户名相似度：字符 bigram 的 Dice 系数。
 *
 * - 归一化：NFKC（全角转半角）→ 小写 → 去空白
 * - 单字符串用自身作为唯一 bigram，`空 vs 非空` 一律 0
 * - 值域 [0, 1]：完全相同 = 1，完全无重合 = 0
 *
 * 纯函数，无 IO。中英混写同样走 bigram，不需要分词。
 */

/** 归一化：全角转半角、统一小写、去掉所有空白 */
function normalize(input: string): string {
  if (typeof input !== 'string') return ''
  return input.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
}

/** 拆 bigram（按码点，避免代理对把字拆坏）；长度 1 时以自身充当 bigram */
function bigrams(chars: string[]): string[] {
  if (chars.length === 0) return []
  if (chars.length === 1) return [chars[0] as string]

  const grams: string[] = []
  for (let i = 0; i < chars.length - 1; i += 1) {
    grams.push(`${chars[i]}${chars[i + 1]}`)
  }
  return grams
}

function countGrams(grams: string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const gram of grams) {
    counts.set(gram, (counts.get(gram) ?? 0) + 1)
  }
  return counts
}

/**
 * 计算两个商户名的相似度，值域 [0, 1]。
 *
 * 用 Dice 系数：`2 * |A ∩ B| / (|A| + |B|)`，交集按多重集（重复 bigram 各算一次）。
 */
export function merchantSimilarity(a: string, b: string): number {
  const left = normalize(a)
  const right = normalize(b)

  // 两边都空没有可比内容，按契约返回 0；单边空同理
  if (left === '' || right === '') return 0
  if (left === right) return 1

  const leftGrams = countGrams(bigrams(Array.from(left)))
  const rightGrams = countGrams(bigrams(Array.from(right)))

  let intersection = 0
  let total = 0
  for (const [gram, count] of leftGrams) {
    total += count
    intersection += Math.min(count, rightGrams.get(gram) ?? 0)
  }
  for (const count of rightGrams.values()) total += count

  if (total === 0) return 0

  const score = (2 * intersection) / total
  // 浮点误差兜底，保证落回 [0, 1]
  return Math.min(1, Math.max(0, score))
}
