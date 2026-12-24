/**
 * dsh-memory-evolve — 全局书签来源解析测试（#16）。
 *
 * 覆盖 src/client/bookmark-sources.ts 纯逻辑：
 *   - 官方 sessions / workspaces 快照的读取与安全降级；
 *   - 活跃 / 已存档 / 源会话不可用 / 未知 四种状态；
 *   - 实时标题、工作区优先，创建时快照兜底；
 *   - 新建书签的来源快照抓取、搜索文本与短会话标识。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  emptyBookmarkRuntime,
  getBookmarkSourceSnapshot,
  readBookmarkRuntime,
  resolveBookmarkSource,
  shortSessionId,
  pathBasename,
  bookmarkSearchText,
  bookmarkMatchesQuery,
} from '../src/client/bookmark-sources.ts'

function serviceCtx() {
  const sessionsSnapshot = {
    phase: 'ready',
    ids: ['session-s1', 'session-s2'],
    byId: {
      'session-s1': { id: 'session-s1', title: '旧标题', displayTitle: '新标题', cwd: 'D:\\Downloads\\DSH2' },
      'session-s2': { id: 'session-s2', cwd: 'D:\\work\\projB' },
    },
  }
  const workspacesSnapshot = {
    items: [
      { title: '工作区A', path: 'D:\\work\\a', sessionIds: ['session-s1'] },
      { path: 'D:\\work\\projB', sessionIds: ['session-s2'] },
    ],
    archivedSessionIds: ['session-archived'],
  }
  return {
    sessionsSnapshot,
    workspacesSnapshot,
    get(name) {
      if (name === 'sessions') return { list: { getSnapshot: () => sessionsSnapshot } }
      if (name === 'workspaces') return { list: { getSnapshot: () => workspacesSnapshot } }
      return undefined
    },
  }
}

test('pathBasename: Windows 与 POSIX 路径末段、空路径', () => {
  assert.equal(pathBasename('D:\\Downloads\\DSH2\\dsh-memory-evolve'), 'dsh-memory-evolve')
  assert.equal(pathBasename('D:\\Downloads\\DSH2\\'), 'DSH2')
  assert.equal(pathBasename('/home/me/project/'), 'project')
  assert.equal(pathBasename('plain'), 'plain')
  assert.equal(pathBasename(''), '')
  assert.equal(pathBasename('   '), '')
})

test('shortSessionId: 去 session- 前缀取前 8 位；短/空输入安全', () => {
  assert.equal(shortSessionId('session-0b97eff1-a293-4a08-9119-aebc10ae333c'), '0b97eff1…')
  assert.equal(shortSessionId('session-abc'), 'abc')
  assert.equal(shortSessionId('12345678'), '12345678')
  assert.equal(shortSessionId('123456789'), '12345678…')
  assert.equal(shortSessionId(''), '?')
})

test('readBookmarkRuntime: 读取官方快照，实时标题/工作区优先，路径兜底', () => {
  const ctx = serviceCtx()
  const runtime = readBookmarkRuntime(ctx)
  assert.equal(runtime.hasSessionService, true)
  assert.equal(runtime.hasWorkspaceService, true)
  assert.equal(runtime.sessionsReady, true)
  assert.equal(runtime.workspacesReady, true)
  assert.equal(runtime.titles['session-s1'], '新标题')
  assert.equal(runtime.titles['session-s2'], 'projB')
  assert.equal(runtime.workspaces['session-s1'], '工作区A')
  assert.equal(runtime.workspaces['session-s2'], 'projB')
  assert.equal(runtime.liveIds['session-s1'], true)
  assert.equal(runtime.liveIds['session-s2'], true)
  assert.equal(runtime.archivedIds['session-archived'], true)
})

test('resolveBookmarkSource: 活跃 / 已存档 / 源会话不可用，实时名称优先、快照兜底', () => {
  const runtime = readBookmarkRuntime(serviceCtx())

  const active = resolveBookmarkSource(
    { sessionId: 'session-s1', sessionTitle: '旧快照标题', workspaceName: '旧快照工作区' },
    runtime,
  )
  assert.equal(active.state, 'active')
  assert.equal(active.title, '新标题')
  assert.equal(active.workspace, '工作区A')
  assert.equal(active.sessionId, 'session-s1')

  // 改名后实时名称覆盖旧快照（simulate 官方快照改名）
  const renamedCtx = serviceCtx()
  renamedCtx.sessionsSnapshot.byId['session-s1'].displayTitle = '再次改名'
  renamedCtx.sessionsSnapshot.byId['session-s1'].title = '再次改名'
  const renamed = resolveBookmarkSource(
    { sessionId: 'session-s1', sessionTitle: '旧快照标题', workspaceName: '旧快照工作区' },
    readBookmarkRuntime(renamedCtx),
  )
  assert.equal(renamed.title, '再次改名')
  assert.equal(renamed.workspace, '工作区A')

  const archived = resolveBookmarkSource(
    { sessionId: 'session-archived', sessionTitle: '已存档快照标题', workspaceName: '已存档工作区' },
    runtime,
  )
  assert.equal(archived.state, 'archived')
  assert.equal(archived.title, '已存档快照标题')
  assert.equal(archived.workspace, '已存档工作区')

  const missing = resolveBookmarkSource(
    { sessionId: 'session-deleted', sessionTitle: '被删会话的快照', workspaceName: '旧工作区' },
    runtime,
  )
  assert.equal(missing.state, 'missing')
  assert.equal(missing.title, '被删会话的快照')
  assert.equal(missing.workspace, '旧工作区')

  // 旧书签没有快照字段：不报错，长度为空由 UI 兜底
  const old = resolveBookmarkSource({ sessionId: 'session-deleted' }, runtime)
  assert.equal(old.state, 'missing')
  assert.equal(old.title, '')
  assert.equal(old.workspace, '')
})

test('readBookmarkRuntime: 服务缺失 / loading / 抛错都降级为 unknown，不误报已删除', () => {
  const empty = readBookmarkRuntime(undefined)
  assert.deepEqual(empty, emptyBookmarkRuntime())
  assert.equal(empty.sessionsReady, false)
  assert.equal(resolveBookmarkSource({ sessionId: 'session-x', sessionTitle: '快照标题' }, empty).state, 'unknown')
  assert.equal(resolveBookmarkSource({ sessionId: 'session-x', sessionTitle: '快照标题' }, empty).title, '快照标题')

  const throwing = { get() { throw new Error('service unavailable') } }
  assert.equal(readBookmarkRuntime(throwing).sessionsReady, false)
  assert.equal(readBookmarkRuntime(throwing).hasSessionService, false)

  const loading = readBookmarkRuntime({
    get(name) {
      if (name === 'sessions') return { list: { getSnapshot: () => ({ phase: 'loading', ids: [], byId: {} }) } }
      return undefined
    },
  })
  assert.equal(loading.hasSessionService, true)
  assert.equal(loading.sessionsReady, false)
  const bookmark = { sessionId: 'session-s1', sessionTitle: '创建时标题', workspaceName: '创建时工作区' }
  const resolved = resolveBookmarkSource(bookmark, loading)
  assert.equal(resolved.state, 'unknown')
  assert.equal(resolved.title, '创建时标题')
  assert.equal(resolved.workspace, '创建时工作区')
})

test('readBookmarkRuntime: 直接传快照对象也可读；非数组 items / 异常字段不炸', () => {
  const runtime = readBookmarkRuntime({
    get(name) {
      if (name === 'sessions') {
        return { list: { ids: ['s1'], byId: { s1: { id: 's1', displayTitle: '直接快照标题' } } } }
      }
      if (name === 'workspaces') {
        return { list: { items: { k: { title: '对象形态工作区', sessionIds: ['s1'] } }, archivedSessionIds: 'bad' } }
      }
      return undefined
    },
  })
  assert.equal(runtime.sessionsReady, true)
  assert.equal(runtime.titles.s1, '直接快照标题')
  assert.equal(runtime.workspaces.s1, '对象形态工作区')
  assert.equal(runtime.archivedIds.bad, undefined)
})

test('getBookmarkSourceSnapshot: 新建书签抓取实时标题与工作区；无服务时返回 null', () => {
  const ctx = serviceCtx()
  assert.deepEqual(getBookmarkSourceSnapshot(ctx, 'session-s1'), {
    sessionTitle: '新标题',
    workspaceName: '工作区A',
  })
  assert.deepEqual(getBookmarkSourceSnapshot(ctx, 'session-s2'), {
    sessionTitle: 'projB',
    workspaceName: 'projB',
  })
  assert.deepEqual(getBookmarkSourceSnapshot(undefined, 'session-s1'), {
    sessionTitle: null,
    workspaceName: null,
  })
  assert.deepEqual(getBookmarkSourceSnapshot({ get: () => undefined }, 'session-s1'), {
    sessionTitle: null,
    workspaceName: null,
  })
})

test('bookmarkSearchText / bookmarkMatchesQuery: 标签、摘要、实时/快照标题、工作区、会话 id；大小写不敏感', () => {
  const runtime = readBookmarkRuntime(serviceCtx())
  const bookmark = {
    sessionId: 'session-s1',
    label: 'Design Decision',
    summary: '接口拆分与兼容方案',
    sessionTitle: '旧快照标题',
    workspaceName: '旧快照工作区',
  }
  const text = bookmarkSearchText(bookmark, runtime)
  assert.match(text, /design decision/)
  assert.match(text, /接口拆分与兼容方案/)
  assert.match(text, /新标题/)
  assert.match(text, /工作区a/)
  assert.match(text, /旧快照标题/)
  assert.match(text, /session-s1/)
  for (const q of ['design', 'DESIGN', '接口拆分', '新标题', '工作区A', '旧快照工作区', 'session-s1']) {
    assert.equal(bookmarkMatchesQuery(bookmark, runtime, q), true, `应匹配：${q}`)
  }
  assert.equal(bookmarkMatchesQuery(bookmark, runtime, '不存在的关键词'), false)
  assert.equal(bookmarkMatchesQuery(bookmark, runtime, ''), true)
  assert.equal(bookmarkMatchesQuery(bookmark, runtime, '   '), true)
})
