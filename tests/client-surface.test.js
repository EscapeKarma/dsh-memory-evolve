/**
 * 皮肤兼容表面（skin-safe surfaces）。
 *
 * 背景：用户装「皮肤」后主题背景变半透明，插件面板文字直接压在插画上而看不清
 * （issue：记忆 Tab 的 Tab 行 / 警告条 / 文件卡片）。方案 C：
 *   1. 运行期探测主题底色透明度（src/client/surface.ts）；
 *   2. 只有「确实透明」时给 <html> 打 data-me-surface="opaque"，CSS 才切到
 *      内置不透明表面；不透明主题下一像素都不变；
 *   3. 配置项 skinSafeSurfaces（auto/on/off）可覆盖探测结果。
 *
 * 这份测试分两层：纯函数单测（alpha/luminance/决策/写属性）+ 源码与产物契约
 * （CSS 变量重映射、入口调用点、配置项与下拉都在）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildOpaquePalette,
  blendOver,
  OPAQUE_ALPHA_THRESHOLD,
  applySurfaceMode,
  detectSurface,
  parseAlpha,
  parseColor,
  parseLuminance,
  resetSurfaceCache,
  resolveSurfaceMode,
  syncSurface,
  toCssColor,
} from '../src/client/surface.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')

/** 最小 DOM 桩：够 detectSurface 用。 */
function fakeDoc({ background = 'rgba(0, 0, 0, 0)', color = 'rgb(230, 230, 230)' } = {}) {
  const attributes = new Map()
  const probe = {
    style: { cssText: '' },
    setAttribute() {},
    remove() {},
  }
  return {
    attributes,
    body: { appendChild() {} },
    defaultView: {
      getComputedStyle() {
        return { backgroundColor: background, color }
      },
    },
    createElement() {
      return probe
    },
    documentElement: {
      setAttribute(name, value) {
        attributes.set(name, value)
      },
      getAttribute(name) {
        return attributes.get(name) ?? null
      },
    },
  }
}

test('surface：parseAlpha 认得 rgb/rgba/斜杠语法/百分比/transparent', () => {
  assert.equal(parseAlpha('rgb(12, 34, 56)'), 1)
  assert.equal(parseAlpha('rgba(12, 34, 56, 0.4)'), 0.4)
  assert.equal(parseAlpha('rgb(12 34 56 / 25%)'), 0.25)
  assert.equal(parseAlpha('rgb(12 34 56 / 0.7)'), 0.7)
  assert.equal(parseAlpha('transparent'), 0)
  assert.equal(parseAlpha(''), null)
  assert.equal(parseAlpha(null), null)
})

test('surface：parseLuminance 按相对亮度区分深浅', () => {
  assert.ok(parseLuminance('rgb(255, 255, 255)') > 0.9)
  assert.ok(parseLuminance('rgb(0, 0, 0)') < 0.1)
  assert.equal(parseLuminance('nonsense'), null)
})

test('surface：主题透明时判定 opaque，不透明时保持 theme', () => {
  const translucent = detectSurface(fakeDoc({ background: 'rgba(20, 22, 26, 0.35)' }))
  assert.equal(translucent.mode, 'opaque')
  assert.ok(translucent.alpha < OPAQUE_ALPHA_THRESHOLD)

  const solid = detectSurface(fakeDoc({ background: 'rgb(20, 22, 26)' }))
  assert.equal(solid.mode, 'theme')
  assert.equal(solid.alpha, 1)

  const missing = detectSurface(fakeDoc({ background: 'transparent' }))
  assert.equal(missing.mode, 'opaque')

  // 宿主题令牌还没装上时（探针落到哨兵色），不能当成透明皮肤。
  const notInstalled = detectSurface(fakeDoc({ background: 'rgb(1, 2, 3)' }))
  assert.equal(notInstalled.mode, 'theme')
  assert.equal(notInstalled.alpha, null)
})

