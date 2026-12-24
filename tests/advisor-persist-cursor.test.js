/**
 * tests/advisor-persist-cursor.test.js — 观察游标持久化（#13）
 *
 * 口径（与 issue #13 维护者回复一致）：
 * 1. 配置开关 `advisorPersistCursor` 控制，默认关闭；关闭时不做任何游标落盘/恢复；
 * 2. 落盘 <dataDir>/cursors/<safeId(sessionId)>.json（内容 { "cursor": N }，原子写）；
 *    读取失败/损坏/非整数/负数一律按无缓存回退；只对 effectiveEnabled 的会话落盘；
 * 3. 语义：重启/agent 重建后从持久化游标继续；/advisor off 再开保留游标；
 *    onRewrite 清除旧游标并在重放后重新钉位；cursor > messages.length 全量重放不钳位；
 *    会话彻底删除时清理游标文件（普通 session/agent disposed 不删，保证重启可恢复）。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { installAdvisor } from '../lib/advisor/index.js'
import { cursorFileOf, readCursorFile, removeCursorFile, writeCursorFile } from '../lib/advisor/cursors.js'
import { SessionTranscriptObserver } from '../lib/advisor/observer.js'
import { resolveConfig, validateRuntimePatch, RUNTIME_KEYS } from '../lib/index.js'

// This suite pins the legacy Chinese output contract; i18n.test.js covers English.
import { setLocale } from '../lib/i18n.js'
setLocale('zh')

/** 统一延迟清理：先释放所有实例、等异步评审收尾，再删临时目录（避免 ENOENT 竞态）。 */
const dirRemovers = []
after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 120))
  for (const fn of dirRemovers.splice(0)) {
    try { fn() } catch { /* ignore */ }
  }
})
const trackDir = (dir) => { dirRemovers.push(() => rmSync(dir, { recursive: true, force: true })); return dir }

let seq = 0
const nextSeq = () => seq++

function userMsg(id, text) {
  return { id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}
function assistantMsg(id, text) {
  return { id, role: 'assistant', content: [{ type: 'text', text }], source: { kind: 'model' } }
}

function stubLlm() {
  const calls = []
  return {
    calls,
    resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'off' }] } }),
    stream(options) {
      calls.push(options)
      const text = '{"note":"建议","severity":"nit"}'
      return {
        [Symbol.asyncIterator]() {
          let done = false
          return {
            next: async () => (done ? { done: true, value: undefined } : (done = true, { done: false, value: { type: 'text-delta', text } })),
          }
        },
      }
    },
  }
}

function makeCtx() {
  const listeners = {}
  const agents = new Map()
  const llm = stubLlm()
  const ctx = {
    get: (key) => {
      if (key === 'agents') return { get: (id) => agents.get(id) }
      if (key === 'llm') return llm
      return undefined
    },
    llm,
    on: (event, fn) => {
      ;(listeners[event] ??= []).push(fn)
      return () => { listeners[event] = listeners[event].filter((f) => f !== fn) }
    },
    inject: (keys, cb) => cb({
      commands: { register: () => () => {} },
      webServer: { register: () => () => {} },
      effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
    }),
  }
  return { ctx, agents, llm, listeners }
}

function makeRig(t, configOverrides = {}, dataDir = trackDir(mkdtempSync(join(tmpdir(), 'dsh-advisor-cursor-')))) {
  const { ctx, agents, llm, listeners } = makeCtx()
  const sessions = new Map() // sessionId → { agent, session, events }
  const config = {
    advisorEnabled: true,
    advisorProvider: null,
    advisorModel: null,
    advisorSystemPrompt: '',
    advisorPanelEnabled: true,
    advisorImmuneTurns: 0,
    advisorSteerSeverities: ['nit', 'concern', 'blocker'],
    advisorInfoInject: false,
    advisorPersistCursor: false,
    advisorMaxMessages: 60,
    advisorMaxQueued: 32,
    advisorCallTimeoutMs: 5000,
    ...configOverrides,
  }
  const installed = installAdvisor(ctx, config, {
    dataDir,
    sessionName: () => '测试会话',
    logger: { debug() {}, warn() {}, info() {}, error() {} },
    validatePatch: validateRuntimePatch,
  })
  t.after(() => installed.dispose())
  return { ctx, agents, sessions, llm, listeners, ctrl: installed.ctrl, installed, dataDir, config }
}

