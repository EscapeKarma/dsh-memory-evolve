import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ArchiveStore, MemoryStore, SuggestionQueue } from '../lib/store.js'
import { installApi } from '../lib/api.js'
import { resolveRevealPath } from '../lib/index.js'
import { TodoStore } from '../lib/todo.js'

// 面板每行的「打开文件」按钮走 target:'path'：把用户点的那一行路径交给系统打开。
// 这段守住两条线——①只接受插件数据目录内的路径；②不存在时退到所在目录，
// 避免「点了一下什么都没发生」。

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-reveal-test-'))
}

test('resolveRevealPath：数据目录内的文件原样返回', () => {
  const dir = tempDir()
  const file = join(dir, 'MEMORY.md')
  writeFileSync(file, 'x\n')
  const config = { memoryDir: dir, skillDir: join(dir, 'skills') }
  assert.equal(resolveRevealPath(config, file), file)
})

test('resolveRevealPath：文件不存在时退到所在目录，目录也不存在则拒绝', () => {
  const dir = tempDir()
  const config = { memoryDir: dir, skillDir: join(dir, 'skills') }
  const projectDir = join(dir, 'projects', 'abc')
  mkdirSync(projectDir, { recursive: true })
  const missing = join(projectDir, 'MEMORY.md')
  assert.equal(resolveRevealPath(config, missing), projectDir)

  // 连所在目录都没有时不猜——交给调用方报错，而不是打开一个不存在的路径
  assert.equal(resolveRevealPath(config, join(dir, 'projects', 'nope', 'MEMORY.md')), undefined)
})

test('resolveRevealPath：目录本身也接受', () => {
  const dir = tempDir()
  const sub = join(dir, 'projects', 'abc')
  mkdirSync(sub, { recursive: true })
  const config = { memoryDir: dir, skillDir: join(dir, 'skills') }
  assert.equal(resolveRevealPath(config, sub), sub)
})

test('resolveRevealPath：数据目录外的路径一律拒绝', () => {
  const dir = tempDir()
  const config = { memoryDir: dir, skillDir: join(dir, 'skills') }
  const outside = process.platform === 'win32' ? 'C:/Windows/System32/drivers/etc/hosts' : '/etc/hosts'
  assert.equal(resolveRevealPath(config, outside), undefined)
  // 前缀相近但不同根的路径也不能放行（.../memories-evil 不该算进 .../memories）
  assert.equal(resolveRevealPath(config, dir + '-evil/MEMORY.md'), undefined)
})

test('resolveRevealPath：空值与非法值返回 undefined', () => {
  const dir = tempDir()
  const config = { memoryDir: dir, skillDir: join(dir, 'skills') }
  assert.equal(resolveRevealPath(config, ''), undefined)
  assert.equal(resolveRevealPath(config, '   '), undefined)
  assert.equal(resolveRevealPath(config, undefined), undefined)
  assert.equal(resolveRevealPath(config, 42), undefined)
})

test('resolveRevealPath：Windows 上大小写不敏感', { skip: process.platform !== 'win32' }, () => {
  const dir = tempDir()
  const file = join(dir, 'MEMORY.md')
  writeFileSync(file, 'x\n')
  const config = { memoryDir: dir, skillDir: join(dir, 'skills') }
  const upper = file.toUpperCase()
  // TEMP 目录名在 Windows 上是大小写不敏感的；即使盘符/路径大写也应放行
  assert.equal(resolveRevealPath(config, upper)?.toLowerCase(), file.toLowerCase())
})

test('/api/reveal：target=path 打开具体文件，target 旧写法仍可用', async () => {
  const dir = tempDir()
  const store = new MemoryStore(dir)
  const archive = new ArchiveStore(dir)
  const queue = new SuggestionQueue(join(dir, 'SUGGESTIONS.jsonl'))
  const todoStore = new TodoStore(dir)
  const state = { memoryTabEnabled: true }
  const calls = []
  const ctx = {
    webServer: { register: ({ handler }) => { ctx.handler = handler; return () => {} } },
  }
  const file = join(dir, 'MEMORY.md')
  writeFileSync(file, 'x\n')
  const config = { memoryDir: dir, skillDir: join(dir, 'skills') }
  installApi(ctx, {
    store, archive, queue, todoStore,
    getRuntime: () => ({ ...state }),
    updateRuntime: () => ({ ...state }),
    resolveRevealTarget: (target) => (target === 'memoryDir' ? dir : undefined),
    resolveRevealPath: (p) => resolveRevealPath(config, p),
    revealPath: async (p) => { calls.push(p) },
    config,
    resolveCwd: () => undefined,
  })
  const server = createServer((req, res) => ctx.handler(req, res))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const post = (body) => fetch(`${base}/memory-evolve/api/reveal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  try {
    const ok = await post({ target: 'path', path: file })
    assert.equal(ok.status, 200)
    assert.equal(calls.at(-1), file)

    const legacy = await post({ target: 'memoryDir' })
    assert.equal(legacy.status, 200)
    assert.equal(calls.at(-1), dir)

    const outside = await post({ target: 'path', path: process.platform === 'win32' ? 'C:/Windows/win.ini' : '/etc/hosts' })
    assert.equal(outside.status, 400)
    const body = await outside.json()
    assert.match(String(body.error), /不在插件数据目录内/)
    assert.equal(calls.length, 2)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