test('surface：浅色主题判成 light tone，深色主题判成 dark', () => {
  const light = detectSurface(fakeDoc({ background: 'rgba(255,255,255,0.2)', color: 'rgb(17, 24, 39)' }))
  assert.equal(light.tone, 'light')
  const dark = detectSurface(fakeDoc({ background: 'rgba(0,0,0,0.2)', color: 'rgb(230, 230, 230)' }))
  assert.equal(dark.tone, 'dark')
})

test('surface：配置覆盖优先于探测结果，auto 用探测值', () => {
  const detected = { mode: 'opaque', tone: 'dark', alpha: 0.2 }
  assert.equal(resolveSurfaceMode('off', detected).mode, 'theme')
  assert.equal(resolveSurfaceMode('on', detected).mode, 'opaque')
  assert.equal(resolveSurfaceMode('auto', detected).mode, 'opaque')
  assert.equal(resolveSurfaceMode(undefined, detected).mode, 'opaque')
  const solid = { mode: 'theme', tone: 'light', alpha: 1 }
  assert.equal(resolveSurfaceMode('on', solid).mode, 'opaque')
  assert.equal(resolveSurfaceMode('auto', solid).mode, 'theme')
})

test('surface：applySurfaceMode 把模式与色调写到 documentElement', () => {
  const doc = fakeDoc()
  applySurfaceMode(doc, { mode: 'opaque', tone: 'light', alpha: 0.3 })
  assert.equal(doc.documentElement.getAttribute('data-me-surface'), 'opaque')
  assert.equal(doc.documentElement.getAttribute('data-me-surface-tone'), 'light')
  applySurfaceMode(doc, { mode: 'theme', tone: 'dark', alpha: 1 })
  assert.equal(doc.documentElement.getAttribute('data-me-surface'), 'theme')
})

test('surface：syncSurface 端到端（透明主题 + 配置 off 回退成 theme）', () => {
  resetSurfaceCache()
  const doc = fakeDoc({ background: 'rgba(10, 12, 16, 0.25)' })
  const auto = syncSurface(doc, 'auto')
  assert.equal(auto.mode, 'opaque')
  assert.equal(doc.documentElement.getAttribute('data-me-surface'), 'opaque')

  const off = syncSurface(doc, 'off')
  assert.equal(off.mode, 'theme')
  assert.equal(doc.documentElement.getAttribute('data-me-surface'), 'theme')
  resetSurfaceCache()
})

test('surface：主题切换后 syncSurface 重新探测并更新（不再永久缓存）', () => {
  const state = { background: 'rgba(20, 22, 26, 0.35)', color: 'rgb(230, 230, 230)' }
  const attributes = new Map()
  const properties = new Map()
  const probe = { style: { cssText: '', backgroundColor: '' }, setAttribute() {}, remove() {}, parentElement: null }
  const doc = {
    attributes,
    body: { appendChild() {} },
    defaultView: {
      getComputedStyle() {
        return { backgroundColor: state.background, color: state.color }
      },
    },
    createElement() {
      probe.style.backgroundColor = ''
      return probe
    },
    documentElement: {
      style: {
        setProperty(name, value) { properties.set(name, value) },
        removeProperty(name) { properties.delete(name) },
      },
      setAttribute(name, value) { attributes.set(name, value) },
      getAttribute(name) { return attributes.get(name) ?? null },
    },
  }
  const dark = syncSurface(doc, 'auto')
  assert.equal(dark.mode, 'opaque')
  assert.equal(attributes.get('data-me-surface'), 'opaque')
  assert.equal(attributes.get('data-me-surface-tone'), 'dark')

  // 用户切到浅色主题：同一个 document 再同步一次必须跟着变，且清掉旧 --me-*。
  state.background = 'rgb(255, 255, 255)'
  state.color = 'rgb(17, 24, 39)'
  const light = syncSurface(doc, 'auto')
  assert.equal(light.mode, 'theme')
  assert.equal(light.tone, 'light')
  assert.equal(attributes.get('data-me-surface'), 'theme')
  assert.equal(properties.size, 0)
})