/** 往会话追加一个完整回合（user + assistant + turn/end），返回消息总数。 */
function appendTurn(rig, sessionId, label, skipEmit = false) {
  let entry = rig.sessions.get(sessionId)
  if (!entry) {
    const events = []
    const session = {
      id: sessionId,
      header: { cwd: `/proj/${sessionId}` },
      events,
      ownEvents: () => events,
      deriveMessages: () => {
        const out = []
        for (const e of events) {
          if (e.type === 'user/message') out.push(e.data)
          if (e.type === 'assistant/message' && e.data.message.content.length > 0) out.push(e.data.message)
        }
        return out
      },
    }
    const agent = { id: sessionId, options: { provider: 'deepseek-official', model: 'deepseek-v4-flash' }, session, steer() {}, inject() {} }
    entry = { agent, session, events }
    rig.sessions.set(sessionId, entry)
    rig.agents.set(sessionId, agent)
    rig.listeners['agent/created']?.forEach((fn) => fn({ agent }))
  }
  const feed = (type, data, surfaceOp) => {
    const e = { type, seq: nextSeq(), data, ...(surfaceOp ? { surfaceOp } : {}) }
    entry.events.push(e)
    if (!skipEmit) rig.listeners['session/event']?.forEach((fn) => fn(entry.session, e))
  }
  const turn = 1 + entry.events.filter((e) => e.type === 'turn/end').length
  feed('user/message', userMsg(`u-${sessionId}-${turn}-${label}`, `用户-${label}`), 'append')
  feed('step/start', { turn })
  feed('assistant/message', { message: assistantMsg(`a-${sessionId}-${turn}-${label}`, `助手-${label}`) }, 'append')
  feed('turn/end', { turn, reason: { kind: 'completed' } })
  return entry.session.deriveMessages().length
}

function readSavedCursor(dataDir, sessionId) {
  const file = cursorFileOf(dataDir, sessionId)
  return existsSync(file) ? readFileSync(file, 'utf8') : null
}

function savedCursorValue(dataDir, sessionId) {
  const raw = readSavedCursor(dataDir, sessionId)
  return raw === null ? null : JSON.parse(raw).cursor
}

// ---------------------------------------------------------------------------

test('配置开关：advisorPersistCursor 默认关、进 RUNTIME_KEYS、patch 校验布尔', () => {
  assert.equal(RUNTIME_KEYS.includes('advisorPersistCursor'), true)
  const dir = trackDir(mkdtempSync(join(tmpdir(), 'dsh-cfg-')))
  const base = resolveConfig({ memoryDir: dir })
  assert.equal(base.advisorPersistCursor, false)
  assert.equal(resolveConfig({ memoryDir: dir, advisorPersistCursor: true }).advisorPersistCursor, true)
  assert.throws(() => resolveConfig({ memoryDir: dir, advisorPersistCursor: 'yes' }), /advisorPersistCursor 必须是布尔值/)
  assert.doesNotThrow(() => validateRuntimePatch('advisorPersistCursor', true))
  assert.doesNotThrow(() => validateRuntimePatch('advisorPersistCursor', false))
  assert.throws(() => validateRuntimePatch('advisorPersistCursor', 'yes'), /必须是布尔值/)
  assert.throws(() => validateRuntimePatch('advisorPersistCursor', 1), /必须是布尔值/)
})

test('游标文件读写：原子写无残留临时文件；损坏/非整数/负数一律回退 null；路径防穿越', () => {
  const dir = trackDir(mkdtempSync(join(tmpdir(), 'dsh-cursor-io-')))
  const file = cursorFileOf(dir, 'session-1')
  writeCursorFile(file, 12)
  assert.equal(readCursorFile(file), 12)
  assert.deepEqual(readdirSync(join(dir, 'cursors')), ['session-1.json'])

  for (const bad of ['', '{broken', 'null', '[]', '"12"', '{"cursor":"12"}', '{"cursor":-1}', '{"cursor":1.5}', '{"cursor":null}']) {
    writeFileSync(file, bad, 'utf8')
    assert.equal(readCursorFile(file), null, `应回退 null：${bad}`)
  }
  removeCursorFile(file)
  assert.equal(existsSync(file), false)
  assert.doesNotThrow(() => removeCursorFile(file)) // 幂等

  // 路径穿越：sessionId 含 ../ 与斜杠时仍落在 cursors/ 目录内
  const evilFile = cursorFileOf(dir, '../escape/ok')
  writeCursorFile(evilFile, 3)
  assert.equal(dirname(evilFile), join(dir, 'cursors'))
  assert.equal(readCursorFile(evilFile), 3)
})

