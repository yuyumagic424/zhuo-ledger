import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // obsidian 只有类型没有运行时（package.json 的 main 是空串），
    // 凡是 import 了 requestUrl 的模块（license/remote-source 等）走这个替身。
    alias: {
      obsidian: fileURLToPath(new URL('./tests/helpers/obsidian-stub.ts', import.meta.url)),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
})