test('surface：调色板为空时 applySurfaceMode 退回 theme，不留下空 --me-* 引用', () => {
  const attributes = new Map()
  const properties = new Map()
  const doc = {
    body: null,
    defaultView: { getComputedStyle: () => ({ backgroundColor: 'transparent', color: 'rgb(230, 230, 230)' }) },
    createElement: () => ({ style: { cssText: '', backgroundColor: '' }, setAttribute() {}, remove() {}, parentElement: null }),
    documentElement: {
      style: {
        setProperty(name, value) { properties.set(name, value) },
        removeProperty(name) { properties.delete(name) },
      },
      setAttribute(name, value) { attributes.set(name, value) },
      getAttribute(name) { return attributes.get(name) ?? null },
    },
  }
  applySurfaceMode(doc, { mode: 'opaque', tone: 'dark', alpha: 0.2 })
  assert.equal(attributes.get('data-me-surface'), 'theme')
  assert.equal(properties.size, 0)
})

test('surface：无 document 时不抛错（SSR/测试环境安全）', () => {
  assert.deepEqual(detectSurface(null), { mode: 'theme', tone: 'dark', alpha: null })
  assert.doesNotThrow(() => applySurfaceMode(undefined, { mode: 'opaque', tone: 'dark', alpha: 0 }))
})

test('surface：parseColor 认 rgb/rgba/color(srgb)/transparent，非法返回 null', () => {
  assert.deepEqual(parseColor('rgb(12, 34, 56)'), { r: 12, g: 34, b: 56, a: 1 })
  assert.deepEqual(parseColor('rgba(12, 34, 56, 0.4)'), { r: 12, g: 34, b: 56, a: 0.4 })
  assert.deepEqual(parseColor('rgb(12 34 56 / 25%)'), { r: 12, g: 34, b: 56, a: 0.25 })
  assert.deepEqual(parseColor('color(srgb 0.5 0.25 0 / 0.5)'), { r: 128, g: 64, b: 0, a: 0.5 })
  assert.deepEqual(parseColor('transparent'), { r: 0, g: 0, b: 0, a: 0 })
  assert.equal(parseColor('nonsense'), null)
  assert.equal(parseColor(null), null)
})

test('surface：blendOver 按源覆盖合成半透明色', () => {
  const composited = blendOver({ r: 255, g: 255, b: 255, a: 0.5 }, { r: 0, g: 0, b: 0, a: 1 })
  assert.deepEqual(composited, { r: 128, g: 128, b: 128, a: 1 })
  const stacked = blendOver({ r: 255, g: 255, b: 255, a: 0.5 }, { r: 255, g: 255, b: 255, a: 0.5 })
  assert.equal(stacked.a, 0.75)
  assert.equal(toCssColor({ r: 1, g: 2, b: 3, a: 1 }), 'rgb(1, 2, 3)')
  assert.equal(toCssColor({ r: 1, g: 2, b: 3, a: 0.5 }), 'rgba(1, 2, 3, 0.5)')
})

