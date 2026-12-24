/**
 * 会话书签 — 跨会话来源信息的纯逻辑（不依赖 React / DOM，零依赖）。
 *
 * DSH 0.3.0-rc.5 客户端提供两组官方只读快照：
 *   - ctx.get('sessions').list.getSnapshot()
 *       { ids, byId: { [id]: { id, title?, displayTitle?, cwd?, ... } } }
 *   - ctx.get('workspaces').list.getSnapshot()
 *       { items: [{ title, path, sessionIds, ... }], archivedSessionIds: string[] }
 *
 * 这里只做「快照 → 书签来源标题/工作区/状态」的解析，不修改数据：
 *   - 活跃会话：官方快照里的实时标题/归属工作区；改名后自动跟着变。
 *   - 已归档：状态取归档名单；标题优先实时，缺失时用创建时快照。
 *   - 已删除（源会话不可用）：书签仍在，标题/工作区回退到创建时快照。
 *   - 旧版 DSH 没有上述服务/快照时：返回 unknown，不误报成已删除；
 *     标题/工作区仍可用创建时快照兜底，跳转仍走旧的 openSessionCompat。
 *
 * 旧书签没有 sessionTitle / workspaceName 字段，完全兼容（只读旧字段）。
 *
 * @module dsh-memory-evolve/client/bookmark-sources
 */

/** 读取服务的最小上下文形状（cordis ctx.get）。 */
export interface ServiceReader {
  get?: (name: string) => unknown
}

/** 书签记录里可选的来源快照字段（本次新增；旧记录没有）。 */
export interface BookmarkSourceLike {
  sessionId: string
  label?: string
  summary?: string
  sessionTitle?: string | null
  workspaceName?: string | null
}

/** 创建书签时顺手保存的最小来源快照。 */
export interface BookmarkSourceSnapshot {
  sessionTitle: string | null
  workspaceName: string | null
}

/** 解析所需的一组只读运行时数据（每次从官方快照重新读取）。 */
export interface BookmarkRuntimeSnapshot {
  sessionsReady: boolean
  workspacesReady: boolean
  hasSessionService: boolean
  hasWorkspaceService: boolean
  /** sessionId → 官方实时标题（displayTitle 优先）。 */
  titles: Record<string, string>
  /** sessionId → 所属工作区标题（无标题时退路径末段）。 */
  workspaces: Record<string, string>
  /** 当前会话列表里的活跃会话 id 集合（对象当轻量 Set）。 */
  liveIds: Record<string, true>
  /** 工作区快照里的已归档会话 id 集合。 */
  archivedIds: Record<string, true>
}

/** 单个书签解析后的来源视图。 */
export interface ResolvedBookmarkSource {
  state: 'active' | 'archived' | 'missing' | 'unknown'
  /** 实时标题 > 创建时快照 > ''（UI 负责未知会话兜底）。 */
  title: string
  /** 实时工作区 > 创建时工作区快照 > ''。 */
  workspace: string
  sessionId: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    const t = text(value)
    if (t !== '') return t
  }
  return ''
}

/** 路径末段（Windows / POSIX 分隔符都支持）；用于工作区没有标题时兜底。 */
export function pathBasename(path: string): string {
  const parts = text(path).split(/[\\/]+/).filter((part) => part !== '')
  return parts.length > 0 ? parts[parts.length - 1] : ''
}

function snapshotOf(value: unknown): unknown {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'object' && typeof (value as { getSnapshot?: unknown }).getSnapshot === 'function') {
    try {
      return (value as { getSnapshot: () => unknown }).getSnapshot()
    } catch {
      return undefined
    }
  }
  return typeof value === 'object' ? value : undefined
}

/** 空运行时快照（旧宿主 / 服务还没挂载时）。 */
export function emptyBookmarkRuntime(): BookmarkRuntimeSnapshot {
  return {
    sessionsReady: false,
    workspacesReady: false,
    hasSessionService: false,
    hasWorkspaceService: false,
    titles: {},
    workspaces: {},
    liveIds: {},
    archivedIds: {},
  }
}

/**
 * 从客户端 ctx 读取一次官方快照。任何未知/缺失/异常的接口都安全降级为
 * unknown，绝不抛错（旧 DSH 也能正常打开全局书签列表）。
 */
