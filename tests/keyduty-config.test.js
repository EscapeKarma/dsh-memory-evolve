/**
 * #117：收尾提示 snap.keyDuty 的可配置性。
 *
 * 上游用户反馈：keyDuty 只按「重要性」把关，模型容易把「哪个脚本负责哪个
 * 模块、命令怎么跑」这类行为信息写进 key，导致 key 过时且每回合注入。
 * 本版做两件事：
 *   1. 内置文案补排除项（只装可验证的事实/约定/待办，行为信息不复述）；
 *   2. 新增 keyDutyText：团队可用自己的措辞替换该行（空串 = 用内置文案）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig, renderSnapshot, validateRuntimePatch } from '../lib/index.js'
import { MemoryStore } from '../lib/store.js'
import { setLocale } from '../lib/i18n.js'

setLocale('zh')

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-keyduty-'))
}

function render(config, dir) {
  const store = new MemoryStore(dir, config)
  const agent = { session: { id: 'sess-key', header: { cwd: '/p' } } }
  return renderSnapshot(config, store, agent)
}

test('#117：默认文案包含「行为信息不复述」的排除项', () => {
  const dir = tempDir()
  try {
    const config = resolveConfig({ memoryDir: dir })
    const snap = render(config, dir)
    assert.ok(snap.includes('target=key'), '默认应注入 key 收尾提示')
    assert.ok(snap.includes('命令、参数'), '默认文案应排除命令/参数这类行为信息')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('#117：keyDutyText 非空时替换内置文案', () => {
  const dir = tempDir()
  try {
    const custom = '本团队约定：key 只记对外承诺与契约，命令与实现细节一律不进 key'
    const config = resolveConfig({ memoryDir: dir, keyDutyText: custom })
    const snap = render(config, dir)
    assert.ok(snap.includes(custom), '自定义文案应出现在快照里')
    assert.ok(!snap.includes('命令、参数、脚本入口'), '自定义文案生效时不应再出现内置文案')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('#117：perTurnKeyWrites=false 时整行消失（与自定义文案无关）', () => {
  const dir = tempDir()
  try {
    const config = resolveConfig({ memoryDir: dir, perTurnKeyWrites: false, keyDutyText: '不该出现' })
    const snap = render(config, dir)
    assert.ok(!snap.includes('不该出现'), '关闭后自定义文案也不该注入')
    assert.ok(!snap.includes('命令、参数、脚本入口'), '关闭后不应出现内置 key 收尾提示')
    assert.ok(!snap.includes('长期约定/决策/架构/踩坑'), '关闭后不应出现 key 收尾提示')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('#117：keyDutyText 的校验（长度上限 / 分节号 / 控制字符）', () => {
  assert.throws(() => validateRuntimePatch('keyDutyText', 'x'.repeat(501)), /keyDutyText/)
  assert.throws(() => validateRuntimePatch('keyDutyText', '含 § 不行'), /keyDutyText/)
  assert.throws(() => validateRuntimePatch('keyDutyText', '带\u0001控制字符'), /keyDutyText/)
  assert.doesNotThrow(() => validateRuntimePatch('keyDutyText', ''))
})
