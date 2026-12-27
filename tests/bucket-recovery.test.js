/**
 * issue #1 回归用例：工作目录拼写变化导致「项目记忆看起来全丢」。
 *
 * 场景：上游版本用 `session.header.cwd` 的**原始字符串**算桶名（Windows 上
 * 是反斜杠 `D:\newbeebird\...`），0.7.x 起宿主 `workingDirectory.get()` 返回
 * 正斜杠形式，而 `projectHash()` 会先归一化——两种拼写得到不同桶名，旧桶
 * 再也读不到。
 *
 * 修复后的保证：
 *   1. `projectDirFor` 按历史拼写找桶，而不是新建空桶；
 *   2. `entriesOf` 合并读取所有候选桶并去重（只读，不动盘）；
 *   3. 写入落点跟随有数据的旧桶，并写 `.cwd` 标记；
 *   4. 体检能列出孤儿桶，合并后条目进入当前桶、源目录移到 `.merged/` 备份。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CWD_MARKER,
  ENTRY_DELIMITER,
  MemoryStore,
  bucketEntryCount,
  inspectProjectBuckets,
  mergeProjectBucket,
  normalizeProjectCwd,
  projectBucketDirs,
  projectDirFor,
  projectHash,
  projectSpellings,
} from '../lib/store.js'
import { makeProjectDirResolver } from '../lib/sync/index.js'

const tempDir = () => mkdtempSync(join(tmpdir(), 'dsh-memory-buckets-'))
const clean = (dir) => rmSync(dir, { recursive: true, force: true })
const fwd = 'D:/newbeebird/ai/2048'
const back = 'D:\\newbeebird\\ai\\2048'
/** 旧版桶名：原始字符串的 sha1 前 12 位（不归一化）。 */
const rawHash = (cwd) => createHash('sha1').update(cwd).digest('hex').slice(0, 12)
const writeEntries = (dir, file, entries) => writeFileSync(join(dir, file), entries.join(ENTRY_DELIMITER) + '\n', 'utf8')

/** 造一个旧桶：目录名 = 反斜杠原哈希，MEMORY.md 里有一条旧记忆。 */
function seedLegacyBucket(baseDir, entry = '[2026-12-01 10:00] 旧版本写入的项目记忆') {
  const dir = join(baseDir, 'projects', rawHash(back))
  mkdirSync(dir, { recursive: true })
  writeEntries(dir, 'MEMORY.md', [entry])
  return dir
}

test('buckets: 正斜杠的当前目录能找到反斜杠拼写的旧桶', () => {
  const dir = tempDir()
  try {
    const legacy = seedLegacyBucket(dir)
    assert.notEqual(rawHash(back), projectHash(fwd), '前置条件：两种拼写的桶名必须不同')
    assert.equal(projectDirFor(dir, fwd), legacy)
    assert.equal(bucketEntryCount(legacy), 1)
  } finally {
    clean(dir)
  }
})

test('buckets: entriesOf 合并两个桶并去重（含同 id 的重复条目）', () => {
  const dir = tempDir()
  try {
    // 旧桶：一条带身份证的旧条目
    seedLegacyBucket(dir, '[2026-12-01 10:00] 旧版本写入的项目记忆 [id:aaaaaaaa]')
    // 新桶（当前写法）：同步/拷贝造成的同 id 条目 + 一条新条目
    const current = join(dir, 'projects', projectHash(fwd))
    mkdirSync(current, { recursive: true })
    writeEntries(current, 'MEMORY.md', [
      '[2026-12-01 10:00] 旧版本写入的项目记忆 [id:aaaaaaaa]',
      '[2026-12-09 18:00] 新版本写入的项目记忆',
    ])

    const store = new MemoryStore(dir)
    const entries = store.entriesOf('project', { session: { header: { cwd: fwd } } })
    assert.equal(entries.length, 2)
    assert.ok(entries.some((entry) => entry.includes('旧版本写入')))
    assert.ok(entries.some((entry) => entry.includes('新版本写入')))
  } finally {
    clean(dir)
  }
})

test('buckets: 写入落点跟随有数据的旧桶，并留下 .cwd 标记', () => {
  const dir = tempDir()
  try {
    const legacy = seedLegacyBucket(dir)
    const store = new MemoryStore(dir)
    const agent = { session: { header: { cwd: fwd } } }
    const result = store.add('project', '新版本追加的一条', agent)
    assert.equal(result.ok, true)
    assert.match(readFileSync(join(legacy, 'MEMORY.md'), 'utf8'), /新版本追加的一条/)
    assert.equal(readFileSync(join(legacy, CWD_MARKER), 'utf8').trim(), normalizeProjectCwd(fwd))
    // 没有因为正斜杠再建一个空桶
    const buckets = readdirSync(join(dir, 'projects'))
    assert.equal(buckets.filter((name) => !name.startsWith('.')).length, 1)
  } finally {
    clean(dir)
  }
})

