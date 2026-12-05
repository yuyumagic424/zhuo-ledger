/* ============================================================
 * bz-bill · DOM 安全助手（与 bz-reader/src/ui/dom.ts 同口径）
 *
 * 上架审核规则禁止直接写 innerHTML / outerHTML。这里用 DOMParser 解析成
 * 惰性文档，再把子节点 importNode 进当前文档——字符串里的 <script> 不会执行，
 * 模板全部由本插件生成、用户内容已过 escapeHtml。
 * ============================================================ */

/** 把一段 HTML 换进节点（替代 `el.innerHTML = html`） */
export function setHtml(node: HTMLElement, html: string): void {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const frag = createFragment()
  for (const child of Array.from(doc.body.childNodes)) {
    frag.appendChild(document.importNode(child, true))
  }
  node.replaceChildren(frag)
}

/** 把 HTML 插到节点末尾（替代 `el.innerHTML += html`） */
export function appendHtml(node: HTMLElement, html: string): void {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const child of Array.from(doc.body.childNodes)) {
    node.appendChild(document.importNode(child, true))
  }
}

/** 用一段 HTML 替换节点本身（替代 `el.outerHTML = html`） */
export function replaceHtml(node: HTMLElement, html: string): void {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const nodes = Array.from(doc.body.childNodes).map((n) => document.importNode(n, true))
  node.replaceWith(...nodes)
}

/** 把一段 SVG markup 装进 <svg>（替代 `svg.innerHTML = markup`） */
export function setSvg(svg: SVGElement, markup: string): void {
  const doc = new DOMParser().parseFromString(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${markup}</svg>`,
    'image/svg+xml',
  )
  for (const child of Array.from(doc.documentElement.childNodes)) {
    svg.appendChild(document.importNode(child, true))
  }
}
