/**
 * 0.7.10 回归用例：合并桶的安全约束与撤销。
 *
 * 背景（issue #1 后续）：体检页早先允许把「任何有数据的桶」合并到当前项目，
 * 用户误把别的项目的桶并了进来，原项目的日志/关键记忆“看起来全没了”。
 * 现在：
 *   1. 源桶带 `.cwd` 且与当前工作目录不一致 → 拒绝（属于别的项目）；
 *   2. 源桶没有 `.cwd` 标记 → 默认拒绝，必须显式 `allowUnknown`（界面上的
 *      「来源不明」确认）；
 *   3. 每次合并写台账；`undoProjectMerge` 能摘掉并入的条目并把源桶搬回原位。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CWD_MARKER,
  ENTRY_DELIMITER,
  MERGES_FILE,
  inspectProjectBuckets,
  mergeProjectBucket,
  normalizeProjectCwd,
  projectHash,
  undoProjectMerge,
} from '../lib/store.js'

const tempDir = () => mkdtempSync(join(tmpdir(), 'dsh-memory-merge-'))
const clean = (dir) => rmSync(dir, { recursive: true, force: true })
const fwd = 'D:/newbeebird/ai/2048'
const other = 'D:/some/other/project'
const writeEntries = (dir, file, entries) => writeFileSync(join(dir, file), entries.join(ENTRY_DELIMITER) + '\n', 'utf8')

function seedBucket(baseDir, name, marker, entries) {
  const dir = join(baseDir, 'projects', name)
  mkdirSync(dir, { recursive: true })
  if (entries !== undefined) writeEntries(dir, 'MEMORY.md', entries)
  if (marker !== null) writeFileSync(join(dir, CWD_MARKER), `${marker}\n`, 'utf8')
  return dir
}

function seedCurrent(baseDir) {
  const current = join(baseDir, 'projects', projectHash(fwd))
  mkdirSync(current, { recursive: true })
  writeEntries(current, 'MEMORY.md', ['[2026-12-09 18:00] 当前桶已有条目'])
  writeFileSync(join(current, CWD_MARKER), `${normalizeProjectCwd(fwd)}\n`, 'utf8')
  return current
}

test('合并守卫：没有 .cwd 标记的桶默认拒绝，显式 allowUnknown 才允许', () => {
  const dir = tempDir()
  try {
    const current = seedCurrent(dir)
    const unknown = seedBucket(dir, 'deadbeef0000', null, ['[2026-12-01 10:00] 来历不明'])
    assert.throws(
      () => mergeProjectBucket(dir, unknown, current, fwd),
      /没有目录标记/,
    )
    assert.ok(existsSync(unknown), '拒绝后源桶必须原封不动')
    const outcome = mergeProjectBucket(dir, unknown, current, fwd, { allowUnknown: true })
    assert.equal(outcome.merged, 1)
    assert.match(readFileSync(join(current, 'MEMORY.md'), 'utf8'), /来历不明/)
  } finally {
    clean(dir)
  }
})

test('合并守卫：属于其它项目的桶（.cwd 指向别处）即使 allowUnknown 也拒绝', () => {
  const dir = tempDir()
  try {
    const current = seedCurrent(dir)
    const foreign = seedBucket(dir, 'cafebabe0000', normalizeProjectCwd(other), ['[2026-12-01 10:00] 别人的项目'])
    assert.throws(
      () => mergeProjectBucket(dir, foreign, current, fwd, { allowUnknown: true }),
      /属于另一个项目/,
    )
    assert.ok(existsSync(foreign))
    assert.doesNotMatch(readFileSync(join(current, 'MEMORY.md'), 'utf8'), /别人的项目/)
  } finally {
    clean(dir)
  }
})

test('体检：foreign 桶标记为不可合并，unknown 桶可合并', () => {
  const dir = tempDir()
  try {
    seedCurrent(dir)
    seedBucket(dir, 'cafebabe0000', normalizeProjectCwd(other), ['[2026-12-01 10:00] 别人的项目'])
    seedBucket(dir, 'deadbeef0000', null, ['[2026-12-01 10:00] 来历不明'])
    const report = inspectProjectBuckets(dir, fwd)
    const foreign = report.orphans.find((row) => row.name === 'cafebabe0000')
    const unknown = report.orphans.find((row) => row.name === 'deadbeef0000')
    assert.equal(foreign?.kind, 'foreign')
    assert.equal(foreign?.mergeable, false)
    assert.equal(unknown?.kind, 'unknown')
    assert.equal(unknown?.mergeable, true)
  } finally {
    clean(dir)
  }
})

test('撤销合并：摘掉并入的条目、源桶搬回原位、台账清空', () => {
  const dir = tempDir()
  try {
    const current = seedCurrent(dir)
    const source = seedBucket(dir, 'deadbeef0000', normalizeProjectCwd(fwd), ['[2026-12-01 10:00] 唯一一条旧记忆'])
    const outcome = mergeProjectBucket(dir, source, current, fwd)
    assert.equal(outcome.merged, 1)
    assert.equal(existsSync(source), false)
    assert.equal(inspectProjectBuckets(dir, fwd).merges.length, 1)

    const undo = undoProjectMerge(dir, current, outcome.id)
    assert.equal(undo.removed, 1)
    assert.equal(existsSync(source), true, '源桶必须回到 projects/<原名>')
    assert.match(readFileSync(join(source, 'MEMORY.md'), 'utf8'), /唯一一条旧记忆/)
    assert.doesNotMatch(readFileSync(join(current, 'MEMORY.md'), 'utf8'), /唯一一条旧记忆/)
    assert.match(readFileSync(join(current, 'MEMORY.md'), 'utf8'), /当前桶已有条目/)
    assert.equal(inspectProjectBuckets(dir, fwd).merges.length, 0)
    assert.equal(existsSync(join(current, MERGES_FILE)), false)
    assert.deepEqual(readdirSync(join(dir, 'projects', '.merged')), [])
  } finally {
    clean(dir)
  }
})

test('撤销合并：未知记录 id 报错而不是静默成功', () => {
  const dir = tempDir()
  try {
    const current = seedCurrent(dir)
    assert.throws(() => undoProjectMerge(dir, current, 'nope'), /找不到这条合并记录/)
  } finally {
    clean(dir)
  }
})

test('源码契约：横幅只列「来源不明」的桶，可读取的旧桶折叠，其它项目的桶不进横幅', () => {
  const view = readFileSync(join(process.cwd(), 'src', 'client', 'MemoryTabView.tsx'), 'utf8')
  // 顶部醒目提示只对 unknown 生效（用户 2026-12-10 反馈：已确认属于别的项目
  // 的桶不该再当“发现问题”提醒）。
  assert.match(view, /unknownBuckets\.length > 0/)
  assert.match(view, /unknownBuckets\.map\(bucketRow\)/)
  assert.doesNotMatch(view, /orphanBuckets\.map\(/)
  assert.match(view, /row\.kind === 'unknown'\)/)
  // 其它项目的桶两类列表都不进，只在「全部记忆桶」总览里可见。
  assert.match(view, /row\.kind !== 'foreign'/)
  // 旧版升级留下的、仍能读到的桶收在折叠项里。
  assert.match(view, /ownBuckets\.length > 0/)
  assert.match(view, /memoryTab\.buckets\.ownSummary/)
  const i18n = readFileSync(join(process.cwd(), 'src', 'client', 'index.ts'), 'utf8')
  assert.ok(i18n.includes("'memoryTab.buckets.ownSummary': '有 {n} 个仍可读取的旧记忆桶"))
})
