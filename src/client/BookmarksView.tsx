/**
 * 全局会话书签列表 Tab（conversation.view entry，issue #16）。
 *
 * 一个「书签」Tab 同时就是全部会话、全部工作区的全局收藏：
 *   - 列表来自 GET /memory-evolve/api/bookmarks（不带 sessionId = 全部）；
 *   - 来源标题/工作区/归档状态由 DSH 官方 sessions / workspaces 只读快照实时解析
 *     （见 bookmark-sources.ts）；重命名会话/工作区后自动跟着变；
 *   - 来源会话被删除：书签保留、标「源会话不可用」，仍可改名/删除；
 *   - 已存档：不静默取消归档；点击时先确认，确认后调官方 unarchiveSession
 *     再切到该会话；取消则什么都不做；
 *   - 跨会话跳转：先 openSessionCompat 切到来源会话，再切对话 Tab 并定位锚点。
 *
 * 点击书签 → 必要时切到来源会话 → 切回「对话」Tab → 按 data-chat-anchor-key
 * 原文定位；旧记录（无 anchorKey）回退 node:{seq}。若目标在未加载的历史窗口，
 * 循环点「加载更早」按钮再定位。
 *
 * 数据仍是 v1 sidecar、按会话存储；旧接口 `?sessionId=` 保留给轮尾星标与旧客户端。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConvViewProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'
import { TabGuideView, type GuideSection } from './TabGuideView.tsx'
import { alertDialog, confirmDialog, promptDialog } from './dialog'
import { openSessionCompat } from './client-compat.ts'
import {
  bookmarkMatchesQuery,
  readBookmarkRuntime,
  resolveBookmarkSource,
  shortSessionId,
  type BookmarkRuntimeSnapshot,
  type ResolvedBookmarkSource,
  type ServiceReader,
} from './bookmark-sources.ts'

/** 宿主返回的书签形状（来源标题/工作区为可选追加快照，旧记录可能没有）。 */
interface Bookmark {
  id: string
  sessionId: string
  seq: number
  /** 新式 DOM 锚点原文（0.1.1-rc.2+；旧记录为 null，跳转回退 node:{seq}）。 */
  anchorKey: string | null
  label: string
  summary: string
  turn: number | null
  /** 创建书签时顺手保存的来源会话标题快照（可选；旧书签 undefined）。 */
  sessionTitle?: string | null
  /** 创建书签时顺手保存的来源工作区名称快照（可选；旧书签 undefined）。 */
  workspaceName?: string | null
  createdAt: string
  updatedAt: string
}

/** Locale-bound props。 */
export interface BookmarksViewProps {
  t: Translate
  /** 客户端 cordis 上下文（只读查询 sessions/workspaces/uiWorkspace；旧宿主可缺）。 */
  ctx?: ServiceReader
}

/** 子功能：列表 / 指南。 */
type Feature = 'list' | 'guide'

/** 跨重挂持久化子 tab（badge 刷新导致组件重挂后恢复）。 */
let persistedFeature: Feature | null = null

/** 跨会话跳转结果。 */
type JumpResult = 'ok' | 'not-found' | 'no-chat' | 'open-failed'

