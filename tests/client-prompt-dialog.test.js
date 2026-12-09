/**
 * issue #2 回归护栏：客户端禁止使用 Electron 不支持的原生对话框。
 *
 * 背景：`window.prompt` 在 Electron 渲染进程里直接抛
 * `Error: prompt() is not supported.`（`window.confirm` / `window.alert` 虽然
 * 能用，但会抢焦点，见 issue #88）。书签「新建 / 重命名」就是因为用了
 * window.prompt，异常把后续保存逻辑整段跳过，用户看到的是"点了没反应"。
 *
 * 这里做两层静态检查：
 *   1. `src/client` 下任何文件都不许出现 window.prompt/confirm/alert；
 *   2. `dialog.tsx` 必须导出 promptDialog，且带输入框与 Enter/Escape 处理。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const CLIENT_DIR = join(import.meta.dirname, '..', 'src', 'client')

function clientFiles() {
  return readdirSync(CLIENT_DIR)
    .filter((name) => name.endsWith('.ts') || name.endsWith('.tsx'))
    .map((name) => join(CLIENT_DIR, name))
}

test('client: 不使用 window.prompt / confirm / alert（Electron 不支持或会抢焦点）', () => {
  const offenders = []
  for (const file of clientFiles()) {
    const src = readFileSync(file, 'utf8')
    // 注释里提到这些名字是允许的，只禁止真正的调用写法。
    const hits = src.match(/\bwindow\.(prompt|confirm|alert)\s*\(/g)
    if (hits !== null) offenders.push(`${file.split(/[\\/]/).pop()}: ${hits.join(', ')}`)
  }
  assert.deepEqual(offenders, [], `改用 dialog.tsx 里的页面内对话框：\n${offenders.join('\n')}`)
})

test('client: dialog.tsx 导出 promptDialog 且支持回车确认 / Esc 取消', () => {
  const src = readFileSync(join(CLIENT_DIR, 'dialog.tsx'), 'utf8')
  assert.match(src, /export function promptDialog\(/)
  assert.match(src, /className="me-dialog-input"/)
  assert.match(src, /key === 'Enter'/)
  assert.match(src, /key === 'Escape'/)
})

test('client: 书签两处入口改用 promptDialog', () => {
  for (const name of ['TurnBookmarkButton.tsx', 'BookmarksView.tsx']) {
    const src = readFileSync(join(CLIENT_DIR, name), 'utf8')
    assert.match(src, /promptDialog/, `${name} 应使用 promptDialog`)
    assert.ok(!/\bwindow\.prompt\s*\(/.test(src), `${name} 仍在调用 window.prompt`)
  }
})
