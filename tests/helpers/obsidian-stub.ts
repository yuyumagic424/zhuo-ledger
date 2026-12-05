/**
 * `obsidian` 的测试替身。
 *
 * 那个包只有类型、没有运行时（package.json 的 main 是空串），谁在测试里
 * import 了带运行时依赖它的模块，Vite 就会解析失败。这里只补「模块顶层
 * 就要拿到」的那几个入口；真实的 `requestUrl` 走宿主主进程，测试里一律
 * 换成注入的假通道，所以下面这个实现**故意抛错**——万一有用例漏了注入，
 * 报错比悄悄打真网络好查。
 */

export function requestUrl(): Promise<never> {
  return Promise.reject(new Error('requestUrl 不该在测试里被调用：请用 _setXxxHttpForTests 注入'))
}

/** 有些模块顶层会读 Platform；测试里当桌面端 */
export const Platform = { isDesktop: true, isMobile: false, isMobileApp: false }