export function readBookmarkRuntime(ctx: ServiceReader | undefined): BookmarkRuntimeSnapshot {
  const runtime = emptyBookmarkRuntime()
  if (!ctx || typeof ctx.get !== 'function') return runtime
  const safeGet = (name: string): unknown => {
    try {
      return ctx.get?.(name)
    } catch {
      return undefined
    }
  }

  const sessions = safeGet('sessions')
  runtime.hasSessionService = sessions !== undefined && sessions !== null
  const sessionSnap = snapshotOf((sessions as { list?: unknown } | undefined)?.list)
  if (isRecord(sessionSnap)) {
    const ids = Array.isArray(sessionSnap.ids) ? sessionSnap.ids : []
    const byId = isRecord(sessionSnap.byId) ? sessionSnap.byId : {}
    const phase = text(sessionSnap.phase)
    const hasShape = Array.isArray(sessionSnap.ids) || isRecord(sessionSnap.byId)
    // phase 为 loading/idle 时快照可能还是占位空表，不能据此判「已删除」。
    runtime.sessionsReady = hasShape && phase !== 'loading' && phase !== 'idle'
    for (const id of ids) {
      if (typeof id === 'string' && id !== '') runtime.liveIds[id] = true
    }
    for (const [id, raw] of Object.entries(byId)) {
      if (id === '') continue
      if (Array.isArray(sessionSnap.ids) || isRecord(sessionSnap.byId)) runtime.liveIds[id] = true
      if (!isRecord(raw)) continue
      const title = firstText(raw.displayTitle, raw.title, pathBasename(text(raw.cwd)))
      if (title !== '') runtime.titles[id] = title
    }
  }

  const workspaces = safeGet('workspaces')
  runtime.hasWorkspaceService = workspaces !== undefined && workspaces !== null
  const workspaceSnap = snapshotOf((workspaces as { list?: unknown } | undefined)?.list)
  if (isRecord(workspaceSnap)) {
    const rawItems = Array.isArray(workspaceSnap.items)
      ? workspaceSnap.items
      : isRecord(workspaceSnap.items)
        ? Object.values(workspaceSnap.items)
        : Array.isArray(workspaceSnap.workspaces)
          ? workspaceSnap.workspaces
          : []
    const archived = Array.isArray(workspaceSnap.archivedSessionIds)
      ? workspaceSnap.archivedSessionIds
      : []
    runtime.workspacesReady = true
    for (const id of archived) {
      if (typeof id === 'string' && id !== '') runtime.archivedIds[id] = true
    }
    for (const raw of rawItems) {
      if (!isRecord(raw)) continue
      const name = firstText(raw.title, pathBasename(text(raw.path)))
      if (name === '') continue
      const sessionIds = Array.isArray(raw.sessionIds) ? raw.sessionIds : []
      for (const sid of sessionIds) {
        if (typeof sid === 'string' && sid !== '') runtime.workspaces[sid] = name
      }
    }
  }

  return runtime
}

/** 短会话标识（旧书签无快照且源会话被删时显示）：去掉 session- 前缀取前 8 位。 */
export function shortSessionId(sessionId: string): string {
  const raw = text(sessionId)
  if (raw === '') return '?'
  const core = raw.startsWith('session-') ? raw.slice('session-'.length) : raw
  return core.length > 8 ? `${core.slice(0, 8)}…` : core
}

/** 解析单条书签的来源标题、工作区与状态。 */
export function resolveBookmarkSource(
  bookmark: BookmarkSourceLike,
  runtime: BookmarkRuntimeSnapshot,
): ResolvedBookmarkSource {
  const sid = text(bookmark.sessionId)
  const state: ResolvedBookmarkSource['state'] = runtime.archivedIds[sid] === true
    ? 'archived'
    : runtime.sessionsReady && runtime.liveIds[sid] === true
      ? 'active'
      : runtime.sessionsReady
        ? 'missing'
        : 'unknown'
  const title = firstText(runtime.titles[sid], bookmark.sessionTitle)
  const workspace = firstText(runtime.workspaces[sid], bookmark.workspaceName)
  return { state, title, workspace, sessionId: sid }
}

/**
 * 新建书签时抓取的实时标题/工作区快照（仅存创建当时；运行时仍以官方实时值优先）。
 * 旧宿主没有 sessions/workspaces 服务时返回 null 字段，不报错。
 */
export function getBookmarkSourceSnapshot(
  ctx: ServiceReader | undefined,
  sessionId: string,
): BookmarkSourceSnapshot {
  const runtime = readBookmarkRuntime(ctx)
  const resolved = resolveBookmarkSource({ sessionId }, runtime)
  return {
    sessionTitle: resolved.title !== '' ? resolved.title : null,
    workspaceName: resolved.workspace !== '' ? resolved.workspace : null,
  }
}

/** 搜索文本：标签、摘要、实时/快照会话标题、工作区、原始会话 id。 */
export function bookmarkSearchText(bookmark: BookmarkSourceLike, runtime: BookmarkRuntimeSnapshot): string {
  const source = resolveBookmarkSource(bookmark, runtime)
  return [
    bookmark.label ?? '',
    bookmark.summary ?? '',
    source.title,
    source.workspace,
    bookmark.sessionTitle ?? '',
    bookmark.workspaceName ?? '',
    bookmark.sessionId ?? '',
  ].join('\n').toLowerCase()
}

/** 全局书签搜索：大小写不敏感；空关键词 = 全部。 */
export function bookmarkMatchesQuery(
  bookmark: BookmarkSourceLike,
  runtime: BookmarkRuntimeSnapshot,
  query: string,
): boolean {
  const q = query.trim().toLowerCase()
  if (q === '') return true
  return bookmarkSearchText(bookmark, runtime).includes(q)
}