test('开关默认关闭：不产生 cursors/ 目录；磁盘旧游标不被恢复也不被改写', (t) => {
  const dir = trackDir(mkdtempSync(join(tmpdir(), 'dsh-cursor-off-')))
  // 磁盘先预置一个旧游标文件（模拟上次开过持久化留下的）
  writeCursorFile(cursorFileOf(dir, 's1'), 2)

  const rig = makeRig(t, {}, dir) // 默认 advisorPersistCursor: false
  rig.ctrl.setSessionOverride('s1', true)
  appendTurn(rig, 's1', '第一轮')
  assert.equal(rig.ctrl.configSnapshot().advisorPersistCursor, false)
  assert.deepEqual(readdirSync(join(dir, 'cursors')), ['s1.json'], '关闭开关时不得新增游标文件')
  assert.equal(readSavedCursor(dir, 's1'), '{"cursor":2}', '关闭开关时不得改写已有游标文件')

  // observer 直接测：注入的 loadCursor 若在装配层关闭时返回 null，游标不被恢复
  const deltas = []
  const messages = [userMsg('m1', '甲'), assistantMsg('m2', '乙'), userMsg('m3', '丙')]
  const obs = new SessionTranscriptObserver({
    getSession: () => ({ deriveMessages: () => messages }),
    onDelta: (_id, d) => deltas.push(d),
    loadCursor: () => null, // 装配层在开关关闭时恒返回 null
    saveCursor: () => { throw new Error('关闭开关不应调用 saveCursor') },
  })
  obs.renderAndEmit('s1')
  assert.equal(deltas.length, 1)
  assert.ok(deltas[0].markdown.includes('甲'), '关闭开关时回退现有行为（cursor=0 全量）')
})

test('只对 effectiveEnabled 会话落盘；重启后从持久化游标继续且只给增量', (t) => {
  const dir = trackDir(mkdtempSync(join(tmpdir(), 'dsh-cursor-eff-')))
  const rig = makeRig(t, { advisorPersistCursor: true }, dir)
  // s-enabled 手动开启；s-optout 未开启（effectiveEnabled=false）
  rig.ctrl.setSessionOverride('s-enabled', true)
  const n1 = appendTurn(rig, 's-enabled', '历史1')
  assert.equal(savedCursorValue(dir, 's-enabled'), n1)

  appendTurn(rig, 's-optout', '未开启会话消息')
  assert.equal(existsSync(cursorFileOf(dir, 's-optout')), false, 'effectiveEnabled=false 的会话不得落盘游标')

  // 纯 observer 单元：模拟进程在游标 4 处持久化后退出，新进程挂载恢复
  const dir2 = trackDir(mkdtempSync(join(tmpdir(), 'dsh-cursor-unit-')))
  const messages = [
    userMsg('m1', '旧问题一'), assistantMsg('m2', '旧回答一'),
    userMsg('m3', '旧问题二'), assistantMsg('m4', '旧回答二'),
  ]
  writeCursorFile(cursorFileOf(dir2, 'sess'), 4)

  const deltas = []
  const obs2 = new SessionTranscriptObserver({
    getSession: () => ({ deriveMessages: () => messages }),
    onDelta: (_id, delta) => deltas.push(delta),
    loadCursor: (id) => readCursorFile(cursorFileOf(dir2, id)),
    saveCursor: (id, c) => writeCursorFile(cursorFileOf(dir2, id), c),
  })
  messages.push(userMsg('m5', '重启后的新问题'), assistantMsg('m6', '重启后的新回答'))
  obs2.renderAndEmit('sess')
  assert.equal(deltas.length, 1)
  assert.ok(!deltas[0].markdown.includes('旧问题一'), '持久化恢复后不应重放游标之前的旧消息')
  assert.ok(deltas[0].markdown.includes('重启后的新问题'), '持久化恢复后应包含游标之后的增量')
  assert.equal(savedCursorValue(dir2, 'sess'), 6)
})

