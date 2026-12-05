/**
 * 更新提示条（外壳顶栏下面一条细提示）。
 *
 * 与 bz Reader 同一条口径（2026-11-26 定的）：**不用全屏遮罩弹窗**。
 *   · 遮罩会把正在记账的人按停，更新本来就不该按停用户；
 *   · 弹窗只有一个出口，用户想更新还得自己摸到设置页找「检查更新」。
 *
 * 出现条件只有一条：线上比本机新，且这一版还没被「忽略」过。判重记录在
 * `bz-bill:update-check:v1` 的 notified 里（见 license/plugin-update）；
 * 忽略 0.0.2 之后 0.0.3 发布仍会出现——那是另一个新版本。
 *
 * 三颗按钮：看日志 / 去下载 / 忽略这一版。日志在本地缓存里也有，
 * 所以「看日志」不用等联网。
 */

import { MARKET_QUERY, RELEASE_URL, openExternalUrl } from '../data/links'
import { openPluginMarket } from '../core/plugin-market'
import { dismissUpdate, hasUpdate, readUpdateState } from '../license/plugin-update'
import { t } from '../i18n/strings'
import type { App } from 'obsidian'
import { button } from './kit'

/**
 * 升级后要不要自动打开更新日志。
 *
 * 与 Reader 同一口径：**每个版本只弹一次**，看过哪一版记在 data.json
 * （changelogSeenVersion，每台设备一份，不随库同步）。
 * 没记过也算要弹——新装用户第一次就该看到这版改了什么。
 * 拿不到本机版本号时不弹：manifest 还没读到时弹一扇空窗只会吓人。
 */
export function shouldAutoOpenChangelog(current: string, seen: string): boolean {
  const now = String(current ?? '').trim()
  if (now === '') return false
  return now !== String(seen ?? '').trim()
}

/** 这一版该不该提示：本机版本非空、线上更新、这一版还没被忽略 */
export function shouldShowUpdateBar(current: string, latest: string, notified: string): boolean {
  const v = String(latest || '').trim()
  if (!String(current || '').trim() || !v) return false
  return hasUpdate(current, v) && notified !== v
}

/**
 * 按当前状态算一次：没有可提示的更新时返回 null。
 *
 * 只读本地状态，不发请求——这个函数在外壳每次重绘时都会跑。
 */
export function liveUpdateBar(current: string): { latest: string } | null {
  const state = readUpdateState()
  if (!shouldShowUpdateBar(current, state.latest, state.notified)) return null
  return { latest: state.latest }
}

/**
 * 把提示条插到 `before` 前面（`before` 为空则追加到末尾）。
 *
 * 返回是否真的插上了：没有更新时什么都不做，外壳的布局也不变。
 */
export function mountUpdateBar(
  host: HTMLElement,
  before: HTMLElement | null,
  current: string,
  app: App,
): boolean {
  const live = liveUpdateBar(current)
  if (!live) return false

  const bar = host.createDiv({ cls: 'bz-updbar' })
  const text = bar.createSpan({ cls: 'bz-updbar-txt' })
  text.createSpan({ cls: 'bz-updbar-title', text: t('update.banner', { latest: live.latest }) })
  text.createSpan({ cls: 'bz-updbar-now', text: t('update.current', { now: current }) })

  const acts = bar.createSpan({ cls: 'bz-updbar-acts' })
  button(acts, {
    label: t('update.market'),
    size: 'sm',
    variant: 'accent',
    onClick: () => openPluginMarket(app, MARKET_QUERY),
  })
  button(acts, {
    label: t('update.github'),
    size: 'sm',
    onClick: () => openExternalUrl(RELEASE_URL),
  })
  button(acts, {
    label: t('update.ignore'),
    size: 'sm',
    variant: 'quiet',
    cls: 'bz-updbar-ignore',
    onClick: () => {
      /* 只改 notified，checkedAt / latest 原样留着——它们还被试用码判定用着，
         顺手清掉会让已激活的试用码在下次联网前变成「需要联网确认」。 */
      dismissUpdate(live.latest)
      bar.remove()
    },
  })

  if (before?.parentElement === host) host.insertBefore(bar, before)
  return true
}
