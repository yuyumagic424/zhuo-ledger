/**
 * 文件夹选择器（ui/folder-pick.ts）
 *
 * 与 bz Reader 同一套：只给目录清单让人挑，不设输入框。库里的路径有口径
 * （分隔符、首尾斜杠、大小写），手打十有八九拼错，错了还不报错——文件写到别处。
 * FuzzySuggestModal 自带搜索、上下键与 Esc，和 Ctrl+O 快速切换同一手感。
 */
import { FuzzySuggestModal, TFolder, type App } from 'obsidian'

export class FolderPickModal extends FuzzySuggestModal<TFolder> {
  private resolve: (value: string | null) => void = () => undefined
  private settled = false
  private cancelTimer: number | null = null

  constructor(app: App, private readonly current: string) {
    super(app)
    this.setPlaceholder('选择文件夹…（库根目录在最上面）')
  }

  pick(): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      this.resolve = resolve
      this.open()
    })
  }

  getItems(): TFolder[] {
    const folders = this.app.vault
      .getAllLoadedFiles()
      .filter((file): file is TFolder => file instanceof TFolder)
    return folders.sort((a, b) => a.path.localeCompare(b.path))
  }

  getItemText(folder: TFolder): string {
    const path = folder.path || '/'
    return path === this.current ? `${path}（当前）` : path
  }

  onChooseItem(folder: TFolder): void {
    this.settle(folder.path || '/')
  }

  override onClose(): void {
    super.onClose()
    /* Obsidian 先 close 再 onChooseItem，且在同一调用栈：这里不能立刻 settle(null)，
       否则点选会被自己的取消吞掉。真取消时没有 onChooseItem，下一拍才交给调用方。 */
    if (this.cancelTimer !== null) window.clearTimeout(this.cancelTimer)
    this.cancelTimer = window.setTimeout(() => this.settle(null), 0)
  }

  private settle(value: string | null): void {
    if (this.settled) return
    this.settled = true
    if (this.cancelTimer !== null) {
      window.clearTimeout(this.cancelTimer)
      this.cancelTimer = null
    }
    this.resolve(value)
  }
}

/** 选中的路径：库根是空串（写进设置里更安全，'/' 会被路径校验挡掉） */
export function pickFolder(app: App, current: string): Promise<string | null> {
  return new FolderPickModal(app, current).pick().then((path) =>
    path === null ? null : path === '/' ? '' : path,
  )
}

export function folderLabel(dir: string): string {
  return dir === '' || dir === '/' ? '库根目录' : dir
}