test('重启集成：session/disposed 与进程重建不删游标，恢复历史后从持久化游标继续增量', async (t) => {
  const dir = trackDir(mkdtempSync(join(tmpdir(), 'dsh-cursor-reboot-')))
  const rig1 = makeRig(t, { advisorPersistCursor: true }, dir)
  rig1.ctrl.setSessionOverride('s1', true)
  appendTurn(rig1, 's1', '重启前1')
  appendTurn(rig1, 's1', '重启前2')
  assert.equal(savedCursorValue(dir, 's1'), 4)

  // agent 销毁/页面刷新（session/disposed → disposeSession）不得删游标文件
  const session1 = rig1.sessions.get('s1').session
  rig1.listeners['session/disposed']?.forEach((fn) => fn(session1))
  assert.equal(existsSync(cursorFileOf(dir, 's1')), true, 'session/disposed 不得删除游标文件')

  // 模拟进程退出与重启（同一 dataDir 重建 installAdvisor）
  rig1.installed.dispose()
  const rig2 = makeRig(t, { advisorPersistCursor: true }, dir)
  assert.equal(rig2.ctrl.status('s1').override, true)
  assert.equal(rig2.ctrl.status('s1').effectiveEnabled, true, 'override 持久化后重启仍开启')

  // 重启后宿主恢复历史（4 条消息已在 deriveMessages 中，但不重放历史事件）
  appendTurn(rig2, 's1', '重启前1', true)
  appendTurn(rig2, 's1', '重启前2', true)
  assert.equal(savedCursorValue(dir, 's1'), 4, '静默恢复历史期间不得改动游标')

  // 重启后第 3 轮新消息到达：新 renderer 首次从 loadCursor 读 4，增量推进到 6
  appendTurn(rig2, 's1', '重启后1')
  assert.equal(savedCursorValue(dir, 's1'), 6, '重启后应从游标 4 增量推进到 6')
  await new Promise((resolve) => setTimeout(resolve, 30))
})

test('/advisor off 再 on：保留游标（不丢进度、不 seed 到最新长度）', (t) => {
  const dir = trackDir(mkdtempSync(join(tmpdir(), 'dsh-cursor-offon-')))
  const rig = makeRig(t, { advisorPersistCursor: true }, dir)

  // 场景 A：先有过对话、后首次开启 → seed 到当前长度 2 并立即落盘
  appendTurn(rig, 's1', '开启前')
  rig.ctrl.setSessionOverride('s1', true)
  assert.equal(savedCursorValue(dir, 's1'), 2, '首次开启应 seed 到当前长度并落盘')
  appendTurn(rig, 's1', '开启后1')
  assert.equal(savedCursorValue(dir, 's1'), 4)

  // off：游标保留；off 期间新增 2 条消息（游标仍在 4）
  rig.ctrl.setSessionOverride('s1', false)
  assert.equal(rig.ctrl.status('s1').effectiveEnabled, false)
  appendTurn(rig, 's1', 'off期间')
  assert.equal(savedCursorValue(dir, 's1'), 4)

  // 重新 on：保留游标 4，不被 seedTo(6) 覆盖（若被覆盖，off 期间的 2 条增量就漏评了）
  rig.ctrl.setSessionOverride('s1', true)
  assert.equal(savedCursorValue(dir, 's1'), 4, '重新开启必须保留游标 4，而不是钉到 6')
})

test('损坏游标回退：非整数/负数/损坏 JSON 时 observer 按无缓存全量，不抛错并覆写为合法游标', () => {
  const dir = trackDir(mkdtempSync(join(tmpdir(), 'dsh-cursor-corrupt-')))
  mkdirSync(join(dir, 'cursors'), { recursive: true })

  for (const bad of ['{oops', '{"cursor":-5}', '{"cursor":"3"}', 'null']) {
    writeFileSync(cursorFileOf(dir, 's1'), bad, 'utf8')
    const deltas = []
    const messages = [userMsg('m1', '第一条'), assistantMsg('m2', '第二条')]
    const obs = new SessionTranscriptObserver({
      getSession: () => ({ deriveMessages: () => messages }),
      onDelta: (_id, delta) => deltas.push(delta),
      loadCursor: (id) => readCursorFile(cursorFileOf(dir, id)),
      saveCursor: (id, c) => writeCursorFile(cursorFileOf(dir, id), c),
      logger: { warn() {} },
    })
    assert.doesNotThrow(() => obs.renderAndEmit('s1'))
    assert.equal(deltas.length, 1)
    assert.ok(deltas[0].markdown.includes('第一条'), `损坏游标（${bad}）应按无缓存全量渲染`)
    assert.equal(savedCursorValue(dir, 's1'), 2)
  }
})

