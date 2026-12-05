/**
 * 停用名单的下载通道（IO 层）。
 *
 * core 的 `license/revoked` 不 import obsidian，所以真正的 `requestUrl`
 * 在这里注入。为什么不用 `fetch`：Obsidian 渲染进程有 CORS 限制，GitHub raw
 * 与码云 raw 都不带 CORS 头，`fetch` 会被浏览器拦掉；`requestUrl` 走主进程。
 *
 * 失败要分两种（2026-11-28）：本机没网 / 源不可达。设置页对这两句话给的
 * 下一步完全不同，所以这里不吞掉异常，交给 `revokedFailureOf` 归类。
 */

import { requestUrl } from 'obsidian'

import {
  revokedFailureOf,
  type RevokedHttp,
  type RevokedHttpError,
} from '../license/revoked'
import { noteServerDateHeader } from '../license/trusted-clock'

/** 拉一条 URL 的文本；对象 = 失败原因；null = 没拿到（保留给「没有网络」的默认通道） */
export function createRevokedHttp(): RevokedHttp {
  return async (url: string, timeoutMs: number): Promise<string | RevokedHttpError | null> => {
    let timer: number | null = null
    try {
      /* 超时算源不可达：本机没网时通常直接报错，不会拖满超时 */
      const timeout = new Promise<RevokedHttpError>((resolve) => {
        timer = window.setTimeout(() => resolve({ error: 'source' }), timeoutMs)
      })
      const req = requestUrl({ url, method: 'GET', throw: false })
        .then((resp) => {
          if (!resp || resp.status < 200 || resp.status >= 300) {
            return {
              error:
                typeof navigator !== 'undefined' && navigator.onLine === false
                  ? ('offline' as const)
                  : ('source' as const),
            }
          }
          /* 核对名单每天都会联网，顺带把服务器时间灌进可信时钟：
             这是「本地时间被调过」的一条免费校准通道，不额外发请求。 */
          noteServerDateHeader(resp.headers)
          return resp.text
        })
        .catch((error: unknown) => ({ error: revokedFailureOf(error) }))
      return await Promise.race([req, timeout])
    } catch (error) {
      return { error: revokedFailureOf(error) }
    } finally {
      if (timer !== null) window.clearTimeout(timer)
    }
  }
}
