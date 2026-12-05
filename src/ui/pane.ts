/**
 * 单页外壳里的「副界面」基类。
 *
 * 以前每个界面自己是一个 ItemView：主面板、账单、分析、对话、审核各占一个标签页，
 * 顶栏里换页面等于换标签页，手机上还得来回滑标签。现在只有一个外壳视图，
 * 这五个界面变成它内部的 pane，切换只换显示，不换标签页。
 *
 * 所以它们不再继承 ItemView（那需要 leaf），而是继承这个只有 contentEl 的小基类。
 * 保留 `contentEl` 这个字段名是故意的：五个界面里 `this.contentEl` 出现几十次，
 * 改名只会制造噪音，真正的改动是「谁给这个元素」——以前是 leaf，现在是外壳。
 *
 * 继承 Component 是为了 `MarkdownRenderer.render(..., this)` 和 `registerDomEvent`：
 * 对话页要把 Markdown 渲染成 DOM，渲染器要一个 Component 来挂清理逻辑，
 * 传一个裸对象进去，表格和代码块的事件就没人回收了。
 */

import { Component, type App } from 'obsidian'

import type BzBillPlugin from '../main'

export type PaneId = 'home' | 'bills' | 'insight' | 'chat' | 'review' | 'settings'

/** 外壳提供给 pane 的能力：换页。pane 不直接碰 leaf，否则又会退化成多标签页 */
export interface ShellHost {
  go(pane: PaneId): void
}

export abstract class Pane extends Component {
  protected readonly plugin: BzBillPlugin
  protected readonly host: ShellHost
  /** 这个 pane 的根元素，由外壳创建并常驻 */
  readonly contentEl: HTMLElement

  constructor(plugin: BzBillPlugin, host: ShellHost, contentEl: HTMLElement) {
    super()
    this.plugin = plugin
    this.host = host
    this.contentEl = contentEl
  }

  /** ItemView 上叫 app，界面代码里用了 `this.app.vault`，换个名字等于改一堆调用点 */
  get app(): App {
    return this.plugin.app
  }

  /** 第一次显示时调用 */
  abstract onOpen(): Promise<void> | void

  /** 再次切回来时调用，默认重跑 onOpen */
  async refresh(): Promise<void> {
    await this.onOpen()
  }

  override onunload(): void {
    this.contentEl.empty()
  }
}