test('截断不钳位：cursor > messages.length 时按现有 pendingRebuild 全量重放并重新钉位', () => {
  const dir = trackDir(mkdtempSync(join(tmpdir(), 'dsh-cursor-trunc-')))
  writeCursorFile(cursorFileOf(dir, 's1'), 10)
  const messages = [userMsg('n1', '截断后一'), assistantMsg('n2', '截断后二'), assistantMsg('n3', '截断后三')]
  const deltas = []
  const obs = new SessionTranscriptObserver({
    getSession: () => ({ deriveMessages: () => messages }),
    onDelta: (_id, delta) => deltas.push(delta),
    loadCursor: (id) => readCursorFile(cursorFileOf(dir, id)),
    saveCursor: (id, c) => writeCursorFile(cursorFileOf(dir, id), c),
  })
  obs.renderAndEmit('s1')
  assert.equal(deltas.length, 1)
  assert.ok(deltas[0].markdown.includes('截断后一'), 'cursor > messages.length 应全量重放而非钳位后空跑')
  assert.equal(savedCursorValue(dir, 's1'), 3, '全量重放后游标应钉到新长度 3')
})

test('onRewrite 清除旧游标并重新钉位（含重写后条数恰好等于旧游标的边界）', () => {
  const dir = trackDir(mkdtempSync(join(tmpdir(), 'dsh-cursor-rewrite-')))
  writeCursorFile(cursorFileOf(dir, 's1'), 4)
  const messages = [userMsg('a1', '压缩后一'), assistantMsg('a2', '压缩后二'), userMsg('a3', '压缩后三'), assistantMsg('a4', '压缩后四')]
  const deltas = []
  const obs = new SessionTranscriptObserver({
    getSession: () => ({ deriveMessages: () => messages }),
    onDelta: (_id, delta) => deltas.push(delta),
    loadCursor: (id) => readCursorFile(cursorFileOf(dir, id)),
    saveCursor: (id, c) => writeCursorFile(cursorFileOf(dir, id), c),
    clearCursor: (id) => removeCursorFile(cursorFileOf(dir, id)),
  })
  obs.rendererFor('s1')
  obs.handleEvent('s1', [], { type: 'compact/end', seq: 1, data: {} })
  obs.renderAndEmit('s1')
  assert.equal(deltas.length, 1)
  assert.ok(deltas[0].markdown.includes('压缩后一'), 'onRewrite 后应全量重放当前表面')
  assert.equal(savedCursorValue(dir, 's1'), 4, '重写完成后必须重新钉位写回游标文件')
})

test('会话删除清理：removeSessionCursor 删除磁盘游标文件，普通 dispose 保留', (t) => {
  const dir = trackDir(mkdtempSync(join(tmpdir(), 'dsh-cursor-del-')))
  const rig = makeRig(t, { advisorPersistCursor: true }, dir)
  rig.ctrl.setSessionOverride('s1', true)
  appendTurn(rig, 's1', '一轮')
  assert.equal(existsSync(cursorFileOf(dir, 's1')), true)

  rig.ctrl.removeSessionCursor('s1')
  assert.equal(existsSync(cursorFileOf(dir, 's1')), false, '会话删除清理后游标文件应被删除')

  // 删除后再次开启（无游标文件）应回到首次 seed 行为
  rig.ctrl.setSessionOverride('s1', true)
  assert.equal(savedCursorValue(dir, 's1'), 2)
})

test('开关由开转关（含热更新）：清空已存游标文件，重新开启回到首次 seed 行为', (t) => {
  const dir = trackDir(mkdtempSync(join(tmpdir(), 'dsh-cursor-hotoff-')))
  const rig = makeRig(t, { advisorPersistCursor: true }, dir)
  rig.ctrl.setSessionOverride('s1', true)
  appendTurn(rig, 's1', '一轮')
  assert.equal(savedCursorValue(dir, 's1'), 2)

  // 热更新关闭开关 → 已落盘游标被清理，不再落新游标
  rig.ctrl.patchConfig({ advisorPersistCursor: false })
  assert.equal(existsSync(cursorFileOf(dir, 's1')), false, '开关关闭后不应残留旧游标文件')
  assert.equal(rig.ctrl.configSnapshot().advisorPersistCursor, false)

  // 关闭期间继续对话（游标内存推进到 4，不落盘），再重新打开开关：
  // 磁盘无游标 → 回到首次 seed（seed 到当前长度 4）而不是恢复旧位置 2
  appendTurn(rig, 's1', '关闭期间1')
  assert.equal(existsSync(cursorFileOf(dir, 's1')), false)

  rig.ctrl.patchConfig({ advisorPersistCursor: true })
  assert.equal(existsSync(cursorFileOf(dir, 's1')), false, '热开开关本身不应主动落盘，等下次 on/渲染')
  rig.ctrl.setSessionOverride('s1', false)
  rig.ctrl.setSessionOverride('s1', true)
  assert.equal(savedCursorValue(dir, 's1'), 4, '重新开启应 seed 到当前长度 4，而非旧游标 2')
})
