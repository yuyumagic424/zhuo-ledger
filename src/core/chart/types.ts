/**
 * 图表的类型契约。
 *
 * 分两层：
 * - `ChartSpec`：模型能说的全部内容。只有「要哪张图、几条、什么标题」，
 *   **没有数字**。模型改不了账本，也就画不错图。
 * - `ChartPayload`：本地算好、交给渲染层的结果。金额已经换成「元」，
 *   仅用于显示；账本里存的仍然是整数分。
 */

/** 语义化的图种。模型只认这四个词，不认图形类型 */
export type ChartKind = 'categories' | 'months' | 'merchants' | 'flow'

/** 画成什么形状。由图种固定，模型不能选 */
export type ChartForm = 'bar-horizontal' | 'line' | 'donut'

export interface ChartSpec {
  kind: ChartKind
  /** 取前几条；缺省按图种给默认值 */
  limit?: number
  /** 图上方的一句话标题 */
  title?: string
}

export interface ChartPayload {
  kind: ChartKind
  form: ChartForm
  title: string
  labels: string[]
  /** 一条或多条序列，数值单位是「元」 */
  series: number[][]
  unit: string
}