/** 调宿主书签 API。 */
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/memory-evolve/api/bookmarks${path}`, {
    headers: { 'content-type': 'application/json' },
    ...init,
  })
  const body = await res.json().catch(() => ({})) as { error?: string } & T
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
  return body
}

/** 显示侧时间格式化。 */
function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

/**
 * 切到「对话」Tab（id=chat，conversation.view 环的第一个官方 entry）。
 * 官方 Tab 按钮没有 data-view-id，靠 label 文本宽松匹配 + 位置兜底。
 * @returns 是否成功点到了某个 tab。
 */
function switchToChatTab(): boolean {
  const tabs = document.querySelectorAll<HTMLElement>('[role="tab"]')
  // 1) 文案匹配：中文「对话」/ 英文 "Chat"（官方 locale）。
  for (const tab of tabs) {
    const text = (tab.textContent ?? '').trim()
    if (text === '对话' || text === 'Chat' || text.startsWith('对话') || text.startsWith('Chat')) {
      tab.click()
      return true
    }
  }
  // 2) 兜底：第一个 role=tab 通常是 chat（order: 0）。
  const first = tabs[0]
  if (first !== undefined) {
    first.click()
    return true
  }
  return false
}

/**
 * 点击「加载更早」按钮（ChatView 顶部 hasMore 按钮）。
 * 文案来自官方 locale：中文「加载更早的消息」等，宽松匹配。
 * @returns 是否找到并点击了可点按钮。
 */
function clickLoadOlder(): boolean {
  // ChatView 的 loadOlder 按钮在 [data-chat-flow] 上方 .older 区域。
  const flow = document.querySelector('[data-chat-flow]')
  const root = flow?.parentElement ?? document
  const buttons = root.querySelectorAll<HTMLButtonElement>('button')
  for (const btn of buttons) {
    if (btn.disabled) continue
    const text = (btn.textContent ?? '').trim()
    // 官方 key chat.loadOlder / loading —— 中英文常见文案。
    if (
      text.includes('更早')
      || text.includes('older')
      || text.includes('Older')
      || text.includes('Load earlier')
      || text.includes('加载历史')
    ) {
      btn.click()
      return true
    }
  }
  return false
}

/**
 * 按锚点 key 找 DOM 节点。
 *
 * 不能把 key 插值进属性选择器：key 是宿主给的消息锚点原文，可能含
 * 引号、方括号等 CSS 元字符，拼进选择器会抛 SyntaxError（整页书签跳转全废）。
 * 这里改成「取全部候选再比 dataset 字符串」，与 key 内容无关。
 * @param key - 锚点原文。
 * @returns 命中的元素或 null。
 */
function findAnchorNode(key: string): HTMLElement | null {
  const nodes = document.querySelectorAll<HTMLElement>('[data-chat-anchor-key]')
  for (const node of nodes) {
    if (node.dataset.chatAnchorKey === key) return node
  }
  return null
}

/**
 * 等待 DOM 中出现锚点，或超时。
 * @param key - data-chat-anchor-key 原文（新式）或 `node:{seq}`（旧式回退）。
 * @param timeoutMs - 最长等待。
 * @returns 找到的元素或 null。
 */
function waitForAnchor(key: string, timeoutMs = 2500): Promise<HTMLElement | null> {
  const existing = findAnchorNode(key)
  if (existing !== null) return Promise.resolve(existing)

  return new Promise((resolve) => {
    const started = Date.now()
    const timer = window.setInterval(() => {
      const el = findAnchorNode(key)
      if (el !== null) {
        window.clearInterval(timer)
        resolve(el)
        return
      }
      if (Date.now() - started >= timeoutMs) {
        window.clearInterval(timer)
        resolve(null)
      }
    }, 80)
  })
}

/** 书签 → 可定位锚点 key：新记录用 anchorKey 原文，旧记录回退 node:{seq}。 */
function anchorKeyFor(bm: Bookmark): string {
  return bm.anchorKey !== null && bm.anchorKey !== '' ? bm.anchorKey : `node:${bm.seq}`
}

/** 滚动到锚点并短暂高亮。 */
function revealAnchor(el: HTMLElement): void {
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  flashAnchor(el)
}

/**
 * 跳转到指定书签。
 *
 * 同会话：沿用原来的「切对话 Tab → 必要时 loadOlder → scrollIntoView」。
 * 跨会话：openSessionCompat 切到来源会话后，给新会话加载留时间；期间可多次
 * 补点对话 Tab（新会话默认可能还在别的 Tab / 尚在加载），直到锚点出现或超时。
 * 最多 12 页历史，防止死循环；跨会话总等待上限 15 秒。
 */
async function jumpToAnchor(
  bm: Bookmark,
  opts: { ctx?: ServiceReader; crossSession?: boolean } = {},
): Promise<JumpResult> {
  const key = anchorKeyFor(bm)
  if (opts.crossSession === true) {
    if (!openSessionCompat(opts.ctx, bm.sessionId)) return 'open-failed'
    // 等路由/新会话视图挂载；旧会话的书签页会随切换卸载。
    await sleep(450)
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      switchToChatTab()
      await sleep(80)
      let el = await waitForAnchor(key, 800)
      if (el !== null) {
        revealAnchor(el)
        return 'ok'
      }
      for (let page = 0; page < 12 && Date.now() < deadline; page += 1) {
        if (!clickLoadOlder()) break
        el = await waitForAnchor(key, 2500)
        if (el !== null) {
          revealAnchor(el)
          return 'ok'
        }
      }
      if (Date.now() < deadline) await sleep(250)
    }
    return 'not-found'
  }

  // 1. 切回对话 Tab（ChatView 卸载时锚点不在 DOM 里）。
  const switched = switchToChatTab()
  if (!switched) return 'no-chat'
  // 给 React 一帧挂载 ChatView。
  await new Promise((r) => window.setTimeout(r, 120))

  // 2. 已在窗口内 → 直接滚。
  let el = await waitForAnchor(key, 800)
  if (el !== null) {
    revealAnchor(el)
    return 'ok'
  }

  // 3. 未加载：循环 loadOlder（最多 12 页，防死循环）。
  for (let page = 0; page < 12; page += 1) {
    const clicked = clickLoadOlder()
    if (!clicked) break
    // 等一页历史拉完（ChatView loadingOlder 结束会渲染新锚点）。
    el = await waitForAnchor(key, 3000)
    if (el !== null) {
      revealAnchor(el)
      return 'ok'
    }
  }
  return 'not-found'
}

/** 锚点短暂高亮（outline 闪一下，不改布局）。 */
function flashAnchor(el: HTMLElement): void {
  const prev = el.style.outline
  el.style.outline = '2px solid var(--dsw-alias-state-warn-primary, #f5a623)'
  el.style.outlineOffset = '4px'
  window.setTimeout(() => {
    el.style.outline = prev
    el.style.outlineOffset = ''
  }, 1600)
}

/** 读客户端服务（旧宿主缺服务/抛错一律返回 undefined）。 */
function readClientService(ctx: ServiceReader | undefined, name: string): unknown {
  try {
    return ctx?.get?.(name)
  } catch {
    return undefined
  }
}

/**
 * 订阅 / 轮询官方 sessions、workspaces 快照。
 * 0.3.0-rc.5 的 list 是快照存储（可能有 subscribe）；无论订阅是否可用，
 * 1.2s 轮询都会继续兜底，所以改名/归档/删除最多 1 个轮询周期就反映到列表。
 * 旧宿主没有这两个服务时返回 unknown 运行时，不影响列表显示。
 */
function useBookmarkRuntime(ctx?: ServiceReader): BookmarkRuntimeSnapshot {
  const [runtime, setRuntime] = useState<BookmarkRuntimeSnapshot>(() => readBookmarkRuntime(ctx))
  useEffect(() => {
    let cancelled = false
    const refresh = (): void => {
      if (!cancelled) setRuntime(readBookmarkRuntime(ctx))
    }
    refresh()
    const timer = window.setInterval(refresh, 1200)
    const stops: Array<() => void> = []
    try {
      for (const name of ['sessions', 'workspaces']) {
        const list = (readClientService(ctx, name) as { list?: unknown } | undefined)?.list as
          | { subscribe?: (listener: () => void) => unknown }
          | undefined
        if (list && typeof list.subscribe === 'function') {
          const off = list.subscribe(refresh)
          if (typeof off === 'function') {
            stops.push(off as () => void)
          } else if (off && typeof (off as { dispose?: unknown }).dispose === 'function') {
            const disposable = off as { dispose: () => void }
            stops.push(() => disposable.dispose())
          }
        }
      }
    } catch { /* 订阅只是提速；失败时轮询仍然有效 */ }
    return () => {
      cancelled = true
      window.clearInterval(timer)
      for (const stop of stops) {
        try {
          stop()
        } catch { /* 忽略清理异常 */ }
      }
    }
  }, [ctx])
  return runtime
}

/**
 * 书签列表 Tab 组件（全局视图）。
 */
export function BookmarksView(props: ConvViewProps & BookmarksViewProps): JSX.Element {
  const { t, sessionId, ctx } = props
  const [feature, setFeature] = useState<Feature>(persistedFeature ?? 'list')
  const [bookmarks, setBookmarks] = useState<Bookmark[] | null>(null)
  const [query, setQuery] = useState('') // 搜索关键词（标签/摘要/标题/工作区…）
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const currentSessionRef = useRef(sessionId)
  currentSessionRef.current = sessionId
  const runtime = useBookmarkRuntime(ctx)

  useEffect(() => { persistedFeature = feature }, [feature])

  const load = useCallback((): void => {
    // 不带 sessionId = 读取全部会话/工作区的书签（全局视图）。
    void api<{ bookmarks: Bookmark[] }>('')
      .then((data) => setBookmarks(data.bookmarks ?? []))
      .catch((error: Error) => {
        setNotice({ kind: 'error', text: t('bookmark.error', { message: error.message }) })
        setBookmarks([])
      })
  }, [t])

  useEffect(() => { load() }, [load])

  // 星标创建/删除后即时刷新列表。
  useEffect(() => {
    const onChange = (): void => load()
    window.addEventListener('dsh-memory-evolve:bookmarks-change', onChange)
    return () => window.removeEventListener('dsh-memory-evolve:bookmarks-change', onChange)
  }, [load])

  const sourceById = useMemo(() => {
    const map = new Map<string, ResolvedBookmarkSource>()
    for (const bm of bookmarks ?? []) map.set(bm.id, resolveBookmarkSource(bm, runtime))
    return map
  }, [bookmarks, runtime])

  const onJump = async (bm: Bookmark): Promise<void> => {
    if (busy) return
    const source = sourceById.get(bm.id) ?? resolveBookmarkSource(bm, runtime)
    if (source.state === 'missing') {
      setNotice({ kind: 'error', text: t('bookmark.jump.missing') })
      return
    }
    if (source.state === 'archived') {
      const ok = await confirmDialog(t('bookmark.jump.archived.confirm', { label: bm.label }))
      if (!ok) return
    }
    setBusy(true)
    try {
      if (source.state === 'archived') {
        const uiWorkspace = readClientService(ctx, 'uiWorkspace') as
          | { unarchiveSession?: (id: string) => unknown }
          | undefined
        if (typeof uiWorkspace?.unarchiveSession !== 'function') {
          setNotice({ kind: 'error', text: t('bookmark.jump.unarchiveUnavailable') })
          return
        }
        setNotice({ kind: 'info', text: t('bookmark.jump.unarchiving') })
        try {
          await Promise.resolve(uiWorkspace.unarchiveSession(bm.sessionId))
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          setNotice({ kind: 'error', text: t('bookmark.jump.unarchiveFailed', { message }) })
          return
        }
        // 给归档名单/列表更新一点时间，再切换会话。
        await sleep(250)
      }
      const crossSession = bm.sessionId !== currentSessionRef.current
      setNotice({
        kind: 'info',
        text: t(crossSession ? 'bookmark.jump.switching' : 'bookmark.jumping'),
      })
      const result = await jumpToAnchor(bm, { ctx, crossSession })
      if (result === 'ok') {
        setNotice({ kind: 'ok', text: t('bookmark.jump.ok', { label: bm.label }) })
      } else if (result === 'no-chat') {
        setNotice({ kind: 'error', text: t('bookmark.jump.noChat') })
      } else if (result === 'open-failed') {
        setNotice({ kind: 'error', text: t('bookmark.jump.openFailed') })
      } else {
        setNotice({ kind: 'error', text: t('bookmark.jump.notFound', { label: bm.label }) })
      }
    } finally {
      setBusy(false)
    }
  }

  const onRename = async (bm: Bookmark): Promise<void> => {
    // 页面内输入框（issue #2）：Electron 里 window.prompt 直接抛错。
    const input = await promptDialog(t('bookmark.prompt.rename'), { defaultValue: bm.label })
    if (input === null) return
    const label = input.trim()
    if (label === '') return
    setBusy(true)
    void api<{ bookmark: Bookmark }>('', {
      method: 'PATCH',
      // 全局视图里书签可能属于别的会话：必须用书签自己的来源 sessionId。
      body: JSON.stringify({ sessionId: bm.sessionId, id: bm.id, label }),
    })
      .then(() => {
        load()
        setNotice({ kind: 'ok', text: t('bookmark.renamed') })
      })
      .catch((error: Error) => {
        setNotice({ kind: 'error', text: t('bookmark.error', { message: error.message }) })
      })
      .finally(() => setBusy(false))
  }

  const onDelete = async (bm: Bookmark): Promise<void> => {
    if (!(await confirmDialog(t('bookmark.confirm.delete', { label: bm.label })))) return
    setBusy(true)
    void api<{ ok: boolean }>('', {
      method: 'DELETE',
      // 同上：按书签自己的来源会话删，而不是当前所在会话。
      body: JSON.stringify({ sessionId: bm.sessionId, id: bm.id }),
    })
      .then(() => {
        load()
        setNotice({ kind: 'ok', text: t('bookmark.deleted') })
      })
      .catch((error: Error) => {
        setNotice({ kind: 'error', text: t('bookmark.error', { message: error.message }) })
      })
      .finally(() => setBusy(false))
  }

  /** 从此书签的轮次创建官方分支会话（用户拍板本期实现）。 */
  const onFork = async (bm: Bookmark): Promise<void> => {
    if (!(await confirmDialog(t('bookmark.fork.confirm', { n: String(bm.turn ?? bm.seq) })))) return
    setBusy(true)
    setNotice({ kind: 'info', text: t('bookmark.fork.working') })
    void fetch('/memory-evolve/api/bookmarks/fork', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // anchorKey 优先（新式）；旧记录回退 seq（宿主端仍按 seq 分支）。
      body: JSON.stringify({ sessionId: bm.sessionId, seq: bm.seq, anchorKey: bm.anchorKey ?? undefined }),
    })
      .then((res) => res.json().catch(() => ({})) as Promise<{ sessionId?: string; error?: string }>)
      .then((data) => {
        if (typeof data.sessionId === 'string') {
          setNotice({ kind: 'ok', text: t('bookmark.fork.ok', { id: data.sessionId }) })
        } else {
          setNotice({ kind: 'error', text: t('bookmark.error', { message: data.error ?? 'HTTP error' }) })
        }
      })
      .catch((error: Error) => {
        setNotice({ kind: 'error', text: t('bookmark.error', { message: error.message }) })
      })
      .finally(() => setBusy(false))
  }

  // 全局搜索：标签、摘要、实时/快照会话标题、工作区、原始 sessionId。
  const q = query.trim()
  const filtered = bookmarks === null
    ? null
    : bookmarks.filter((bm) => bookmarkMatchesQuery(bm, runtime, q))

  const guideSections: GuideSection[] = [
    {
      icon: '⭐',
      title: t('bookmark.guide.what.title'),
      body: t('bookmark.guide.what.body'),
    },
    {
      icon: '📍',
      title: t('bookmark.guide.star.title'),
      body: t('bookmark.guide.star.body'),
    },
    {
      icon: '📜',
      title: t('bookmark.guide.list.title'),
      body: t('bookmark.guide.list.body'),
    },
    {
      icon: '🗂️',
      title: t('bookmark.guide.cross.title'),
      body: t('bookmark.guide.cross.body'),
    },
    {
      icon: '⚙️',
      title: t('bookmark.guide.switch.title'),
      body: t('bookmark.guide.switch.body'),
    },
  ]

  return (
    <div className="bm-panel">
      {/* 子 tab：列表 / 指南 */}
      <div className="mt-file-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={feature === 'list'}
          className={feature === 'list' ? 'mt-file-tab mt-file-tab-active' : 'mt-file-tab'}
          onClick={() => setFeature('list')}
        >
          {t('bookmark.tab.list')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={feature === 'guide'}
          className={feature === 'guide' ? 'mt-file-tab mt-file-tab-active' : 'mt-file-tab'}
          onClick={() => setFeature('guide')}
        >
          {t('bookmark.tab.guide')}
        </button>
      </div>

      {feature === 'guide' && (
        <TabGuideView sections={guideSections} />
      )}

      {feature === 'list' && (
        <>
          <div className="bm-toolbar">
            <h3>{t('bookmark.list.title')}</h3>
            <button
              type="button"
              className="bm-toolbar-btn"
              disabled={busy}
              onClick={() => load()}
            >
              {t('bookmark.refresh')}
            </button>
          </div>
          <p className="bm-help">{t('bookmark.list.help')}</p>
          {/* 全局搜索：标签/摘要/会话标题/工作区子串过滤 */}
          <input
            type="search"
            className="bm-search"
            placeholder={t('bookmark.search.placeholder')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={t('bookmark.search.placeholder')}
          />
          {notice !== null && (
            <div className={`bm-notice bm-notice-${notice.kind}`}>{notice.text}</div>
          )}
          <div className="bm-list">
            {filtered === null && (
              <div className="bm-empty">{t('bookmark.loading')}</div>
            )}
            {filtered !== null && filtered.length === 0 && (
              <div className="bm-empty">
                {q === '' ? t('bookmark.empty') : t('bookmark.search.empty')}
              </div>
            )}
            {filtered !== null && filtered.map((bm) => {
              const source = sourceById.get(bm.id) ?? resolveBookmarkSource(bm, runtime)
              const missing = source.state === 'missing'
              const archived = source.state === 'archived'
              const titleText = source.title !== ''
                ? source.title
                : t('bookmark.source.unknownSession', { id: shortSessionId(bm.sessionId) })
              const workspaceText = source.workspace !== ''
                ? source.workspace
                : t('bookmark.source.unknownWorkspace')
              const stateKey = source.state === 'active'
                ? 'bookmark.status.active'
                : archived
                  ? 'bookmark.status.archived'
                  : missing
                    ? 'bookmark.status.missing'
                    : null
              return (
                <div
                  key={bm.id}
                  className={`bm-item${missing ? ' bm-item-missing' : ''}${archived ? ' bm-item-archived' : ''}`}
                  role="article"
                  onClick={() => { if (!busy) void onJump(bm) }}
                  onKeyDown={(event) => {
                    if (!busy && (event.key === 'Enter' || event.key === ' ')) {
                      event.preventDefault()
                      void onJump(bm)
                    }
                  }}
                  tabIndex={0}
                  title={t('bookmark.jump.hint')}
                >
                  <div className="bm-item-head">
                    <span className="bm-item-label">★ {bm.label}</span>
                    <span className="bm-item-meta">
                      {bm.turn !== null ? t('bookmark.turn', { n: String(bm.turn) }) : `seq ${bm.seq}`}
                      {' · '}
                      {formatTime(bm.createdAt)}
                    </span>
                  </div>
                  {/* 来源会话 + 所属工作区 + 实时状态（官方快照解析，删除/归档后仍可读） */}
                  <div className="bm-item-source">
                    <span className="bm-item-source-title" title={source.title || bm.sessionId}>{titleText}</span>
                    <span className="bm-item-source-workspace" title={source.workspace || workspaceText}>{workspaceText}</span>
                    {stateKey !== null && (
                      <span className="bm-source-state" data-state={source.state}>{t(stateKey)}</span>
                    )}
                  </div>
                  {bm.summary !== '' && (
                    <div className="bm-item-summary">{bm.summary}</div>
                  )}
                  {/* 操作钮：stopPropagation 避免冒泡成二次跳转 */}
                  <div
                    className="bm-item-actions"
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    <button
                      type="button"
                      disabled={busy || missing}
                      onClick={() => void onJump(bm)}
                      title={archived ? t('bookmark.jump.archived.hint') : undefined}
                    >
                      {t('bookmark.action.jump')}
                    </button>
                    {/* 分支：从此轮创建官方分支会话（Memory Evolve 增强） */}
                    <button type="button" disabled={busy || missing || archived} onClick={() => void onFork(bm)}>
                      {t('bookmark.action.fork')}
                    </button>
                    <button type="button" disabled={busy} onClick={() => void onRename(bm)}>
                      {t('bookmark.action.rename')}
                    </button>
                    <button type="button" className="bm-danger" disabled={busy} onClick={() => void onDelete(bm)}>
                      {t('bookmark.action.delete')}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
