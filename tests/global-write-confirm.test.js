import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore, SuggestionQueue } from '../lib/store.js'
import { memoryTool, resolveConfig } from '../lib/index.js'
import { approveSuggestions } from '../lib/review.js'
import { setLocale } from '../lib/i18n.js'

// This suite pins the legacy Chinese output contract; i18n.test.js covers English.
setLocale('zh')

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-mem-evolve-global-confirm-'))
}

function clean(dir) {
  rmSync(dir, { recursive: true, force: true })
}

/** Minimal main-session memory tool environment (#17). */
function setup(overrides = {}) {
  const dir = tempDir()
  const config = resolveConfig({ memoryDir: dir, ...overrides })
  const store = new MemoryStore(config.memoryDir, config)
  const queue = new SuggestionQueue(config.suggestionsFile)
  const runtime = { ...config }
  const tool = memoryTool({}, config, store, queue, () => runtime, undefined)
  const exec = {
    agent: { id: 'main', session: { header: { cwd: join(dir, 'proj') } } },
    callId: 'c1',
    signal: new AbortController().signal,
  }
  return { dir, config, store, queue, runtime, tool, exec }
}

test('#17：suggest 模式下主会话 add memory/user 进待确认队列，不落盘，确认后才写入', async () => {
  // 明确关闭审查：证明门禁不依赖 reviewEnabled（默认即 false）。
  const { dir, store, queue, tool, exec } = setup({ reviewEnabled: false, reviewMode: 'suggest' })

  const memoryAdded = await tool.execute(
    { action: 'add', target: 'memory', content: '默认工作区的全局事实', summary: '全局摘要' },
    exec,
  )
  assert.equal(memoryAdded.ok, true)
  assert.match(memoryAdded.message, /待确认/)
  assert.equal('queued' in memoryAdded, false, 'queued 不在工具输出 schema 内')
  assert.equal(store.entriesOf('memory').length, 0, '确认前不得落盘')

  const userAdded = await tool.execute(
    { action: 'add', target: 'user', content: '用户偏好中文回答' },
    exec,
  )
  assert.equal(userAdded.ok, true)
  assert.equal(store.entriesOf('user').length, 0, '确认前不得落盘')

  const pending = queue.read()
  assert.equal(pending.length, 2)
  assert.deepEqual(pending.map((entry) => entry.target), ['memory', 'user'])
  assert.ok(pending[0].content.includes('[summary:全局摘要]'), 'summary 标签随建议入队')
  assert.equal(pending[0].cwd, join(dir, 'proj'))

  // 用户确认（与记忆 Tab / /memory_review 的代确认路径相同）
  const report = approveSuggestions(store, undefined, queue, [1, 2], undefined)
  assert.equal(report.remaining, 0)
  assert.equal(store.entriesOf('memory').length, 1)
  assert.match(store.entriesOf('memory')[0], /默认工作区的全局事实/)
  assert.equal(store.entriesOf('user').length, 1)
  assert.match(store.entriesOf('user')[0], /用户偏好中文回答/)
  clean(dir)
})

test('#17：运行时切到 auto 才直写 memory/user；key 在 auto 下仍走确认队列', async () => {
  const { dir, store, queue, runtime, tool, exec } = setup({ reviewMode: 'suggest' })

  const queued = await tool.execute({ action: 'add', target: 'memory', content: 'suggest 模式待确认' }, exec)
  assert.equal(queued.ok, true)
  assert.equal(queue.read().length, 1)
  assert.equal(store.entriesOf('memory').length, 0)

  // runtime 热切换（配置页保存后 getRuntime() 立即返回新值）
  runtime.reviewMode = 'auto'
  const directMemory = await tool.execute({ action: 'add', target: 'memory', content: 'auto 模式直接写入' }, exec)
  assert.equal(directMemory.ok, true)
  assert.ok(store.entriesOf('memory').some((entry) => entry.includes('auto 模式直接写入')))

  const directUser = await tool.execute({ action: 'add', target: 'user', content: 'auto 模式用户事实' }, exec)
  assert.equal(directUser.ok, true)
  assert.ok(store.entriesOf('user').some((entry) => entry.includes('auto 模式用户事实')))

  const keyQueued = await tool.execute(
    { action: 'add', target: 'key', content: 'auto 模式下 key 仍待确认' },
    exec,
  )
  assert.equal(keyQueued.ok, true)
  assert.equal(queue.read().filter((entry) => entry.target === 'key').length, 1)
  assert.equal(
    store.entriesOf('key', exec.agent).some((entry) => entry.includes('auto 模式下 key 仍待确认')),
    false,
    'key 轨始终走确认队列',
  )
  clean(dir)
})

test('#17：suggest 模式下 daily / project 日志仍直接写入', async () => {
  const { dir, store, queue, tool, exec } = setup()
  const daily = await tool.execute({ action: 'add', target: 'daily', content: '今日进展' }, exec)
  assert.equal(daily.ok, true)
  assert.equal(store.entriesOf('daily').length, 1)

  const project = await tool.execute({ action: 'add', target: 'project', content: '项目进展' }, exec)
  assert.equal(project.ok, true)
  assert.equal(store.entriesOf('project', exec.agent).length, 1)
  assert.equal(queue.read().length, 0, '日志轨不进入待确认队列')
  clean(dir)
})
