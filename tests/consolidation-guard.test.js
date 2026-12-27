/**
 * #5 快照合并窗口（consolidationGuard）与 #6 按目录跳过快照
 * （memory-inject-skip.json）的回归测试。
 *
 * #5 判据：memory / user / key 在窗口内被写 ≥ threshold 次 → 先进入 enter
 * （一次全量 + 提示），之后 hold（静态短提示、不渲染正文）；activeMs 无写
 * → exit（恢复全量）；超过 maxHoldMs 无全量 → pass（放行一次全量）。daily /
 * project 写入不计。
 *
 * #6 判据：cwd 等于或位于 skip 文件列出的目录内 → renderSnapshot 返回 ''；
 * 文件缺失 / 坏 JSON / 相对路径 / 不存在的目录 / 非子目录一律不跳过。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  renderSnapshot,
  resolveConfig,
  shouldSkipMemorySnapshot,
  validateRuntimePatch,
  memoryInjectSkipFile,
} from '../lib/index.js'
import { createConsolidationTracker } from '../lib/consolidation.js'
import { setLocale } from '../lib/i18n.js'

setLocale('zh')

const counter = { turnsOf: () => 0 }

function tempDir(prefix = 'dsh-consolidation-') {
  return mkdtempSync(join(tmpdir(), prefix))
}

function storeOf({ memory = [], user = [], key = [] } = {}) {
  return {
    entriesOf(target) {
      if (target === 'memory') return memory
      if (target === 'user') return user
      if (target === 'key') return key
      return []
    },
  }
}

function agentWith(cwd) {
  return { id: 'a1', session: { id: 'session-consolidation', header: { cwd } } }
}

function cleanEnv() {
  return process.env.DSH_HOME
}

test('#5 配置默认值与运行时校验', () => {
  const dir = tempDir()
  try {
    const config = resolveConfig({ memoryDir: dir })
    assert.equal(config.consolidationGuard, true)
    assert.equal(config.consolidationWindowMs, 600000)
    assert.equal(config.consolidationActiveMs, 300000)
    assert.equal(config.consolidationWriteThreshold, 2)
    assert.equal(config.consolidationMaxHoldMs, 1200000)
    validateRuntimePatch('consolidationGuard', false)
    validateRuntimePatch('consolidationWriteThreshold', 3)
    assert.throws(() => validateRuntimePatch('consolidationGuard', 'yes'), /布尔值/)
    assert.throws(() => validateRuntimePatch('consolidationWriteThreshold', 0), /正整数/)
    assert.throws(() => validateRuntimePatch('consolidationWriteThreshold', 1.5), /正整数/)
    assert.throws(() => resolveConfig({ memoryDir: dir, consolidationWindowMs: 1.5 }), /正整数/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('#5 tracker 状态机：写入触发 enter → hold → exit，daily/project 不计', () => {
  let now = 1000
  const config = {
    consolidationGuard: true,
    consolidationWindowMs: 600000,
    consolidationActiveMs: 300000,
    consolidationWriteThreshold: 2,
    consolidationMaxHoldMs: 1200000,
  }
  const tracker = createConsolidationTracker({ getConfig: () => config, now: () => now })
  const agent = agentWith('D:/work')

  assert.equal(tracker.modeOf(agent), 'off')
  tracker.noteWrite(agent, 'daily')
  tracker.noteWrite(agent, 'project')
  assert.equal(tracker.modeOf(agent), 'off', 'daily/project 不计入整理')
  tracker.noteWrite(agent, 'memory')
  assert.equal(tracker.modeOf(agent), 'off', '只写 1 次未到阈值')
  tracker.noteWrite(agent, 'key')
  assert.equal(tracker.modeOf(agent), 'enter')
  assert.equal(tracker.modeOf(agent), 'enter', 'modeOf 不消费事件，重复调用结果相同')
  tracker.noteFull(agent)
  assert.equal(tracker.modeOf(agent), 'hold')

  now += 300001
  assert.equal(tracker.modeOf(agent), 'exit')
  tracker.noteFull(agent)
  assert.equal(tracker.modeOf(agent), 'off')
})

test('#5 tracker 安全阀：maxHoldMs 到期后放行一次 pass', () => {
  let now = 1000
  const config = {
    consolidationGuard: true,
    consolidationWindowMs: 600000,
    consolidationActiveMs: 300000,
    consolidationWriteThreshold: 2,
    consolidationMaxHoldMs: 1000,
  }
  const tracker = createConsolidationTracker({ getConfig: () => config, now: () => now })
  const agent = agentWith('D:/work')
  tracker.noteWrite(agent, 'memory')
  tracker.noteWrite(agent, 'memory')
  assert.equal(tracker.modeOf(agent), 'enter')
  tracker.noteFull(agent)
  now += 1000
  assert.equal(tracker.modeOf(agent), 'pass')
})

test('#5 tracker 关闭开关后回到 off', () => {
  let now = 1000
  const config = {
    consolidationGuard: false,
    consolidationWindowMs: 600000,
    consolidationActiveMs: 300000,
    consolidationWriteThreshold: 2,
    consolidationMaxHoldMs: 1200000,
  }
  const tracker = createConsolidationTracker({ getConfig: () => config, now: () => now })
  const agent = agentWith('D:/work')
  tracker.noteWrite(agent, 'memory')
  tracker.noteWrite(agent, 'memory')
  assert.equal(tracker.modeOf(agent), 'off')
})

test('#5 renderSnapshot：整理期间不注入正文，退出后恢复完整快照', () => {
  const dir = tempDir()
  const saved = cleanEnv()
  try {
    process.env.DSH_HOME = dir
    let now = 1000
    const config = resolveConfig({ memoryDir: dir, reviewEnabled: false, perTurnProjectWrites: false, perTurnDailyWrites: false, todoEnabled: false })
    const tracker = createConsolidationTracker({ getConfig: () => config, now: () => now })
    const store = storeOf({ memory: ['[2026-12-15 10:00] 关键全局记忆正文'] })
    const agent = agentWith(dir)

    const first = renderSnapshot(config, store, agent, counter, null, null, tracker)
    assert.ok(first.includes('关键全局记忆正文'), '初始正常渲染应包含记忆正文')

    tracker.noteWrite(agent, 'memory')
    tracker.noteWrite(agent, 'key')
    const entered = renderSnapshot(config, store, agent, counter, null, null, tracker)
    assert.ok(entered.includes('关键全局记忆正文'), 'enter 应放行一次完整快照')
    assert.ok(entered.includes('记忆整理开始'), 'enter 应带开始提示')

    const held = renderSnapshot(config, store, agent, counter, null, null, tracker)
    assert.ok(!held.includes('关键全局记忆正文'), 'hold 不得注入记忆正文')
    assert.ok(held.includes('记忆正在整理中'), 'hold 应只注入静态短提示')

    const t0 = now
    now = t0 + 300001
    const exited = renderSnapshot(config, store, agent, counter, null, null, tracker)
    assert.ok(exited.includes('关键全局记忆正文'), 'exit 恢复完整快照')
    assert.ok(exited.includes('记忆整理结束'))

    tracker.noteWrite(agent, 'memory')
    tracker.noteWrite(agent, 'key')
    now += 2000000
    const passed = renderSnapshot(config, store, agent, counter, null, null, tracker)
    assert.ok(passed.includes('关键全局记忆正文'))
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
    rmSync(dir, { recursive: true, force: true })
  }
})

test('#6 shouldSkipMemorySnapshot：相等/子目录跳过，边界与异常不跳过', () => {
  const dir = tempDir('dsh-skip-')
  const sub = join(dir, 'sub')
  const sibling = `${dir}-sibling`
  const skipFile = join(dir, 'memory-inject-skip.json')
  try {
    mkdirSync(sub)
    writeFileSync(skipFile, JSON.stringify({ dirs: [dir] }))
    assert.equal(shouldSkipMemorySnapshot(dir, skipFile), true)
    assert.equal(shouldSkipMemorySnapshot(sub, skipFile), true)
    assert.equal(shouldSkipMemorySnapshot(sibling, skipFile), false)
    assert.equal(shouldSkipMemorySnapshot(undefined, skipFile), false)

    let json = JSON.stringify({ dirs: ['relative/path'] })
    writeFileSync(skipFile, json)
    assert.equal(shouldSkipMemorySnapshot(dir, skipFile), false)

    writeFileSync(skipFile, JSON.stringify({ dirs: [join(dir, 'missing')] }))
    assert.equal(shouldSkipMemorySnapshot(dir, skipFile), false)

    writeFileSync(skipFile, '{bad json')
    assert.equal(shouldSkipMemorySnapshot(dir, skipFile), false)

    rmSync(skipFile)
    assert.equal(shouldSkipMemorySnapshot(dir, skipFile), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('#6 renderSnapshot：skip 文件命中 cwd 时返回空串，移除后恢复', () => {
  const dir = tempDir('dsh-skip-snap-')
  const saved = cleanEnv()
  try {
    process.env.DSH_HOME = dir
    const config = resolveConfig({ memoryDir: dir, reviewEnabled: false })
    const store = storeOf({ memory: ['[2026-12-15 10:00] 正文'] })
    const agent = agentWith(dir)
    const before = renderSnapshot(config, store, agent, counter)
    assert.notEqual(before, '', '无 skip 文件时正常渲染')
    writeFileSync(memoryInjectSkipFile(), JSON.stringify({ dirs: [dir] }))
    assert.equal(renderSnapshot(config, store, agent, counter), '', '命中 skip 时返回空串')
    rmSync(memoryInjectSkipFile())
    assert.ok(renderSnapshot(config, store, agent, counter).includes('正文'), '移除 skip 文件后恢复')
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
    rmSync(dir, { recursive: true, force: true })
  }
})
