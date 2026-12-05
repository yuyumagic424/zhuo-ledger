/* ============================================================
 * bz bill · 版本号比较（src/core/version.ts）
 *
 * 两处要用：
 *   · 更新检查判断「线上这一版比本机新吗」（license/plugin-update）；
 *   · 试用码判断「本机是不是就是最新版」（license/entitlement 的版本门）。
 *
 * 为什么不能按字符串比：`0.1.10` 会被判成比 `0.1.9` 旧，于是升级永远
 * 等不到提示（反而更难查：界面一切正常，只是「更新日志不见了」）。
 *
 * 与 bz Reader / bz Review 同一份实现，三个仓逐行一致。
 * ============================================================ */

export function normalizeVersion(v: string | null | undefined): string {
  return String(v ?? '')
    .trim()
    .replace(/^v/i, '')
    .trim()
}

function segments(v: string): number[] {
  const out: number[] = []
  for (const part of v.split(/[.\-+]/)) {
    const n = Number(part)
    if (Number.isFinite(n) && part.trim() !== '') out.push(n)
  }
  return out
}

interface ParsedVersion {
  nums: number[]
  /** 预发布标记（beta.1 / rc2），空串 = 正式版 */
  pre: string
}

/**
 * 版本号拆成「数字段 + 预发布标记」。
 *
 * 不能把 `-beta.1` 当成多出来的一段数字：那样 `1.7.0-beta.1` 会比 `1.7.0`
 * 大，试用码判定会把升级到正式版的用户锁在门外，更新检查还会催人升到
 * 更旧的 beta。预发布标记只影响同号之间的大小：正式版更大。
 */
function parseVersion(v: string): ParsedVersion {
  const s = normalizeVersion(v).split('+')[0] ?? ''
  const m = s.match(/^(\d+(?:\.\d+)*)(?:[-.](.*))?$/)
  const head = m?.[1]
  if (!m || head === undefined) return { nums: segments(s), pre: '' }
  return {
    nums: head.split('.').map((n) => Number(n)),
    pre: (m[2] ?? '').trim().toLowerCase(),
  }
}

export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  const len = Math.max(pa.nums.length, pb.nums.length)
  for (let i = 0; i < len; i += 1) {
    const diff = (pa.nums[i] ?? 0) - (pb.nums[i] ?? 0)
    if (diff) return diff > 0 ? 1 : -1
  }
  if (pa.pre === pb.pre) return 0
  if (!pa.pre) return 1
  if (!pb.pre) return -1
  return pa.pre > pb.pre ? 1 : -1
}
