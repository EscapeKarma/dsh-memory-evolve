/**
 * 体检页 V2：inspectAllProjectBuckets 全局桶扫描。
 *
 * 背景：体检页原先只扫「本会话工作目录」的桶，换过目录 / 历史拼写 / 别的
 * 机器写过的桶都看不见。V2 提供全局只读总览（条数 + .cwd 标记 + 修改时间）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectAllProjectBuckets } from '../lib/store.js'

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-buckets-all-'))
}

function seed(base, name, files, cwd, mtimeOffset = 0) {
  const dir = join(base, 'projects', name)
  mkdirSync(dir, { recursive: true })
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text)
  if (cwd !== null) writeFileSync(join(dir, '.cwd'), `${cwd}\n`)
  return dir
}

test('inspectAllProjectBuckets：列出所有桶、条数、cwd 标记', () => {
  const base = tempDir()
  try {
    seed(base, 'aaaa00000000', { 'MEMORY.md': '[2026-01-01] a\n§\n[2026-01-02] b\n' }, 'D:/work/alpha')
    seed(base, 'bbbb11111111', { 'KEY.md': '[2026-01-03] only key\n' }, null)
    // 空目录（没有任何记忆文件）不应出现
    mkdirSync(join(base, 'projects', 'cccc22222222'), { recursive: true })

    const { buckets } = inspectAllProjectBuckets(base)
    assert.equal(buckets.length, 2, `应只列出有数据的桶，实际 ${JSON.stringify(buckets.map((b) => b.name))}`)
    const byName = Object.fromEntries(buckets.map((b) => [b.name, b]))
    assert.equal(byName.aaaa00000000.entries, 2)
    assert.equal(byName.aaaa00000000.cwd, 'D:/work/alpha', '应读出 .cwd 标记并归一成正斜杠')
    assert.equal(byName.bbbb11111111.entries, 1)
    assert.equal(byName.bbbb11111111.cwd, null, '没有 .cwd 时应为 null（界面显示"未标记"）')
    assert.ok(byName.bbbb11111111.bytes > 0)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('inspectAllProjectBuckets：没有 projects/ 时返回空表而不是抛错', () => {
  const base = tempDir()
  try {
    const { buckets } = inspectAllProjectBuckets(base)
    assert.deepEqual(buckets, [])
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
