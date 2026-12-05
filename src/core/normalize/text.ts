/**
 * 归一化层的内部文本工具（不对外导出）。
 */

/**
 * 全角转半角：
 * - U+3000（全角空格）→ 半角空格
 * - U+FF01–U+FF5E（全角 ASCII）→ 对应半角 U+0021–U+007E
 * - U+FFE5（全角 ￥）→ U+00A5（¥）
 *
 * 中日韩文字、emoji 等一律原样保留。
 */
export function toHalfWidth(input: string): string {
  let out = ''
  for (const ch of input) {
    const code = ch.codePointAt(0) ?? 0
    if (code === 0x3000) {
      out += ' '
    } else if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0)
    } else if (code === 0xffe5) {
      out += '\u00a5'
    } else {
      out += ch
    }
  }
  return out
}
