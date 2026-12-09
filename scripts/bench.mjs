/**
 * 性能基准：快照渲染 / 检索 / 追加写入。
 *
 * 目的：给"每次对话注入"这条最贵的路径留一条可复现的刻度线，发版前跑一次，
 * 有回归就能看见。只读临时目录，不碰真实记忆库。
 *
 * 用法：
 *   node scripts/bench.mjs                 # 默认 2000 条、5 轮
 *   node scripts/bench.mjs --entries=500 --runs=3
 *
 * 输出：一张 Markdown 表（可直接贴进 PR / issue）。
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig, renderSnapshot } from '../lib/index.js'
import { MemoryStore } from '../lib/store.js'
import { searchIndices } from '../lib/memory-rank.js'
import { setLocale } from '../lib/i18n.js'

setLocale('zh')

/** 解析 `--key=value` 形式的参数。 */
function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  if (!hit) return fallback
  const value = Number(hit.slice(name.length + 3))
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

const ENTRIES = arg('entries', 2000)
const RUNS = arg('runs', 5)
const ENTRY_DELIMITER = '\n§\n'

/** 造一条形态接近真实记忆的条目（含时间头、标签、正文）。 */
function makeEntry(i) {
  const stamp = `2026-11-${String((i % 28) + 1).padStart(2, '0')} ${String(i % 24).padStart(2, '0')}:00`
  const tags = i % 3 === 0 ? ' [tag:工程] [summary:第' + i + '条摘要]' : ''
  const body = [
    `第 ${i} 条基准记忆：DSH 是个本地优先的记忆插件，`,
    `它会在每轮对话开始时渲染快照，把 memory / user / key 注入上下文。`,
    `这条内容用于测量渲染与检索的固定成本，不含任何真实用户数据。`,
  ].join('')
  return `[${stamp}]${tags} ${body}`
}

/** 毫秒计时。 */
function now() {
  return Number(process.hrtime.bigint() / 1000n) / 1000
}

/** 跑 n 次取 P50（毫秒）。 */
function p50(n, fn) {
  const samples = []
  for (let i = 0; i < n; i += 1) {
    const t0 = now()
    fn(i)
    samples.push(now() - t0)
  }
  samples.sort((a, b) => a - b)
  return samples[Math.floor(samples.length / 2)]
}

function main() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bench-'))
  const projectDir = join(dir, 'projects', 'bench0000000')
  mkdirSync(projectDir, { recursive: true })

  // 直接写文件播种（比逐条 add 快得多，也更接近"用了很久的老库"）。
  const memoryText = Array.from({ length: ENTRIES }, (_, i) => makeEntry(i)).join(ENTRY_DELIMITER)
  writeFileSync(join(dir, 'MEMORY.md'), `${memoryText}\n`)
  writeFileSync(join(dir, 'USER.md'), `${Array.from({ length: Math.min(ENTRIES, 200) }, (_, i) => `用户偏好第 ${i} 条：回答简洁，先给结论。`).join(ENTRY_DELIMITER)}\n`)
  writeFileSync(join(projectDir, 'MEMORY.md'), `${Array.from({ length: 300 }, (_, i) => `项目进展第 ${i} 条：完成了某个子任务。`).join(ENTRY_DELIMITER)}\n`)
  writeFileSync(join(projectDir, 'KEY.md'), `${Array.from({ length: 50 }, (_, i) => `项目关键事实第 ${i} 条：部署在本地。`).join(ENTRY_DELIMITER)}\n`)

  const config = resolveConfig({ memoryDir: dir, projectInjectMode: 'always', dailyInjectMode: 'always' })
  const store = new MemoryStore(dir, config)
  const agent = { session: { id: 'bench-session', header: { cwd: 'D:\\bench\\project' } } }

  // 冷读一次，触发索引/缓存构建。
  const entries = store.entriesOf('memory', agent)
  const readMs = p50(RUNS, () => store.entriesOf('memory', agent))

  const snapshotMs = p50(RUNS, () => renderSnapshot(config, store, agent))
  const snapshot = renderSnapshot(config, store, agent)

  const queries = [
    ['关键词', '记忆插件'],
    ['整句提问', 'DSH 记忆插件是怎么把记忆注入到上下文里的？'],
    ['标签', '[tag:工程]'],
  ]
  const searchRows = queries.map(([label, q]) => {
    const ms = p50(Math.max(3, RUNS), () => searchIndices(entries, q, { rank: true }))
    const hit = searchIndices(entries, q, { rank: true })
    return { label, ms, matched: hit.matched }
  })

  const addMs = p50(Math.max(3, Math.min(10, RUNS)), (i) => {
    store.add('memory', `基准追加第 ${i} 条：用于测量写入路径的固定成本。`, agent)
  })

  const kb = (s) => (Buffer.byteLength(s, 'utf8') / 1024).toFixed(1)

  console.log('| 指标 | 值 |')
  console.log('| --- | --- |')
  console.log(`| 条目数（memory 轨） | ${entries.length} |`)
  console.log(`| 快照字符数 | ${snapshot.length}（${kb(snapshot)} KB） |`)
  console.log(`| 读轨 P50 | ${readMs.toFixed(1)} ms |`)
  console.log(`| 渲染快照 P50 | ${snapshotMs.toFixed(1)} ms |`)
  for (const row of searchRows) console.log(`| 检索·${row.label}（命中 ${row.matched}） | ${row.ms.toFixed(1)} ms |`)
  console.log(`| 追加一条（含 fsync）P50 | ${addMs.toFixed(1)} ms |`)
  console.log(`\n> 环境：entries=${ENTRIES} runs=${RUNS}`)

  rmSync(dir, { recursive: true, force: true })
}

main()
