/**
 * 图表渲染：Chartist 2.4 的薄封装。
 *
 * 为什么封装而不是各处直接调：
 * 1. 三张图（横条 / 折线 / 环形）的轴距、截断、图例必须长得一样；
 * 2. Chartist 会挂 ResizeObserver，视图重绘时必须显式 `destroy()`，
 *    否则每刷新一次就多一个观察器；
 * 3. 配色走 CSS 变量，明暗主题自动跟随，JS 里不出现任何色值。
 *
 * 这里只画。数据从 `core/chart` 来，模型碰不到。
 */

import { barChart, lineChart, pieChart } from 'chartist'

import { t } from '../i18n/strings'
import { percentShares } from '../core/chart/percent'
import type { ChartPayload } from '../core/chart'

/** 横轴标签最多占几个全角字：再多会把左侧轴挤没 */
const MAX_LABEL_CHARS = 5

/** 各形态的默认高度（px） */
const DEFAULT_HEIGHT: Record<string, number> = {
  'bar-horizontal': 168,
  line: 176,
  // 和 CSS 里的 flex 宽度对齐，才是正圆
  donut: 168,
}

/** 只要 `destroy()`，不引 Chartist 的泛型 */
interface ChartInstance {
  destroy: () => void
}

/** 中文标签按「字」截断，不按 UTF-16 码元切（emoji 商户名会碎） */
function truncate(label: string, max = MAX_LABEL_CHARS): string {
  const chars = [...label]
  if (chars.length <= max) return label
  return `${chars.slice(0, max).join('')}…`
}

/** 1,234.56 —— 图表里的金额，不带「元」，单位在标题旁 */
function money(yuan: number): string {
  return yuan.toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

function draw(payload: ChartPayload, plot: HTMLElement): ChartInstance {
  if (payload.form === 'line') {
    return lineChart(
      plot,
      { labels: payload.labels, series: payload.series },
      {
        showPoint: true,
        showArea: true,
        chartPadding: { top: 18, right: 14, bottom: 4, left: 0 },
        axisY: { offset: 40 },
      },
    )
  }

  if (payload.form === 'donut') {
    return pieChart(
      plot,
      { labels: payload.labels, series: payload.series[0] ?? [] },
      {
        donut: true,
        donutWidth: 30,
        // 环上不出字：1% 的退款扇区放不下标签，挤在一起谁也读不了。
        // 数字和图例由下面自己画。
        showLabel: false,
      },
    )
  }

  // 刻度密度按实际宽度定：手机 320px 的绘图区只放得下 2-3 个刻度，
  // 固定 110px 会挤成只剩一个「0」
  const plotWidth = plot.clientWidth || 600
  const tickGap = plotWidth < 420 ? 64 : 110

  return barChart(
    plot,
    { labels: payload.labels.map((label) => truncate(label)), series: payload.series },
    {
      horizontalBars: true,
      // 大值在上：默认是反的，读起来像从下往上长
      reverseData: true,
      chartPadding: { top: 4, right: 40, bottom: 4, left: 0 },
      axisY: { offset: 84 },
      axisX: { scaleMinSpace: tickGap },
    },
  )
}

/**
 * 图例。
 *
 * 折线不画：横轴已经是月份，再加一行图例只是重复。
 * 横条要画：轴上的标签被截断了，完整名字和金额得有个地方落。
 * 环形要画：环上没有字，不看图例等于没信息。
 */
/**
 * 图例百分比：最大余数法凑成整 100。
 *
 * 各自 `Math.round` 时，95 + 1 + 5 = 101，同一张图上三块加起来超过整体，
 * 用户会以为金额算错了。实现放在 core 里，测试直接打它。
 */
function renderLegend(wrap: HTMLElement, payload: ChartPayload): void {
  if (payload.form === 'line') return

  const values = payload.series[0] ?? []
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0)
  const shares = percentShares(values)

  const legend = wrap.createDiv({ cls: 'bz-chart-legend' })
  payload.labels.forEach((label, index) => {
    const value = values[index] ?? 0
    const row = legend.createDiv({ cls: 'bz-chart-legend-row' })
    row.dataset.series = String(index)

    row.createSpan({ cls: 'bz-chart-dot' })
    row.createSpan({ cls: 'bz-chart-legend-label', text: label })
    row.createSpan({ cls: 'bz-chart-legend-value', text: money(value) })

    if (total > 0) {
      row.createSpan({
        cls: 'bz-chart-legend-share',
        text: `${shares[index] ?? 0}%`,
      })
    }
  })
}

/**
 * 往宿主里画一张图，返回清理函数。
 *
 * 调用方（视图）在 `render()` 开头必须把上一轮返回的函数都跑一遍，
 * 否则 Chartist 的尺寸监听会一直挂在已经拆掉的 DOM 上。
 */
export function renderChart(
  host: HTMLElement,
  payload: ChartPayload,
  options: { height?: number } = {},
): () => void {
  const wrap = host.createDiv({ cls: 'bz-chart' })
  wrap.dataset.form = payload.form

  const head = wrap.createDiv({ cls: 'bz-chart-head' })
  head.createSpan({ cls: 'bz-chart-title', text: payload.title })
  head.createSpan({ cls: 'bz-chart-unit', text: payload.unit })

  // 画布和图例包一层：环形图要左右并排（一个 188px 高的圆 + 三行图例
  // 上下摆起来能吃掉半屏），横条则保持上下
  const body = wrap.createDiv({ cls: 'bz-chart-body' })

  const plot = body.createDiv({ cls: 'bz-chart-plot' })
  plot.style.height = `${options.height ?? DEFAULT_HEIGHT[payload.form] ?? 168}px`

  let instance: ChartInstance | null = null
  try {
    instance = draw(payload, plot)
  } catch {
    // 画不出来就留一块说明，别让整条消息跟着炸
    plot.addClass('is-error')
    plot.setText(t('chart.fail'))
    return () => undefined
  }

  renderLegend(body, payload)

  return () => {
    try {
      instance?.destroy()
    } catch {
      // 容器已经先被移除时 destroy 会抛，忽略即可
    }
  }
}
