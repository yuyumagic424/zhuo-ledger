import { describe, expect, it } from 'vitest'

import {
  DEFAULT_ATTACHMENT_DIR,
  attachmentPath,
  extensionForMime,
  isImageAttachment,
  normalizeAttachmentDir,
} from '../src/core/attachments/paths'

describe('extensionForMime', () => {
  it('常见图片 mime 映射到扩展名', () => {
    expect(extensionForMime('image/png')).toBe('png')
    expect(extensionForMime('image/jpeg')).toBe('jpg')
    expect(extensionForMime('image/webp')).toBe('webp')
    expect(extensionForMime('image/gif')).toBe('gif')
  })

  it('mime 不认识时按文件名兜底', () => {
    expect(extensionForMime('application/octet-stream', 'shot.JPEG')).toBe('jpg')
    expect(extensionForMime('', 'a.webp')).toBe('webp')
  })

  it('都认不出时用 png，不生成奇怪后缀', () => {
    expect(extensionForMime('application/pdf', 'x.pdf')).toBe('png')
    expect(extensionForMime('', 'noext')).toBe('png')
  })
})

describe('normalizeAttachmentDir', () => {
  it('去掉首尾斜杠', () => {
    expect(normalizeAttachmentDir('/foo/bar/')).toBe('foo/bar')
    expect(normalizeAttachmentDir('foo\\bar')).toBe('foo/bar')
  })

  it('空值回退默认目录', () => {
    expect(normalizeAttachmentDir('')).toBe(DEFAULT_ATTACHMENT_DIR)
    expect(normalizeAttachmentDir('   ')).toBe(DEFAULT_ATTACHMENT_DIR)
  })
})

describe('attachmentPath', () => {
  it('按月份分目录，文件名带哈希，避免中文与重名', () => {
    const path = attachmentPath('bz-bill-attachments', '2026-11-27', 'abcd1234efgh', 'png')
    expect(path).toBe('bz-bill-attachments/2026-11/bz-abcd1234efgh.png')
  })

  it('日期非法时落到 unknown，不生成 ../ 之类的路径', () => {
    const path = attachmentPath('shots', '../../etc', 'hash', 'jpg')
    expect(path).toBe('shots/unknown/bz-hash.jpg')
  })

  it('哈希里的非字母数字被清掉', () => {
    expect(attachmentPath('a', '2026-01-02', 'x/y z', 'png')).toBe('a/2026-01/bz-xyz.png')
  })
})

describe('isImageAttachment', () => {
  it('只认图片后缀', () => {
    expect(isImageAttachment('a/b.png')).toBe(true)
    expect(isImageAttachment('a/b.JPG')).toBe(true)
    expect(isImageAttachment('a/b.pdf')).toBe(false)
  })
})
