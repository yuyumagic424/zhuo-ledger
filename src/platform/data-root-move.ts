/**
 * 数据容器搬迁（platform/data-root-move.ts）
 *
 * 换数据目录不是改一个字符串就完了——指针指过去而账本没跟着过去，用户看到
 * 的就是「换完目录钱全没了」。所以顺序固定：先出清单 → 目标必须空 → 复制 →
 * 逐份比对 → 通过才删旧。中途任何一步失败，旧目录都原样留着。
 *
 * 只用 adapter 的最小接口，方便用内存盘跑测试；不 import obsidian。
 */

export interface VaultAdapterLike {
  exists(path: string): Promise<boolean>
  list(path: string): Promise<{ files: string[]; folders: string[] }>
  readBinary(path: string): Promise<ArrayBuffer>
  writeBinary(path: string, data: ArrayBuffer): Promise<void>
  mkdir(path: string): Promise<void>
  rmdir(path: string, recursive: boolean): Promise<void>
}

export interface MoveStep {
  from: string
  to: string
}

export interface RootMovePlan {
  ok: boolean
  reason?: string
  moves: MoveStep[]
}

function clean(path: string): string {
  const normalized = String(path || '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .trim()
  // 层级段会让目标落到预期目录之外（../outside）。返回空串让上层拒绝。
  if (normalized.split('/').some((part) => part === '..')) return ''
  return normalized
}

function dirname(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? '' : path.slice(0, index)
}

/** 旧根下的文件一对一映射到新根；父子/同目录/库根一律拒绝 */
export function planRootMove(paths: string[], fromRaw: string, toRaw: string): RootMovePlan {
  const from = clean(fromRaw)
  const to = clean(toRaw)
  const fail = (reason: string): RootMovePlan => ({ ok: false, reason, moves: [] })
  if (from === '' || from === '/') return fail('不能从库根目录迁移')
  if (to === '' || to === '/') return fail('目标不能是库根目录')
  if (from === to) return fail('新目录和当前目录相同')
  if (to.startsWith(`${from}/`) || from.startsWith(`${to}/`)) {
    return fail('不能迁到当前目录的上级或下级文件夹')
  }
  const moves: MoveStep[] = []
  const seen = new Set<string>()
  for (const raw of paths) {
    const path = clean(raw)
    if (!path.startsWith(`${from}/`)) continue
    const target = `${to}/${path.slice(from.length + 1)}`
    if (seen.has(target)) return fail(`目标路径重复：${target}`)
    seen.add(target)
    moves.push({ from: path, to: target })
  }
  return { ok: true, moves }
}

async function tree(adapter: VaultAdapterLike, root: string): Promise<string[]> {
  if (!(await adapter.exists(root).catch(() => false))) return []
  const out: string[] = []
  const walk = async (dir: string): Promise<void> => {
    const listing = await adapter.list(dir)
    out.push(...listing.files)
    for (const folder of listing.folders) await walk(folder)
  }
  await walk(root)
  return out.sort()
}

async function removeTree(adapter: VaultAdapterLike, root: string): Promise<void> {
  try {
    if (await adapter.exists(root)) await adapter.rmdir(root, true)
  } catch {
    /* 清理失败只影响残留，不改变迁移结果 */
  }
}

export interface RootMoveResult {
  ok: boolean
  moved: number
  message: string
}

/**
 * 执行搬迁：返回 ok 时旧目录已删、指针可以由调用方切换；失败时旧目录还在。
 * progress 用来把「正在搬 3/20」这类进度回给界面。
 */
export async function moveRoot(
  adapter: VaultAdapterLike,
  fromRaw: string,
  toRaw: string,
  progress: (text: string) => void,
): Promise<RootMoveResult> {
  const from = clean(fromRaw)
  const to = clean(toRaw)
  const fail = (message: string): RootMoveResult => ({ ok: false, moved: 0, message })
  let planned: RootMovePlan
  try {
    const existing = await tree(adapter, to)
    if (existing.length > 0) return fail(`「${to}」里已经有文件，请换个空目录`)
    planned = planRootMove(await tree(adapter, from), from, to)
  } catch (error) {
    return fail(`读目录失败：${(error as Error)?.message || '未知错误'}`)
  }
  if (!planned.ok) return fail(planned.reason || '目录不合法')
  if (planned.moves.length === 0) {
    await removeTree(adapter, from)
    return { ok: true, moved: 0, message: '旧目录是空的，已切换' }
  }

  try {
    for (const [i, step] of planned.moves.entries()) {
      progress(`正在搬 ${i + 1}/${planned.moves.length}`)
      const parent = dirname(step.to)
      if (parent !== '' && !(await adapter.exists(parent))) await adapter.mkdir(parent)
      const source = await adapter.readBinary(step.from)
      await adapter.writeBinary(step.to, source)
      /* 读回逐字节比对：只比长度会漏掉同长度的损坏（目标写了别的东西） */
      const copied = await adapter.readBinary(step.to)
      const srcBytes = new Uint8Array(source)
      const copiedBytes = new Uint8Array(copied)
      if (
        copiedBytes.byteLength !== srcBytes.byteLength ||
        !srcBytes.every((byte, index) => byte === copiedBytes[index])
      ) {
        throw new Error(`${step.from} 复制后内容不一致`)
      }
    }
    await removeTree(adapter, from)
    return { ok: true, moved: planned.moves.length, message: `已迁移 ${planned.moves.length} 个文件` }
  } catch (error) {
    await removeTree(adapter, to)
    return fail(`迁移失败：${(error as Error)?.message || '未知错误'}，数据仍在原目录`)
  }
}
