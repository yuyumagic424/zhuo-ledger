/**
 * 打开的弹窗登记表。
 *
 * 宿主不会因为插件被禁用 / 重载就替我们关掉还开着的 Modal——2026-11-30 真机
 * 就撞上：改完代码 reload，旧日志窗还挂在页面上，里面的统计数字是旧代码算的，
 * 看着像插件没生效。`onunload` 里统一 close 一次，重载后干净的只剩新实例。
 *
 * 只登记「用户会停留」的那几扇窗（日志 / 支持 / 导入预览 / 记一笔）；
 * ConfirmModal 是一问一答的短命窗，关得快，不占这份登记。
 */

import type { Modal } from 'obsidian'

const open = new Set<Modal>()

/** 打开时登记（返回注销函数，给 onClose 用） */
export function trackModal(modal: Modal): () => void {
  open.add(modal)
  return () => {
    open.delete(modal)
  }
}

/** 插件卸载 / 禁用时调用：把还开着的窗全部关掉 */
export function closeTrackedModals(): void {
  for (const modal of [...open]) {
    try {
      modal.close()
    } catch {
      /* 已经关掉的实例再 close 可能抛；这里只求尽量干净 */
    }
  }
  open.clear()
}
