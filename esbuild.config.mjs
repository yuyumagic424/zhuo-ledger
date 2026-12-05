import esbuild from 'esbuild'
import process from 'node:process'

const mode = process.argv[2] ?? 'once'
const prod = mode === 'production'

await esbuild.build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  external: ['obsidian', 'electron'],
  format: 'cjs',
  target: 'es2018',
  platform: 'browser',
  logLevel: 'info',
  sourcemap: prod ? false : 'inline',
  treeShaking: true,
  /* 赞赏码是构建期 dataurl 内联的 png：弹窗直接拿字符串塞给 <img>，
     不去 vault 里读文件（没有库权限也能显示） */
  loader: { '.png': 'dataurl' },
  outfile: 'main.js',
  minify: prod,
})

console.log(`built main.js (${mode})`)
