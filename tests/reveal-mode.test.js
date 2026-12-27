import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  REVEAL_MODES,
  hasFileAssociation,
  planReveal,
  resetAssociationCache,
} from '../lib/reveal.js'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const tempFile = (name) => join(ROOT, 'tests', name)

test('planReveal：Windows 无关联的 .md 自动改记事本，不再静默失败', () => {
  resetAssociationCache()
  const regMissing = () => ({ status: 1, stdout: '', stderr: '' })
  const plan = planReveal(tempFile('reveal-mode.test.js'), 'open', {
    platform: 'win32',
    run: regMissing,
  })
  assert.equal(plan.command, 'notepad.exe')
  assert.equal(plan.kind, 'notepad')
  assert.equal(plan.reason, 'no-association')
})

test('planReveal：Windows 有关联时走系统默认程序（cmd start）', () => {
  resetAssociationCache()
  const regHit = () => ({ status: 0, stdout: '(Default)    REG_SZ    MarkdownFile\n', stderr: '' })
  const plan = planReveal(tempFile('reveal-mode.test.js'), 'open', { platform: 'win32', run: regHit })
  assert.equal(plan.command, 'cmd')
  assert.deepEqual(plan.args.slice(0, 3), ['/c', 'start', ''])
  assert.equal(plan.kind, 'open')
})

test('planReveal：select 用 explorer /select 定位文件，任何扩展名都能开窗', () => {
  const plan = planReveal(tempFile('reveal-mode.test.js'), 'select', { platform: 'win32' })
  assert.equal(plan.command, 'explorer')
  assert.equal(plan.kind, 'select')
  assert.match(plan.args[0], /^\/select,".*"$/)
})

test('planReveal：notepad 模式显式用记事本；目录仍用 explorer', () => {
  const filePlan = planReveal(tempFile('reveal-mode.test.js'), 'notepad', { platform: 'win32' })
  assert.equal(filePlan.command, 'notepad.exe')
  const dirPlan = planReveal(join(ROOT, 'tests'), 'notepad', { platform: 'win32' })
  assert.equal(dirPlan.command, 'explorer')
  assert.equal(dirPlan.kind, 'select')
})

test('planReveal：目录在 open/select 下都用 explorer 打开', () => {
  const openPlan = planReveal(join(ROOT, 'tests'), 'open', { platform: 'win32' })
  assert.equal(openPlan.command, 'explorer')
  assert.equal(openPlan.kind, 'open')
})

test('planReveal：macOS 用 open -R 定位、open 直接打开', () => {
  const selectPlan = planReveal('/tmp/a.md', 'select', { platform: 'darwin' })
  assert.deepEqual(selectPlan.args, ['-R', '/tmp/a.md'])
  const openPlan = planReveal('/tmp/a.md', 'open', { platform: 'darwin' })
  assert.deepEqual(openPlan.args, ['/tmp/a.md'])
})

test('hasFileAssociation：UserChoice 命中即视为有关联，且按扩展名缓存', () => {
  resetAssociationCache()
  let calls = 0
  const run = () => {
    calls += 1
    return { status: 0, stdout: 'ProgId    REG_SZ    AppX123\n', stderr: '' }
  }
  assert.equal(hasFileAssociation('C:\\a\\b.md', { platform: 'win32', run }), true)
  assert.equal(hasFileAssociation('C:\\c\\d.md', { platform: 'win32', run }), true)
  assert.equal(calls, 1, '同一扩展名只探测一次')
  assert.equal(hasFileAssociation('C:\\e\\f', { platform: 'win32', run }), false, '无扩展名视为无关联')
})

test('hasFileAssociation：非 Windows 平台直接视为有关联（不做 reg 探测）', () => {
  const run = () => {
    throw new Error('不该调用 reg')
  }
  assert.equal(hasFileAssociation('/tmp/a.md', { platform: 'linux', run }), true)
})

test('REVEAL_MODES 覆盖三种动作', () => {
  assert.deepEqual([...REVEAL_MODES].sort(), ['notepad', 'open', 'select'])
})

test('源码契约：api 校验 mode 并回传实际动作，面板只留预览与打开两个入口', () => {
  const api = read('lib/api.js')
  assert.match(api, /REVEAL_MODES\.includes\(mode\)/)
  assert.match(api, /mode: info\?\.kind \?\? mode/)
  const view = read('src/client/MemoryTabView.tsx')
  // 0.7.6 起面板主按钮是「预览」（宿主读文件、自己渲染），外部打开降为次要入口。
  assert.match(view, /t\('memoryTab\.preview'\)/)
  // 预览是普通按钮：主色按钮会和左侧选中的标签页混成「两个都亮着」。
  assert.doesNotMatch(view, /className="mt-btn mt-btn-primary"[^>]*openPreview/)
  // 宿主没重启时后端没有这个路由，必须给出可操作的提示而不是 404 原文。
  assert.match(view, /error\.status === 404/)
  assert.match(view, /memoryTab\.previewServerOutdated/)
  // 0.7.10：从无控制台宿主起的 explorer 窗口到不了前台，「在文件夹中显示」
  // 永远像坏按钮，整个入口移除（后端 select 模式保留，供其它调用方）。
  assert.doesNotMatch(view, /openWithSystem\(activeRow, 'select'\)/)
  assert.doesNotMatch(view, /memoryTab\.revealInFolder/)
  assert.match(view, /openWithSystem\(activeRow, 'open'\)/)
  assert.match(view, /memoryTab\.openedNotepadFallback/)
  const i18n = read('src/client/index.ts')
  for (const key of ['memoryTab.openNotepad', 'memoryTab.revealed', 'memoryTab.openedNotepad']) {
    assert.ok(i18n.includes(`'${key}'`), `缺少文案 ${key}`)
  }
})