test('surface：buildOpaquePalette 从主题令牌合成实底，而不是用固定调色板', () => {
  const tokens = {
    '--dsw-alias-bg-base': 'rgba(44, 44, 46, 0.5)',
    '--dsw-alias-bg-layer-1': 'rgba(255, 255, 255, 0.1)',
    '--dsw-alias-interactive-bg-hover': 'rgba(255, 255, 255, 0.07)',
    '--dsw-alias-state-success-primary': 'rgb(34, 197, 94)',
    '--dsw-alias-state-error-primary': 'rgb(229, 72, 77)',
  }
  const probe = {
    style: { cssText: '', backgroundColor: '' },
    setAttribute() {},
    remove() {},
    parentElement: null,
  }
  const doc = {
    body: { appendChild() {} },
    createElement() {
      probe.style.backgroundColor = ''
      return probe
    },
    defaultView: {
      getComputedStyle() {
        const match = /^var\((--[^)]+)\)$/.exec(probe.style.backgroundColor)
        const value = match === null ? 'rgba(0, 0, 0, 0)' : tokens[match[1]] ?? 'rgba(0, 0, 0, 0)'
        return { backgroundColor: value, color: 'rgb(230, 230, 230)' }
      },
    },
  }

  const palette = buildOpaquePalette(doc, 'dark')
  assert.ok(palette !== null)
  // 半透明主题底 → 合成到不透明背景上（深色兜底 rgb(44,44,46)）
  assert.equal(palette.surface, 'rgb(44, 44, 46)')
  // 半透明 raised → 合成结果必须不透明
  assert.match(palette.raised, /^rgb\(/)
  // 语义色按 16% 叠到 theme 底上，得到可读的实底 tint
  assert.match(palette.tintSuccess, /^rgb\(/)
  assert.notEqual(palette.tintSuccess, tokens['--dsw-alias-state-success-primary'])
  assert.notEqual(palette.tintError, tokens['--dsw-alias-state-error-primary'])
  assert.equal(buildOpaquePalette(null, 'dark'), null)
})

test('surface：layers/outline 令牌缺失或透明时不能塌成 surface（边框与卡片层级保留）', () => {
  const tokens = {
    '--dsw-alias-bg-base': 'rgb(21, 21, 23)',
  }
  const probe = {
    style: { cssText: '', backgroundColor: '' },
    setAttribute() {},
    remove() {},
    parentElement: null,
  }
  const doc = {
    body: { appendChild() {} },
    createElement() {
      probe.style.backgroundColor = ''
      return probe
    },
    defaultView: {
      getComputedStyle() {
        const match = /^var\((--[^)]+)\)$/.exec(probe.style.backgroundColor)
        const name = match === null ? null : match[1]
        return {
          backgroundColor: (name !== null && tokens[name] !== undefined) ? tokens[name] : 'rgba(0, 0, 0, 0)',
          color: 'rgb(230, 230, 230)',
          getPropertyValue(token) {
            return tokens[token] ?? ''
          },
        }
      },
    },
  }
  const palette = buildOpaquePalette(doc, 'dark')
  assert.ok(palette !== null)
  assert.notEqual(palette.raised, palette.surface, 'raised 必须与 surface 有层级差')
  assert.notEqual(palette.sunken, palette.surface, 'sunken 必须与 surface 有层级差')
  assert.notEqual(palette.outline, palette.raised, 'outline 必须与 raised 不同（边框可见）')
  assert.match(palette.outline, /^rgb\(/)
  assert.match(palette.raised, /^rgb\(/)
})

test('surface：applySurfaceMode 在 opaque 模式写入 --me-* 实底变量', () => {
  const properties = new Map()
  const doc = {
    attributes: new Map(),
    body: { appendChild() {} },
    defaultView: { getComputedStyle: () => ({ backgroundColor: 'rgba(0,0,0,0.2)', color: 'rgb(230,230,230)' }) },
    createElement: () => ({
      style: { cssText: '', backgroundColor: '' },
      setAttribute() {},
      remove() {},
      parentElement: null,
    }),
    documentElement: {
      style: {
        setProperty(name, value) {
          properties.set(name, value)
        },
        removeProperty(name) {
          properties.delete(name)
        },
      },
      setAttribute(name, value) {
        this.attrs = this.attrs ?? new Map()
        this.attrs.set(name, value)
      },
      getAttribute(name) {
        return (this.attrs ?? new Map()).get(name) ?? null
      },
    },
  }
  applySurfaceMode(doc, { mode: 'opaque', tone: 'dark', alpha: 0.2 })
  assert.equal(doc.documentElement.getAttribute('data-me-surface'), 'opaque')
  for (const name of ['--me-surface', '--me-surface-raised', '--me-outline', '--me-hover']) {
    assert.ok(properties.has(name), `opaque 模式必须写入 ${name}`)
  }
  applySurfaceMode(doc, { mode: 'theme', tone: 'dark', alpha: 1 })
  assert.equal(properties.size, 0, '回到 theme 模式时必须清除 --me-* 变量')
})

test('surface 契约：样式表按 data-me-surface="opaque" 重映射主题令牌', () => {
  const css = read('src/client/styles.css')
  assert.match(css, /:root\[data-me-surface='opaque'\]/)
  assert.match(css, /--dsw-alias-bg-layer-1:\s*var\(--me-surface-raised\)/)
  assert.match(css, /--dsw-alias-bg-base:\s*var\(--me-surface\)/)
  assert.match(css, /--dsw-alias-interactive-bg-hover:\s*var\(--me-hover\)/)
  // 不许再自带第二套调色板：--me-* 只能由 surface.ts 在运行时写入
  assert.ok(!/--me-surface\s*:/.test(css), 'styles.css 不得定义 --me-surface 字面量')
  assert.ok(!/--me-tint-[a-z]+\s*:/.test(css), 'styles.css 不得定义 --me-tint-* 字面量')
  // 颜色只能用主题令牌，不允许裸 hex（阴影 rgba 允许作为 var 回退）
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), 'styles.css 不允许裸 hex 颜色')
  // 覆盖全部插件根容器，新增 Tab 必须同步加进来
  for (const root of ['.mt-panel', '.me-panel', '.coi-root', '.bb-pane', '.pm-root', '.sb-root', '.bm-panel', '.advisor-panel']) {
    assert.ok(css.includes(root), `根容器 ${root} 必须在覆盖清单里`)
  }
  // 设置页嵌在宿主设置弹窗（layer-2 底）里，不能自绘深色壁纸或重映射令牌，
  // 否则会出现「一块独立深色卡片」的割裂感；opaque 兜底只作用于面板/标签页。
  assert.match(css, /\.me-settings-section \*\)/, '设置页必须从 opaque 自绘规则中排除')
  // 警告条与提示条在皮肤下要有实底，不能只靠 color-mix 半透明
  assert.match(css, /\.me-notice-warn[\s\S]{0,200}--me-tint-warn/)
  assert.match(css, /\.mt-warning[\s\S]{0,200}--me-tint-warn/)
})

