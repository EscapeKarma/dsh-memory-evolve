/**
 * DSH 0.3.0 宿主的兼容性回归（2026-12 升级审计的产物）。
 *
 * 覆盖两处「宿主删了 API、插件静默降级」的硬约束：
 *  1. `sessionPersistence.inspect` 在 0.3.0 被删除 → wake 离线会话读模型配置
 *     改走 `sessionQuery.readSession`，两代宿主都要能解析出同一份配置。
 *  2. `connection.requestRejection` 被删除，宿主改为 webserver 默认鉴权 →
 *     插件侧必须显式声明 `auth: 'required'`，且代码里不能再依赖那个私有方法。
 *
 * 这里既有行为测试（能力探测三层），也有静态扫描（防止未来回退）。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SessionOrch } from '../lib/session-orch.js'

const REPO_ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

/** 递归列出 lib/ 下的 .js 文件（跳过 client.js 构建产物）。 */
function libFiles(dir = join(REPO_ROOT, 'lib'), out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      libFiles(full, out)
    } else if (name.endsWith('.js') && name !== 'client.js') {
      out.push(full)
    }
  }
  return out
}

/** 只造出读配置所需的最小对象（不跑完整构造器）。 */
function makeOrch({ persistence, query } = {}) {
  const orch = Object.create(SessionOrch.prototype)
  orch.sessionPersistence = persistence
  orch.sessionQuery = query
  orch.ctx = { get: (name) => (name === 'sessionQuery' ? query : undefined) }
  return orch
}

/** 构造一条 request/header 事件（真实结构：data.header.config.{provider,model}）。 */
function headerEvent(provider, model) {
  return { type: 'request/header', data: { header: { config: { provider, model } } } }
}

test('readSessionModelOptions：0.2.x 用 sessionPersistence.inspect 读最后一条 header', async () => {
  const orch = makeOrch({
    persistence: {
      async inspect() {
        return {
          events: [
            headerEvent('p-old', 'm-old'),
            { type: 'text', data: {} },
            headerEvent('deepseek-official', 'deepseek-chat'),
          ],
        }
      },
    },
  })
  assert.deepEqual(await orch.readSessionModelOptions('sid-1'), {
    provider: 'deepseek-official',
    model: 'deepseek-chat',
  })
})

test('readSessionModelOptions：0.3.0 无 inspect 时回落到 sessionQuery.readSession', async () => {
  const orch = makeOrch({
    // 0.3.0 的 sessionPersistence 不再有 inspect
    persistence: { async stat() { return undefined } },
    query: {
      async readSession() {
        return { session: { id: 'sid-2' }, events: [headerEvent('qwen-token-plan-cn', 'qwen3.7-plus')] }
      },
    },
  })
  assert.deepEqual(await orch.readSessionModelOptions('sid-2'), {
    provider: 'qwen-token-plan-cn',
    model: 'qwen3.7-plus',
  })
})

test('readSessionModelOptions：两代能力都缺失时返回 undefined（保持旧行为，不抛错）', async () => {
  const orch = makeOrch({ persistence: {}, query: undefined })
  assert.equal(await orch.readSessionModelOptions('sid-3'), undefined)
  // 读失败也不能把 wake 打挂
  const broken = makeOrch({
    persistence: { async inspect() { throw new Error('boom') } },
  })
  assert.equal(await broken.readSessionModelOptions('sid-4'), undefined)
})

test('readSessionModelOptions：config 缺 provider 或 model 时视为读不到', async () => {
  const orch = makeOrch({
    persistence: {
      async inspect() {
        return { events: [{ type: 'request/header', data: { header: { config: { model: 'm-only' } } } }] }
      },
    },
  })
  assert.equal(await orch.readSessionModelOptions('sid-5'), undefined)
})

test('静态守卫：lib 下所有 webServer.register 都显式声明 auth: required', () => {
  const offenders = []
  for (const file of libFiles()) {
    if (file.includes('client.js')) continue
    const text = readFileSync(file, 'utf8')
    let from = 0
    for (;;) {
      const at = text.indexOf('webServer.register(', from)
      if (at === -1) break
      const windowStart = Math.max(0, at - 200)
      const chunk = text.slice(windowStart, at + 500)
      if (!chunk.includes("auth: 'required'")) offenders.push(`${file.slice(REPO_ROOT.length + 1)}@${at}`)
      from = at + 1
    }
  }
  assert.deepEqual(offenders, [], '这些路由没有显式 auth: required')
})

test('静态守卫：lib 代码不再依赖已被 0.3.0 删除的 connection.requestRejection', () => {
  const hits = []
  for (const file of libFiles()) {
    const text = readFileSync(file, 'utf8')
    // 只查代码调用，注释里提到历史 API 不算违规
    const codeOnly = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    if (/requestRejection\s*\(/.test(codeOnly)) hits.push(file.slice(REPO_ROOT.length + 1))
  }
  assert.deepEqual(hits, [], '仍有代码调用 connection.requestRejection')
})
