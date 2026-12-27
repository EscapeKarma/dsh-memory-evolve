/**
 * tests/package-metadata.test.js — DSH 0.4 插件展示元数据、图标与 #130 数据目录声明。
 *
 * 锁定：
 *   1. 插件页显示名来自 locale/*.json 的 meta.title（不再带 npm 作用域）；
 *      包名本身仍是 @escapekarma49/dsh-memory-evolve，安装与升级不受影响。
 *   2. 插件页图标（assets/icon.svg，manifest.icon）与市场图标（assets/icon-256.png）
 *      都是选定的「年轮新芽」设计，透明底、自包含、可随包发布。
 *   3. package.json 的 dsh.dataDirs（协议 v3）声明默认记忆目录，并通过
 *      resolve.fromSetting 读取 memoryDir 自定义位置、允许主目录外路径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const files = Array.isArray(manifest.files) ? manifest.files : []

/** 与 tests/package-manifest.test.js 同口径的简化覆盖判断（目录/字面路径）。 */
function covered(relPath) {
  return files.some((pattern) => {
    if (pattern.endsWith('/')) return relPath.startsWith(pattern)
    return relPath === pattern
  })
}

test('插件页显示名：中英 locale 都只显示 dsh-memory-evolve，包名不变', () => {
  assert.equal(manifest.name, '@escapekarma49/dsh-memory-evolve', 'npm 包名不改：安装/升级/已存数据都靠它')
  for (const lang of ['en', 'zh']) {
    const rel = `locale/${lang}.json`
    assert.equal(existsSync(join(ROOT, rel)), true, `${rel} 必须存在`)
    assert.equal(covered(rel), true, `${rel} 必须随包发布`)
    const dictionary = JSON.parse(readFileSync(join(ROOT, rel), 'utf8'))
    assert.equal(dictionary.meta?.title, 'dsh-memory-evolve', `${rel} 的 meta.title 应只留插件名`)
    assert.equal(dictionary.meta?.description, undefined, '描述仍由 package.json 提供，不在本次改动范围')
    // DSH readPluginMeta 通过 `${specifier}/locale/${name}` 解析每个语言文件。
    const resolved = import.meta.resolve(`@escapekarma49/dsh-memory-evolve/${rel}`)
    assert.match(resolved, new RegExp(`/${rel.replace('.', '\\.')}$`), `${rel} 必须由 exports 暴露`)
  }
})

test('插件页图标：manifest.icon → 包内自包含 SVG（36×36，透明无底，≤256 KiB）', () => {
  assert.equal(manifest.icon, 'assets/icon.svg')
  assert.equal(manifest.exports?.['./icon'], './assets/icon.svg', '同时保留 ./icon 导出作为回退资源')
  const rel = manifest.icon
  const abs = join(ROOT, rel)
  assert.equal(existsSync(abs), true, `${rel} 必须存在`)
  assert.equal(covered(rel), true, `${rel} 必须随包发布`)
  assert.equal(existsSync(join(ROOT, 'assets', 'icon-256.png')), true, '市场目录引用的 256 PNG 仍必须存在')
  assert.equal(covered('assets/icon-256.png'), true, 'assets/icon-256.png 必须随包发布')
  const size = statSync(abs).size
  assert.ok(size > 0 && size <= 256 * 1024, `图标 ${size} 字节，必须 ≤ 256 KiB`)
  const svg = readFileSync(abs, 'utf8')
  assert.match(svg, /<svg[^>]*\bwidth="36"[^>]*\bheight="36"[^>]*\bviewBox="0 0 36 36"/)
  for (const forbidden of [/<script\b/i, /<style\b/i, /<image\b/i, /<foreignObject\b/i, /<text\b/i, /\son[a-z]+\s*=/i, /<animate\b/i, /<set\b/i]) {
    assert.equal(forbidden.test(svg), false, `图标不得包含 ${forbidden}`)
  }
  assert.equal(/href\s*=\s*["']https?:/i.test(svg), false, '图标必须自包含，不引用远程资源')
  assert.equal(/<rect\b[^>]*\bwidth="36"/i.test(svg), false, '不画铺满的底色块，由插件页底座负责')
  // 渐变 id 唯一且所有 url(#id) 引用都能解析（年轮外环 + 新芽叶片各一）。
  const ids = [...svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(ids.sort(), ['me-leaf', 'me-ring-outer'])
  for (const ref of [...svg.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1])) {
    assert.ok(ids.includes(ref), `引用了不存在的渐变 ${ref}`)
  }
})

test('市场图标：assets/icon-256.png 为 256×256 RGBA 透明 PNG，与插件页图标同源', () => {
  const png = readFileSync(join(ROOT, 'assets', 'icon-256.png'))
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG 签名')
  assert.equal(png.toString('ascii', 12, 16), 'IHDR')
  assert.equal(png.readUInt32BE(16), 256, '宽度')
  assert.equal(png.readUInt32BE(20), 256, '高度')
  assert.equal(png[25], 6, '颜色类型应为 RGBA（透明底）')
  assert.ok(png.length <= 256 * 1024, '市场图标同样不超过 256 KiB')
})

test('#130 dsh.dataDirs：协议 v3 声明默认 $DSH_HOME/memories，并读取 memoryDir 自定义位置', () => {
  assert.equal(manifest.dsh?.dataDirsVersion, 3, 'fromSetting / allowOutsideHome 需要协议 v3')
  const dirs = manifest.dsh?.dataDirs
  assert.ok(Array.isArray(dirs) && dirs.length === 1, '当前只有 memories 一个数据目录声明')
  const area = dirs[0]
  assert.equal(area.id, 'memory-evolve-data')
  assert.equal(area.root, 'dshHome')
  assert.equal(area.path, 'memories')
  assert.equal(area.role, 'config')
  assert.equal(area.resolve?.fromSetting, 'memoryDir', '读取插件配置项 memoryDir')
  assert.equal(area.allowOutsideHome, true, 'memoryDir 可被用户指到主目录之外')
  assert.ok(typeof area.label?.zh === 'string' && area.label.zh.length > 0)
  assert.ok(typeof area.label?.en === 'string' && area.label.en.length > 0)
  // dsh-data-dirs validate: 本地化 label 的每个值 1..40 字符。
  for (const [lang, label] of Object.entries(area.label)) {
    assert.ok(label.length >= 1 && label.length <= 40, `label.${lang} 长度 ${label.length} 应在 1..40`)
  }
  assert.ok(Array.isArray(area.exclude), '可重建缓存必须排除在备份之外')
  assert.ok(area.exclude.includes('search-docs-index.json'), '搜索索引是可重建缓存')
  assert.ok(area.exclude.includes('*.tmp*'), '原子写临时文件不得进入备份')
})
