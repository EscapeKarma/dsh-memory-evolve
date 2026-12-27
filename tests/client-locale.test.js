/**
 * issue #107 回归：插件内手写的中英双语面板必须跟随 DSH 的「设置 → 语言」。
 *
 * 以前这些面板直接读 navigator.language（Windows/浏览器语言），而且
 * PromptView / CoIView 等还在模块加载时就缓存了语言，导致 DSH 切换为英文后
 * Advisor、提示词库、COI 调度等部分界面仍然是中文。本测试守住：
 *   1. 共享 ui-locale 以 DSH 的 active locale id 为准（zh* → 中文，其余 → 英文）；
 *   2. 客户端入口启动时同步一次，并订阅 ctx.locale 的后续变化；
 *   3. 受影响组件不再直接读 navigator.language，也不再在模块级缓存语言；
 *   4. 构建产物包含 locale 订阅标记，源码里已无 navigator.language 取词。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isEnglishUi, setActiveUiLocale, uiLang } from '../src/client/ui-locale.ts'
import { tr } from '../src/client/advisor/advisor-locale.ts'

const ROOT = join(import.meta.dirname, '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

test('ui-locale：按 DSH active locale 选择中/英字典', () => {
  setActiveUiLocale('zh-CN')
  assert.equal(uiLang(), 'zh')
  assert.equal(isEnglishUi(), false)

  setActiveUiLocale('zh-Hans-CN')
  assert.equal(uiLang(), 'zh')

  setActiveUiLocale('en-US')
  assert.equal(uiLang(), 'en')
  assert.equal(isEnglishUi(), true)

  // 插件只有 zh/en 两套字典：非中文的 DSH 语言沿用宿主兜底到英文
  setActiveUiLocale('ja-JP')
  assert.equal(uiLang(), 'en')

  setActiveUiLocale(null)
  assert.equal(uiLang(), 'en')
})

test('客户端入口：启动时写入 active locale，并订阅宿主语言切换', () => {
  const index = read('src/client/index.ts')
  assert.match(index, /import\s*\{\s*setActiveUiLocale\s*\}\s*from\s*'\.\/ui-locale\.ts'/)
  assert.match(index, /setActiveUiLocale\(ctx\.locale\.getSnapshot\(\)\.active\)/)
  assert.match(index, /ctx\.locale\.subscribe\(syncLocale\)/)
  assert.match(index, /memory-evolve: ui locale/)
})

test('Advisor 文案取词：tr 跟随 DSH 活动语言切换（不缓存）', () => {
  setActiveUiLocale('zh-CN')
  assert.equal(tr('约束', 'Scopes'), '约束')
  assert.equal(tr('设置', 'Settings'), '设置')

  setActiveUiLocale('en-US')
  assert.equal(tr('约束', 'Scopes'), 'Scopes')
  assert.equal(tr('设置', 'Settings'), 'Settings')

  // 非中文的 DSH 语言与 ui-locale 的兜底一致：回落英文
  setActiveUiLocale('ja-JP')
  assert.equal(tr('已停用', 'Disabled'), 'Disabled')

  setActiveUiLocale('zh-TW')
  assert.equal(tr('已停用', 'Disabled'), '已停用')
  setActiveUiLocale('zh-CN')
})

test('双语组件：不再读 navigator.language，改用 DSH 的活动语言', () => {
  const files = [
    'src/client/BroadcastView.tsx',
    'src/client/MemoryQueueView.tsx',
    'src/client/PromptView.tsx',
    'src/client/SyncView.tsx',
    'src/client/TodoView.tsx',
    'src/client/CoIView.tsx',
  ]
  for (const file of files) {
    const code = stripComments(read(file))
    assert.doesNotMatch(code, /navigator\.languages?/, `${file} 仍在读浏览器/系统语言`)
    assert.match(code, /from\s*'(?:\.\.\/|\.\/)ui-locale\.ts'/, `${file} 未接入 ui-locale`)
  }

  // 不能在模块加载时把语言算成常量：CoIView 的字典查询、时间与状态标签都必须每次读取当前语言
  const coi = stripComments(read('src/client/CoIView.tsx'))
  assert.doesNotMatch(coi, /const LANG\b/)
  assert.match(coi, /function t\(key: DictKey\): string \{\s*const lang = uiLang\(\)/)
  assert.doesNotMatch(coi, /label: .*uiLang\(\) === 'zh'/)
  assert.match(coi, /get label\(\) \{ return uiLang\(\) === 'zh'/)

  const prompt = stripComments(read('src/client/PromptView.tsx'))
  assert.match(prompt, /const lang: Lang = uiLang\(\)/)
  assert.match(prompt, /return uiLang\(\) === 'en' \? enText : zhText/)

  // #107 点名的 Advisor：面板与状态库的所有手写文案成对走 advisor-locale 的 tr()
  const advisor = stripComments(read('src/client/advisor/AdvisorPanel.tsx'))
  const store = stripComments(read('src/client/advisor/advisor-store.ts'))
  const helper = stripComments(read('src/client/advisor/advisor-locale.ts'))
  assert.match(helper, /import \{ isEnglishUi \} from '\.\.\/ui-locale\.ts'/)
  assert.match(helper, /return isEnglishUi\(\) \? en : zh/)
  assert.match(advisor, /import \{ tr \} from '\.\/advisor-locale\.ts'/)
  assert.match(store, /import \{ tr \} from '\.\/advisor-locale\.ts'/)
  assert.doesNotMatch(advisor, /const isEn\s*=/)
  assert.doesNotMatch(advisor + store + helper, /navigator\.languages?/)

  // 状态、等级等原来的局部双语标签也必须每次调用时取当前语言（getter），不缓存
  assert.match(advisor, /get disabled\(\) \{ return \{ icon: '✖', label: tr\('已停用', 'Disabled'\)/)
  assert.match(advisor, /tr\('已送达', 'Delivered'\)/)
  assert.match(store, /get session\(\) \{ return tr\('本会话约束', 'This session'\) \}/)

  // 防漏翻：去掉注释后，任何含中文的代码行都必须处于 tr(中文, English) 成对调用中
  for (const [file, code] of [['AdvisorPanel.tsx', advisor], ['advisor-store.ts', store]]) {
    const raw = code.split(/\r?\n/).filter((line) => /[\u4e00-\u9fff]/.test(line) && !line.includes('tr('))
    assert.deepEqual(raw, [], `${file} 仍有未成对取词的中文：${raw.join(' | ')}`)
  }
  assert.ok((advisor.match(/tr\(/g) ?? []).length >= 90, 'AdvisorPanel 的 tr() 调用数量过少，疑似漏翻')
  assert.ok((store.match(/tr\(/g) ?? []).length >= 10, 'advisor-store 的 tr() 调用数量过少，疑似漏翻')
})

test('源码与构建产物：locale 跟随逻辑已进入 lib/client.js', () => {
  const bundle = read('lib/client.js')
  assert.ok(bundle.includes('memory-evolve: ui locale'), 'lib/client.js 缺少 locale 订阅（请重建构建产物）')

  // 注释里可以说明“不能读 navigator.language”，但代码与构建产物中不能再出现该读取
  const walk = (d) => {
    return readdirSync(d, { withFileTypes: true }).flatMap((e) => {
      const full = join(d, e.name)
      if (e.isDirectory()) return walk(full)
      return /\.(ts|tsx)$/.test(e.name) ? [full] : []
    })
  }
  for (const file of walk(join(ROOT, 'src', 'client'))) {
    const code = stripComments(readFileSync(file, 'utf8'))
    assert.doesNotMatch(code, /navigator\.languages?/, `${file} 仍读取浏览器语言`)
  }
  assert.doesNotMatch(bundle, /navigator\.language/, 'lib/client.js 仍残留 navigator.language 取词')
})
