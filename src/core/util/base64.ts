/**
 * 纯 JS base64 编码。
 *
 * 不用 `Buffer`（移动端没有）、不用 `btoa`（Node 测试环境没有），
 * 这样截图识别的请求构造在桌面端、移动端、Node 测试里行为一致。
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** 任意字节 → base64（无换行、标准字符集） */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  let index = 0

  // 每 3 字节 → 4 个字符
  for (; index + 2 < bytes.length; index += 3) {
    const a = bytes[index] ?? 0
    const b = bytes[index + 1] ?? 0
    const c = bytes[index + 2] ?? 0
    const triple = (a << 16) | (b << 8) | c
    out +=
      ALPHABET[(triple >> 18) & 0x3f]! +
      ALPHABET[(triple >> 12) & 0x3f]! +
      ALPHABET[(triple >> 6) & 0x3f]! +
      ALPHABET[triple & 0x3f]!
  }

  const remain = bytes.length - index
  if (remain === 1) {
    const a = bytes[index] ?? 0
    const triple = a << 16
    out += `${ALPHABET[(triple >> 18) & 0x3f]!}${ALPHABET[(triple >> 12) & 0x3f]!}==`
  } else if (remain === 2) {
    const a = bytes[index] ?? 0
    const b = bytes[index + 1] ?? 0
    const triple = (a << 16) | (b << 8)
    out +=
      `${ALPHABET[(triple >> 18) & 0x3f]!}${ALPHABET[(triple >> 12) & 0x3f]!}` +
      `${ALPHABET[(triple >> 6) & 0x3f]!}=`
  }

  return out
}

/** 字节 + MIME → data URL，直接塞进 OpenAI 的 image_url */
export function toDataUrl(mime: string, bytes: Uint8Array): string {
  const type = mime.trim() === '' ? 'image/png' : mime.trim()
  return `data:${type};base64,${bytesToBase64(bytes)}`
}