test('surface 契约：客户端入口在装配时探测、配置加载/变更时重新应用', () => {
  const entry = read('src/client/index.ts')
  assert.match(entry, /import \{ observeSurfaceChanges, syncSurface \} from '\.\/surface\.ts'/)
  assert.match(entry, /syncSurface\(document, surfacePreference\)/)
  assert.match(entry, /observeSurfaceChanges\(document, syncSurfaceNow\)/)
  assert.match(entry, /detail\?\.skinSafeSurfaces/)
  assert.match(entry, /data\.config\?\.skinSafeSurfaces/)
})

test('surface 契约：配置项 skinSafeSurfaces 在主机端有默认值、白名单与校验', () => {
  const host = read('lib/index.js')
  assert.match(host, /skinSafeSurfaces: 'auto'/)
  assert.match(host, /'projectInjectMode', 'dailyInjectMode', 'skinSafeSurfaces'/)
  assert.match(host, /case 'skinSafeSurfaces':/)
  assert.match(host, /value !== 'auto' && value !== 'on' && value !== 'off'/)
})

test('surface 契约：配置面板有下拉，中英文案齐全', () => {
  const view = read('src/client/MemoryQueueView.tsx')
  assert.match(view, /skinSafeSurfaces\?: 'auto' \| 'on' \| 'off'/)
  assert.match(view, /patchDraft\(\{ skinSafeSurfaces:/)
  assert.match(view, /panel\.config\.skinSafeSurfaces\.auto/)
  const dict = read('src/client/index.ts')
  for (const key of ['', '.hint', '.auto', '.on', '.off']) {
    assert.ok(dict.includes(`'panel.config.skinSafeSurfaces${key}'`), `缺少文案键 panel.config.skinSafeSurfaces${key}`)
  }
})

test('surface 契约：产物里带探测与属性切换（防止忘记重建 lib/client.js）', () => {
  const bundle = read('lib/client.js')
  assert.ok(bundle.includes('data-me-surface'), '产物必须含 data-me-surface')
  assert.ok(bundle.includes('data-me-surface-tone'), '产物必须含 data-me-surface-tone')
  assert.ok(bundle.includes('--me-surface-raised'), '产物必须含不透明表面变量')
  assert.ok(bundle.includes('skinSafeSurfaces'), '产物必须含配置键')
})
