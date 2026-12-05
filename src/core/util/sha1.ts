/**
 * 纯 JS 的 SHA-1。
 *
 * 为什么不用 `node:crypto`：Obsidian 移动端（Capacitor）没有 Node 内置模块，
 * 插件一旦 import `node:crypto` 就会在手机上直接崩。
 *
 * 输出必须与 `node:crypto` 的 `createHash('sha1').digest('hex')` 完全一致，
 * 否则已经入库的数据指纹会失配、增量导入会重复。`tests/sha1.test.ts` 会对比两者。
 */

/** 计算 UTF-8 字符串的 SHA-1，返回 40 位小写十六进制。 */
export function sha1Hex(input: string): string {
  return sha1Bytes(new TextEncoder().encode(input))
}

/** 计算任意字节的 SHA-1，返回 40 位小写十六进制。 */
export function sha1Bytes(bytes: Uint8Array): string {
  const bitLength = bytes.length * 8

  // 补位：0x80 + 若干 0x00 + 64 位长度，总长为 64 的整数倍
  const totalLength = (((bytes.length + 8) >> 6) + 1) << 6
  const buffer = new Uint8Array(totalLength)
  buffer.set(bytes)
  buffer[bytes.length] = 0x80

  const view = new DataView(buffer.buffer)
  view.setUint32(totalLength - 8, Math.floor(bitLength / 0x100000000), false)
  view.setUint32(totalLength - 4, bitLength >>> 0, false)

  let h0 = 0x67452301
  let h1 = 0xefcdab89
  let h2 = 0x98badcfe
  let h3 = 0x10325476
  let h4 = 0xc3d2e1f0

  const w = new Uint32Array(80)

  for (let offset = 0; offset < totalLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 80; i += 1) {
      const value = w[i - 3]! ^ w[i - 8]! ^ w[i - 14]! ^ w[i - 16]!
      w[i] = (value << 1) | (value >>> 31)
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4

    for (let i = 0; i < 80; i += 1) {
      let f: number
      let k: number
      if (i < 20) {
        f = (b & c) | (~b & d)
        k = 0x5a827999
      } else if (i < 40) {
        f = b ^ c ^ d
        k = 0x6ed9eba1
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d)
        k = 0x8f1bbcdc
      } else {
        f = b ^ c ^ d
        k = 0xca62c1d6
      }

      const temp = ((((a << 5) | (a >>> 27)) >>> 0) + f + e + k + w[i]!) >>> 0
      e = d
      d = c
      c = ((b << 30) | (b >>> 2)) >>> 0
      b = a
      a = temp
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
  }

  return [h0, h1, h2, h3, h4].map((value) => value.toString(16).padStart(8, '0')).join('')
}
