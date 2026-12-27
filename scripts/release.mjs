/**
 * 发版收尾：推 tag → 等 release 工作流 → 没有就手动派发 → 校验资产。
 *
 * 背景：2026-12-09 推 `v0.7.8` 时 GitHub 没有派发 tag 的 push 事件（远端有 tag、
 * 事件流里却没有 refs/tags/v0.7.8），Release 靠人肉 `gh workflow run` 补的。
 * 这条路径不能靠"记得补"，所以固化成脚本：
 *
 *   1. 校验：工作区干净、tag 未存在、tag 指向 HEAD；
 *   2. 推分支与 tag（复用 scripts/push.mjs 的网络绕行）；
 *   3. 等 45 秒看有没有 `push` 事件触发的 release run；
 *   4. 没有就 `gh workflow run release.yml -f tag=...` 兜底；
 *   5. 盯到结束，校验 Release 的两个资产（版本名 + 稳定名）。
 *
 * 用法：node scripts/release.mjs <tag>     例：node scripts/release.mjs v0.7.9
 * 前置：本机有 gh（优先 PATH 上的 gh，其次 D:/Program Files/GitHub CLI/gh.exe，可用 GH_BIN 覆盖）且已登录。
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const tag = process.argv[2]
if (!tag || !/^v\d+\.\d+\.\d+(-[0-9a-z.]+)?$/i.test(tag)) {
  console.error('用法：node scripts/release.mjs v0.7.9')
  process.exit(2)
}

const GH_FALLBACK = process.platform === 'win32'
  ? 'D:/Program Files/GitHub CLI/gh.exe'
  : 'gh'

function resolveGh() {
  if (process.env.GH_BIN) return process.env.GH_BIN
  const probe = spawnSync('gh', ['--version'], { stdio: 'ignore', windowsHide: true })
  if (!probe.error && probe.status === 0) return 'gh'
  if (existsSync(GH_FALLBACK)) return GH_FALLBACK
  return 'gh'
}

const GH_BIN = resolveGh()
const REPO = process.env.GH_PUSH_REPO ?? 'EscapeKarma/dsh-memory-evolve'
const WAIT_TAG_EVENT_MS = 45_000

// 本仓库的约定：不写全局 git 配置，commit/tag 的身份一律走环境变量
// （见 docs/DEVELOPING-WINDOWS.md）。脚本自己兜底，免得手跑时忘带。
const GIT_ENV = {
  GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME ?? 'EscapeKarma',
  GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL ?? '41408711+EscapeKarma@users.noreply.github.com',
  GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME ?? process.env.GIT_AUTHOR_NAME ?? 'EscapeKarma',
  GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL ?? process.env.GIT_AUTHOR_EMAIL ?? '41408711+EscapeKarma@users.noreply.github.com',
}

/** 跑命令并返回 stdout（失败抛错）。 */
function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...GIT_ENV, ...(opts.env ?? {}) },
  }).trim()
}

/** gh 便捷封装。 */
function gh(args) {
  return run(GH_BIN, args)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 找该 tag 最近一次 release 工作流 run（可能没有）。 */
function findReleaseRun() {
  const raw = gh(['run', 'list', '--repo', REPO, '--workflow', 'release.yml', '--limit', '20', '--json',
    'databaseId,event,headBranch,createdAt,status,conclusion'])
  const runs = JSON.parse(raw)
  return runs.find((r) => r.headBranch === tag) ?? null
}

async function main() {
  // 1) 前置校验
  const dirty = run('git', ['status', '--porcelain'])
  if (dirty) {
    console.error('✗ 工作区不干净，先提交或 stash：')
    console.error(dirty.split('\n').slice(0, 10).join('\n'))
    process.exit(1)
  }
  const head = run('git', ['rev-parse', 'HEAD'])
  const tagExists = run('git', ['tag', '-l', tag])
  if (tagExists) {
    const target = run('git', ['rev-list', '-n', '1', tag])
    if (target !== head) {
      console.error(`✗ tag ${tag} 已存在且指向 ${target.slice(0, 7)}，不是 HEAD ${head.slice(0, 7)}`)
      process.exit(1)
    }
    console.log(`· tag ${tag} 已存在且指向 HEAD，跳过创建`)
  } else {
    run('git', ['tag', '-a', tag, '-m', tag])
    console.log(`✓ 创建 tag ${tag}`)
  }

  // 2) 推分支与 tag（push.mjs 自带直连 → 代理重试）
  const branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD'])
  run(process.execPath, ['scripts/push.mjs', 'origin', branch])
  run(process.execPath, ['scripts/push.mjs', 'origin', tag])
  console.log(`✓ 已推送 ${branch} 与 ${tag}`)

  // 3) 等 tag 事件派发；4) 没有就手动兜底
  const deadline = Date.now() + WAIT_TAG_EVENT_MS
  let found = null
  while (Date.now() < deadline) {
    found = findReleaseRun()
    if (found) break
    await sleep(5000)
  }
  if (found) {
    console.log(`✓ tag 事件已派发 run ${found.databaseId}（event=${found.event}）`)
  } else {
    console.log('· 45 秒内没有 tag 触发的 run，手动派发')
    const out = gh(['workflow', 'run', 'release.yml', '--repo', REPO, '-f', `tag=${tag}`])
    console.log(out)
    await sleep(8000)
    found = findReleaseRun()
    if (!found) {
      console.error('✗ 手动派发后仍找不到 run，请到 Actions 页面确认')
      process.exit(1)
    }
    console.log(`✓ 手动派发 run ${found.databaseId}`)
  }

  // 5) 盯到结束 + 校验资产
  gh(['run', 'watch', String(found.databaseId), '--repo', REPO, '--exit-status'])
  console.log('✓ release 工作流成功')

  const view = gh(['release', 'view', tag, '--repo', REPO, '--json', 'tagName,isPrerelease,assets'])
  const info = JSON.parse(view)
  const names = info.assets.map((a) => a.name)
  const expected = [`dsh-memory-evolve-${tag.replace(/^v/, '')}.tgz`, 'dsh-memory-evolve.tgz']
  const missing = expected.filter((n) => !names.includes(n))
  if (missing.length) {
    console.error(`✗ Release 缺少资产：${missing.join(', ')}（现有：${names.join(', ')}）`)
    process.exit(1)
  }
  console.log(`✓ Release ${tag} 资产齐全：${names.join(' / ')}`)
  console.log(`  https://github.com/${REPO}/releases/tag/${tag}`)
}

main().catch((error) => {
  console.error(`✗ ${error.message}`)
  process.exit(1)
})