test('buckets: 体检区分当前桶与孤儿桶，合并后条目不丢且源目录移走', () => {
  const dir = tempDir()
  try {
    const legacy = seedLegacyBucket(dir, '[2026-12-01 10:00] 旧桶唯一一条')
    const current = join(dir, 'projects', projectHash(fwd))
    mkdirSync(current, { recursive: true })
    writeEntries(current, 'MEMORY.md', ['[2026-12-09 18:00] 当前桶已有条目'])
    writeFileSync(join(current, CWD_MARKER), `${normalizeProjectCwd(fwd)}\n`, 'utf8')

    const report = inspectProjectBuckets(dir, fwd)
    assert.equal(report.current?.dir, current)
    // 旧桶已能被自动读取（在候选集里），因此归入 own；orphans 留给
    // “连候选拼写都覆盖不到、只能靠 .cwd 标记认出”的桶。
    assert.deepEqual(report.own.map((row) => row.dir), [legacy])

    const outcome = mergeProjectBucket(dir, legacy, current, fwd, { allowUnknown: true })
    assert.equal(outcome.merged, 1)
    const text = readFileSync(join(current, 'MEMORY.md'), 'utf8')
    assert.match(text, /旧桶唯一一条/)
    assert.match(text, /当前桶已有条目/)
    assert.equal(existsSync(legacy), false)
    const moved = readdirSync(join(dir, 'projects', '.merged'))
    assert.equal(moved.length, 1)
    assert.equal(bucketEntryCount(join(dir, 'projects', '.merged', moved[0])), 1)
    // 再次体检：旧桶已并入当前桶，不再出现在 own 里
    assert.equal(inspectProjectBuckets(dir, fwd).own.length, 0)
  } finally {
    clean(dir)
  }
})

test('buckets: 带 .cwd 标记的桶即使拼写不在候选集内也能被读到并合并', () => {
  const dir = tempDir()
  try {
    const weird = join(dir, 'projects', 'deadbeef0000')
    mkdirSync(weird, { recursive: true })
    writeEntries(weird, 'MEMORY.md', ['[2026-12-01 10:00] 来历不明的桶'])
    writeFileSync(join(weird, CWD_MARKER), `${normalizeProjectCwd(fwd)}\n`, 'utf8')
    // 当前桶先建好（否则 projectDirFor 会把唯一有数据的桶当成当前桶）
    const current = join(dir, 'projects', projectHash(fwd))
    mkdirSync(current, { recursive: true })
    writeEntries(current, 'MEMORY.md', ['[2026-12-09 18:00] 当前'])
    const report = inspectProjectBuckets(dir, fwd)
    assert.deepEqual(report.own.map((row) => row.dir), [weird])
    assert.equal(report.current?.dir, current)
    const outcome = mergeProjectBucket(dir, weird, current, fwd)
    assert.equal(outcome.merged, 1)
    assert.match(readFileSync(join(current, 'MEMORY.md'), 'utf8'), /来历不明的桶/)
  } finally {
    clean(dir)
  }
})

test('buckets: projectSpellings / projectBucketDirs 覆盖常见写法', () => {
  const spellings = projectSpellings(fwd)
  assert.ok(spellings.includes(fwd))
  if (process.platform === 'win32') assert.ok(spellings.includes(back))
  const dir = tempDir()
  try {
    const legacy = seedLegacyBucket(dir)
    assert.deepEqual(projectBucketDirs(dir, fwd), [legacy])
  } finally {
    clean(dir)
  }
})

test('buckets: 注入 projectDirResolver（0.8.1 装配路径）仍能读旧桶并补写 .cwd（issue #3/#7）', () => {
  const dir = tempDir()
  try {
    const legacy = seedLegacyBucket(dir)
    const store = new MemoryStore(dir, {
      projectDirResolver: makeProjectDirResolver({ memoryDir: dir, syncEnabled: false }),
    })
    const agent = { session: { header: { cwd: fwd } } }
    const entries = store.entriesOf('project', agent)
    assert.equal(entries.length, 1)
    assert.match(entries[0], /旧版本写入的项目记忆/)
    const result = store.add('project', '注入解析器后追加的一条', agent)
    assert.equal(result.ok, true)
    assert.match(readFileSync(join(legacy, 'MEMORY.md'), 'utf8'), /注入解析器后追加的一条/)
    assert.equal(readFileSync(join(legacy, CWD_MARKER), 'utf8').trim(), normalizeProjectCwd(fwd))
    assert.equal(readdirSync(join(dir, 'projects')).filter((name) => !name.startsWith('.')).length, 1)
  } finally {
    clean(dir)
  }
})
