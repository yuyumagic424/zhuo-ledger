/**
 * 文件读写适配器接口。
 *
 * `src/core/` 不直接依赖宿主：Obsidian 用 Vault adapter，Node/测试用 NodeFilePort。
 * 路径一律是宿主能理解的绝对或相对路径，core 只负责拼接。
 */
export interface FilePort {
  /** 文件不存在返回 null，其他错误继续抛 */
  readText(path: string): Promise<string | null>
  /** 覆盖写；父目录不存在时自动创建 */
  writeText(path: string, content: string): Promise<void>
  /** 覆盖写二进制（附件/备份包）；父目录不存在时自动创建 */
  writeBinary(path: string, bytes: Uint8Array): Promise<void>
  /** 读二进制；不存在返回 null */
  readBinary(path: string): Promise<Uint8Array | null>
  /** 追加写；父目录不存在时自动创建 */
  appendText(path: string, content: string): Promise<void>
  exists(path: string): Promise<boolean>
  /** 删除文件；不存在时静默成功 */
  remove(path: string): Promise<void>
  /** 列目录条目名；目录不存在返回 [] */
  listDir(path: string): Promise<string[]>
  mkdirp(path: string): Promise<void>
  /**
   * 改名 / 移动，目标已存在时覆盖。
   *
   * 可选：实现不了的环境可以不实现，`JsonlRepo` 会退化成直接覆盖写。
   * 实现后用于「先写 .tmp 再换名」的原子落盘，避免写到一半崩溃把整月分片截断。
   */
  rename?(from: string, to: string): Promise<void>
}
