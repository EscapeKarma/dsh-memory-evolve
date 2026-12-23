/**
 * memory-sync 路由的 HTTP 方法约束（2026-12-23）：
 * 写路由只接受 POST，查询路由只接受 GET。方法不匹配时直接落 404，
 * 不进入 handler、不产生同步/停用等副作用——否则 GET 带 body 打到写路由
 * 上也能触发同步操作（同源守卫不区分方法）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ArchiveStore, MemoryStore, SuggestionQueue } from '../lib/store.js'
import { TodoStore } from '../lib/todo.js'
import { installApi } from '../lib/api.js'
import { validateRuntimePatch } from '../lib/index.js'

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-memory-method-guard-'))
}

/** 起一个真实服务器；记录 syncOps 调用，确认非法方法没有触发副作用。 */
async function bootApi() {
  const dir = tempDir()
  const store = new MemoryStore(dir)
  const archive = new ArchiveStore(dir)
  const queue = new SuggestionQueue(join(dir, 'SUGGESTIONS.jsonl'))
  const todoStore = new TodoStore(dir)
  const state = { reviewEnabled: false, reviewInterval: 10, reviewMode: 'suggest', memoryTabEnabled: true }
  const calls = []
  const ok = () => ({ kind: 'success', text: 'ok' })
  const syncOps = {
    migrate: () => null,
    setup: (cwd, url) => { calls.push(['setup', cwd, url]); return ok() },
    sync: (cwd, push) => { calls.push(['sync', cwd, push]); return ok() },
    off: (cwd) => { calls.push(['off', cwd]); return ok() },
    setProjectEnabled: (cwd, enabled) => { calls.push(['setProjectEnabled', cwd, enabled]); return ok() },
    setTrack: (cwd, on) => { calls.push(['setTrack', cwd, on]); return ok() },
    conflicts: (cwd, fileset) => { calls.push(['conflicts', cwd, fileset]); return [] },
    resolve: (cwd, index, choice, fileset) => {
      calls.push(['resolve', cwd, index, choice, fileset])
      return { kind: 'success', text: '', remaining: 0 }
    },
  }
  const ctx = {
    webServer: {
      register: ({ handler }) => {
        ctx.handler = handler
        return () => {}
      },
    },
  }
  installApi(ctx, {
    store,
    archive,
    queue,
    todoStore,
    getRuntime: () => ({ ...state }),
    updateRuntime: (patch) => {
      for (const [key, value] of Object.entries(patch)) validateRuntimePatch(key, value)
      Object.assign(state, patch)
      return { ...state }
    },
    resolveRevealTarget: () => undefined,
    revealPath: () => {},
    config: { memoryDir: dir, skillDir: join(dir, 'skills') },
    resolveCwd: (sessionId) => (sessionId ? `/tmp/proj-${sessionId}` : undefined),
    syncOps,
  })
  const server = createServer((request, response) => ctx.handler(request, response))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  return {
    port,
    base: `http://127.0.0.1:${port}`,
    calls,
    close: () => new Promise((resolve) => {
      server.close(() => {
        rmSync(dir, { recursive: true, force: true })
        resolve()
      })
    }),
  }
}

/** 发一个可以携带 body 的 GET（fetch 不允许 GET 带 body，这里用原始 http）。 */
function rawRequest(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      method,
      path,
      headers: payload === undefined
        ? {}
        : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
    }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { text += chunk })
      res.on('end', () => {
        let json = null
        try { json = JSON.parse(text) } catch { /* 非 JSON 不计 */ }
        resolve({ status: res.statusCode, json })
      })
    })
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}

const WRITE_ROUTES = [
  ['setup', { sessionId: 's1', url: 'https://git.example/mem.git' }],
  ['sync', { sessionId: 's1', push: true }],
  ['off', { sessionId: 's1' }],
  ['project-enabled', { sessionId: 's1', enabled: true }],
  ['track', { sessionId: 's1', on: true }],
  ['resolve', { sessionId: 's1', index: 1, choice: 'ours' }],
]

test('memory-sync 写路由：GET（即使带 JSON body）落 404，不触发 syncOps', async () => {
  const app = await bootApi()
  try {
    for (const [name, body] of WRITE_ROUTES) {
      const res = await rawRequest(app.port, 'GET', `/memory-evolve/memory-sync/${name}`, body)
      assert.equal(res.status, 404, `${name} 的 GET 应被拒`)
    }
    assert.deepEqual(app.calls, [])
  } finally {
    await app.close()
  }
})

test('memory-sync 写路由：POST 正常执行并调用对应 syncOps', async () => {
  const app = await bootApi()
  try {
    for (const [name, body] of WRITE_ROUTES) {
      const res = await rawRequest(app.port, 'POST', `/memory-evolve/memory-sync/${name}`, body)
      assert.equal(res.status, 200, `${name} 的 POST 应成功`)
      assert.equal(res.json?.ok, true)
    }
    assert.deepEqual(app.calls.map((call) => call[0]), [
      'setup', 'sync', 'off', 'setProjectEnabled', 'setTrack', 'resolve',
    ])
  } finally {
    await app.close()
  }
})

test('memory-sync/conflicts：只有 GET 可用，POST 落 404 且不调用 syncOps', async () => {
  const app = await bootApi()
  try {
    const ok = await rawRequest(app.port, 'GET', '/memory-evolve/memory-sync/conflicts?sessionId=s1')
    assert.equal(ok.status, 200)
    assert.deepEqual(ok.json, { conflicts: [] })
    const post = await rawRequest(app.port, 'POST', '/memory-evolve/memory-sync/conflicts', { sessionId: 's1' })
    assert.equal(post.status, 404)
    assert.deepEqual(app.calls.map((call) => call[0]), ['conflicts'])
  } finally {
    await app.close()
  }
})
