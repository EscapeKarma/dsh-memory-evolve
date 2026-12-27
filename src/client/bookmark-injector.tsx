/**
 * dsh-memory-evolve — 会话书签：轮尾星标按钮的 **DOM 注入器**（B 方案，用户拍板）。
 *
 * ## 为什么不用 turnTail 槽
 * `conversation.chat.turnTail` 是 chain 槽（first-wins，一次只能活一个 entry），
 * 官方 ui-deliverables 的 produced-files 行（每轮"生成的文件"）也注册在它上面。
 * 插件若占槽（priority=-5 + select 始终匹配）会把官方行挤掉。用户拍板改
 * **DOM 注入**：用 MutationObserver 把星标按钮"贴"到轮尾操作区旁边，官方
 * produced-files 行保留，两者共存（代价：非官方机制，React 重渲染后需保活
 * 重注入——本项目 session-filter 筛选条同款已验证稳定）。
 *
 * ## 轮尾定位（DSH 源码验证过的事实）
 * - 每条**已完成的 assistant 消息**的操作区都有 Branch 按钮（官方
 *   MessageIconActions）：文案 zh「在新对话中分支」/ en "Branch into a new
 *   conversation"（locale key `message.branch`）；**中间轮**的按钮带
 *   `aria-disabled="true"`（branchUnavailable），**轮尾**为 null/false
 *   （apps/web/tests/message-actions.e2e.ts 断言 ['true', null]）。
 * - 消息节点 DOM：`data-chat-anchor-key`（ChatView 渲染 routedNode.key）。
 *   ⚠️ DSH 0.1.1-rc.2 起官方重构 key 格式：`node:{seq}` → `${kind.length}:${kind}${id}`
 *   （如 `14:assistant-step1:1` / `13:input-message<uuid>`，见官方
 *   `conversationContextKey`）——**key 里不再携带 seq**。因此本模块不再从
 *   DOM 解析 seq：打星/跳转/分支统一以 **anchorKey 原文**为主锚点，seq 由
 *   宿主端按会话事件日志反查（lib/bookmarks.js resolveAnchorKey，issue #39）。
 *   老格式（node:{seq}）仍兼容（legacySeq 还原 seq 走旧路径）。
 * - ⚠️ DSH 0.2.x（issue #86）起，操作区（含 Branch 按钮）**搬出了消息节点**，
 *   改由 `TurnTailNodeView` 渲染成独立的 `<div data-turn-tail="<turn>"
 *   data-actions-reveal=…>`，里面的按钮来自 `conversation.chat.assistant-actions`
 *   槽。于是「按钮在轮尾节点里、锚点（anchorKey）在消息节点上」，注入器必须
 *   按 `data-turn-tail` 的轮次号找到该轮最后一条 `assistant-step` 节点作为锚点。
 *   旧结构（操作区仍在消息节点内）继续兼容，两条路径共用同一套注入逻辑。
 * - user 消息没有 Branch 按钮 → 天然排除；中间轮的按钮带
 *   `aria-disabled="true"`，只接管、不打星（与官方只渲染轮尾的语义一致）。
 *
 * 因此：**节点内有 Branch 按钮 && 按钮 aria-disabled !== 'true' = 轮尾**。
 * 中间轮不打星（与官方 turnTail 只渲染轮尾的语义一致）。
 */
import { createRoot, type Root } from 'react-dom/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'
import { TurnBookmarkButton } from './TurnBookmarkButton.tsx'
import { alertDialog, confirmDialog } from './dialog'
import type { BookmarkSourceSnapshot } from './bookmark-sources.ts'

/** 注入的星标宿主容器 data 标记（保活重扫时跳过已注入的）。 */
const HOST_ATTR = 'data-bm-star-host'

/** Branch 按钮接管标记（幂等；React 重渲染重建按钮后标记丢失，observer 重扫会重新接管）。 */
const FORK_MARK = 'data-bm-fork-enabled'

/** Branch 按钮的匹配文案（zh/en 官方 locale；title/aria-label 均可能带）。 */
const BRANCH_PATTERNS = ['在新对话中分支', 'Branch into a new conversation']

/** 摘要预览最大字符数（与宿主 BOOKMARK_SUMMARY_MAX 对齐）。 */
const SUMMARY_MAX = 200

/** 注入器句柄。 */
export interface BookmarkInjector {
  dispose: () => void
}

/**
 * 解析后的消息锚点信息。
 * - `rawKey`：DOM 上的 data-chat-anchor-key 原文（新式打星/跳转/分支的主锚点）；
 * - `kind/id`：官方新格式 `${kind.length}:${kind}${id}` 切分结果；
 * - `legacySeq`：老格式 `node:{seq}`（DSH <= 0.1.1-rc.1）还原出的 seq，新格式为 null。
 */
interface ParsedAnchor {
  kind: string
  id: string
  legacySeq: number | null
  rawKey: string
}

/**
 * 从元素属性解析消息锚点（data-chat-anchor-key）。
 *
 * DSH 0.1.1-rc.2 起官方重构：`node:{seq}` → `${kind.length}:${kind}${id}`
 * （如 `14:assistant-step1:1`，id 段为 `turn:step`；`13:input-message<uuid>`，
 * id 段为消息 id）。按 `${len}:` 前缀**通用切分**，不硬编码 kind 名；老格式
 * 兼容（legacySeq 还原 seq），保证旧 DSH 宿主功能不回归（issue #39）。
 * @param el - 消息节点元素。
 * @returns 解析结果；失败返回 null（跳过该节点）。
 */
function parseAnchorKey(el: HTMLElement): ParsedAnchor | null {
  const key = el.getAttribute('data-chat-anchor-key') ?? ''
  // 老格式（DSH <= 0.1.1-rc.1）：node:{seq}
  const legacy = /^node:(\d+)$/.exec(key)
  if (legacy !== null) {
    const seq = Number(legacy[1])
    return Number.isInteger(seq) && seq >= 1
      ? { kind: 'node', id: legacy[1], legacySeq: seq, rawKey: key }
      : null
  }
  // 新格式：{kind.length}:{kind}{id}
  const m = /^(\d+):/.exec(key)
  if (m === null) return null
  const len = Number(m[1])
  if (!Number.isInteger(len) || len <= 0) return null
  const kind = key.slice(m[0].length, m[0].length + len)
  if (kind.length !== len) return null // 长度印证：前缀数字必须等于 kind 字符数
  return { kind, id: key.slice(m[0].length + len), legacySeq: null, rawKey: key }
}

/**
 * 从 assistant-step 锚点 id（`turn:step`）提取轮次号；非该格式返回 null。
 * @param id - parseAnchorKey 得到的 id 段。
 */
function turnFromAnchorId(id: string): number | null {
  const turn = Number(id.split(':')[0])
  return Number.isInteger(turn) && turn >= 1 ? turn : null
}

/**
 * 判断元素是否是 Branch 按钮（官方消息操作区的分支入口）。
 * 用 title/aria-label 宽松子串匹配（zh/en），避免依赖 hash 化的 CSS class。
 * @param btn - 候选按钮元素。
 */
function isBranchButton(btn: Element): boolean {
  const title = (btn.getAttribute('title') ?? '') + ' ' + (btn.getAttribute('aria-label') ?? '')
  if (title === ' ') return false
  return BRANCH_PATTERNS.some((p) => title.includes(p))
}

/** 截断文本到摘要上限（去空白压缩）。 */
function clip(text: string): string {
  const joined = text.replace(/\s+/g, ' ').trim()
  if (joined.length <= SUMMARY_MAX) return joined
  return `${joined.slice(0, SUMMARY_MAX - 1)}…`
}

/**
 * 提取该轮的用户消息预览：从消息节点往前找最近的 **用户消息节点**，取文本截断。
 * 0.1.1-rc.2+ 锚点带 kind（`input-message` = 用户消息，`assistant-step` = 助手
 * 消息），按 kind 精确判断——不再用「无 Branch 按钮 = user」的猜测（新版
 * tool-result 等独立节点同样没有 Branch 按钮，会误判）。老格式（`node:`）
 * 无 kind 信息，回退原「无 Branch 按钮 = user」规则。
 * 找不到返回 ''（宿主 upsert 兼容空摘要）。
 * @param node - 轮尾 assistant 消息节点。
 * @param root - 注入器扫描根（限定查找范围）。
 */
function extractSummary(node: HTMLElement, root: HTMLElement): string {
  // 收集 root 下按 DOM 顺序排列的消息节点（0.1.1-rc.2+ 所有 surface 节点都有锚点）。
  const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-chat-anchor-key]'))
  const index = nodes.indexOf(node)
  if (index < 0) return ''
  // 往前找：最后一条 input-message（新版按 kind）；老格式按「无 Branch 按钮」。
  for (let i = index - 1; i >= 0; i -= 1) {
    const prev = nodes[i]
    if (prev === undefined) continue
    const parsed = parseAnchorKey(prev)
    if (parsed !== null && parsed.legacySeq === null) {
      // 新版：kind 明确 → input-message 即用户消息；其余（assistant-step/
      // tool-result 等）继续往前跨轮。
      if (parsed.kind === 'input-message') return clip(prev.textContent ?? '')
      continue
    }
    // 老格式（node:）：无 kind → 按「没有 Branch 按钮的节点 = user 消息」判断。
    const hasBranch = prev.querySelector('button') !== null
      && Array.from(prev.querySelectorAll('button')).some(isBranchButton)
    if (!hasBranch) return clip(prev.textContent ?? '')
  }
  return ''
}

/**
 * 创建书签星标注入器（模块启用时调用一次；dispose 卸载全部注入）。
 *
 * @param getSessionId - 当前会话 id 提供者（由 header.actions 捕获器写入；
 *   点击星标时才读取，避免注入器依赖 Tab 挂载时序）。
 * @param deps - 依赖：翻译函数。
 * @returns 注入器句柄（dispose）。
 */
export function createBookmarkInjector(
  getSessionId: () => string,
  deps: {
    t: Translate
    /** 可选：按会话取创建时的来源标题/工作区快照。 */
    getSourceMeta?: (sessionId: string) => BookmarkSourceSnapshot
  },
): BookmarkInjector {
  let disposed = false
  let observer: MutationObserver | null = null
  // 已挂载的 React 根：anchorKey（锚点原文）→ { root, host }（dispose 时逐个卸载）。
  const mounted = new Map<string, { root: Root; host: HTMLElement }>()
  let scanRaf = 0 // rAF 节流句柄（高频 mutation 合并到下一帧）

  /** 查找消息节点内的轮尾 Branch 按钮（未禁用）。 */
  function findTailBranch(node: HTMLElement): HTMLButtonElement | null {
    const buttons = Array.from(node.querySelectorAll<HTMLButtonElement>('button'))
    const branch = buttons.find(isBranchButton)
    if (branch === undefined) return null
    // 中间轮：aria-disabled="true"（branchUnavailable）→ 跳过，只给轮尾打星。
    if (branch.getAttribute('aria-disabled') === 'true') return null
    return branch
  }

  /** 查找节点内任意 Branch 按钮（含禁用的中间轮）。 */
  function findBranchButton(node: HTMLElement): HTMLButtonElement | null {
    const buttons = Array.from(node.querySelectorAll<HTMLButtonElement>('button'))
    return buttons.find(isBranchButton) ?? null
  }

  /**
   * 接管中间轮的官方 Branch 按钮（用户拍板方案：**复用官方按钮**）：
   * - 最后一轮（按钮可用）= 官方本就支持 fork → **不干预**；
   * - 中间轮（官方 aria-disabled="true" + 禁用提示）= 启用按钮 + 替换
   *   title + 点击弹确认 → 调本插件 /fork API 实现"任意轮分支"。
   * 浏览器对 disabled 按钮不派发 click，所以必须先移除禁用属性才能拦截。
   *
   * ⚠️ 官方 Tooltip 是 primitives 组件渲染的**独立 bubble**（role="tooltip"，
   * label 来自 React prop），按钮上的 title/aria-label 不影响它——所以
   * 悬浮标注靠两件事：①按钮原生 title（我们的文案，浏览器原生提示）；
   * ②scan() 里隐藏被接管按钮的官方 bubble（否则官方"仅可从…"提示还在）。
   */
  /**
   * 接管一个 Branch 按钮（issue #86 起操作区与消息节点分离，故按钮与「用来
   * 反查轮次/序号的锚点节点」分开传：按钮在 `[data-turn-tail]` 里，锚点节点
   * 是该轮最后一条 assistant-step）。
   *
   * @param branch - 官方 Branch 按钮。
   * @param node - 该轮最后一条 assistant 消息节点（解析 anchorKey 取轮次）。
   */
  function enableFork(branch: HTMLButtonElement, node: HTMLElement): void {
    // 最后一轮：官方支持，不接管。
    if (branch.getAttribute('aria-disabled') !== 'true') return
    if (branch.hasAttribute(FORK_MARK)) return // 已接管（幂等）
    branch.setAttribute(FORK_MARK, '')
    branch.removeAttribute('aria-disabled')
    branch.removeAttribute('disabled')
    // data-unavailable 是官方禁用态样式选择器（按钮呈灰色），一并移除。
    branch.removeAttribute('data-unavailable')
    // 官方禁用提示替换为 Memory Evolve 增强说明（原生 title 悬浮显示）。
    branch.title = deps.t('bookmark.fork.title')
    branch.setAttribute('aria-label', deps.t('bookmark.fork.title'))
    branch.addEventListener('click', async (event) => {
      event.preventDefault()
      event.stopPropagation()
      const parsed = parseAnchorKey(node)
      const sessionId = getSessionId()
      if (parsed === null || sessionId === '') {
        void alertDialog(deps.t('bookmark.error', { message: deps.t('bookmark.noSession') }))
        return
      }
      // 确认弹窗：官方不支持的行为，明确告知后再执行。
      // n 优先展示轮次（assistant-step 锚点 id 自带 turn:step），无则退回 seq。
      const seq = parsed.legacySeq
      const turn = parsed.kind === 'assistant-step' ? turnFromAnchorId(parsed.id) : null
      if (!(await confirmDialog(deps.t('bookmark.fork.confirm', { n: String(turn ?? seq ?? '?') })))) return
      void fetch('/memory-evolve/api/bookmarks/fork', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // 新格式传 anchorKey（宿主端按事件日志反查 seq）；老格式（node:）直传 seq。
        body: JSON.stringify({
          sessionId,
          seq: parsed.legacySeq ?? undefined,
          anchorKey: parsed.legacySeq === null ? parsed.rawKey : undefined,
        }),
      })
        .then((res) => res.json().catch(() => ({})) as Promise<{ sessionId?: string; error?: string }>)
        .then((data) => {
          if (typeof data.sessionId === 'string') {
            void alertDialog(deps.t('bookmark.fork.ok', { id: data.sessionId }))
          } else {
            void alertDialog(deps.t('bookmark.error', { message: data.error ?? 'HTTP error' }))
          }
        })
        .catch((error: Error) => {
          void alertDialog(deps.t('bookmark.error', { message: error.message }))
        })
    })
  }

  /**
   * 给某个轮尾锚点注入星标（幂等：已在页面上就跳过；宿主已被 React 重渲染
   * 摘掉则先卸载旧根再重注入）。issue #86 起操作区搬进了独立的
   * `[data-turn-tail]` 节点，所以星标挂在**那个节点里的 Branch 按钮**后面，
   * 而锚点仍取该轮最后一条 assistant-step（宿主按 anchorKey 反查 seq）。
   *
   * @param anchorNode - 该轮最后一条 assistant 消息节点（提供 anchorKey）。
   * @param branch - 该轮操作区里的 Branch 按钮（星标贴在它后面）。
   * @param root - 扫描根。
   */
  function injectStar(anchorNode: HTMLElement, branch: HTMLButtonElement, root: HTMLElement): void {
    const parsed = parseAnchorKey(anchorNode)
    if (parsed === null) return
    if (parsed.kind !== 'assistant-step' && parsed.legacySeq === null) return
    const existing = mounted.get(parsed.rawKey)
    if (existing !== undefined) {
      if (existing.host.isConnected) return // 已注入且仍在页面上
      // 宿主随节点重建被摘掉了：先卸载旧 React 根再重注入，避免泄漏。
      existing.root.unmount()
      existing.host.remove()
      mounted.delete(parsed.rawKey)
    }
    const summary = extractSummary(anchorNode, root)
    // 注入宿主容器 + React 根（星标按钮）。afterend：紧挨 Branch 按钮。
    const host = document.createElement('div')
    host.setAttribute(HOST_ATTR, '')
    host.dataset.bmAnchor = parsed.rawKey
    branch.insertAdjacentElement('afterend', host)
    const rootNode = createRoot(host)
    rootNode.render(
      <TurnBookmarkButton
        anchorKey={parsed.rawKey}
        seq={parsed.legacySeq}
        turn={parsed.kind === 'assistant-step' ? turnFromAnchorId(parsed.id) : null}
        summary={summary}
        sessionId={getSessionId}
        getSourceMeta={deps.getSourceMeta === undefined ? undefined : () => deps.getSourceMeta!(getSessionId())}
        t={deps.t}
      />,
    )
    mounted.set(parsed.rawKey, { root: rootNode, host })
  }

  /**
   * 从 `[data-turn-tail="<turn>"]` 里拿到轮次号（官方 TurnTailNodeView 的
   * `data-turn-tail` 属性值就是轮次）。缺属性/非数字返回 null。
   */
  function turnOfTail(tail: HTMLElement): number | null {
    const raw = tail.getAttribute('data-turn-tail')
    if (raw === null) return null
    const n = Number(raw)
    return Number.isInteger(n) && n >= 1 ? n : null
  }

  /**
   * 找到某一轮最后一条 assistant-step 锚点节点：0.2.x 起操作区与消息节点
   * 分离，星标注入需要「按钮在 turn-tail 节点里、锚点在消息节点上」两头拼。
   */
  function lastAssistantAnchor(nodes: HTMLElement[], turn: number): HTMLElement | null {
    let found: HTMLElement | null = null
    for (const node of nodes) {
      const parsed = parseAnchorKey(node)
      if (parsed === null || parsed.kind !== 'assistant-step') continue
      if (turnFromAnchorId(parsed.id) === turn) found = node
    }
    return found
  }

  /** 扫描一次：为所有未注入的轮尾消息贴星标。 */
  function scan(): void {
    if (disposed) return
    const root = document.querySelector<HTMLElement>('[data-chat-flow]')
    if (root === null) return // 对话区未挂载（可能在别的 Tab）
    // 清理官方 Tooltip bubble：被接管按钮（FORK_MARK）的兄弟
    // [role="tooltip"] 是 React 渲染的官方提示（"仅可从…"），悬浮时会
    // 误导用户以为仍不可用——隐藏它，让原生 title（我们的说明）生效。
    // bubble 是 Tooltip fragment 里按钮的下一个兄弟。
    const bubbles = root.querySelectorAll<HTMLElement>('[role="tooltip"]')
    for (const bubble of bubbles) {
      const prev = bubble.previousElementSibling
      if (prev instanceof HTMLButtonElement && prev.hasAttribute(FORK_MARK)) {
        bubble.style.display = 'none'
      }
    }
    // 淘汰已被 React 重渲染摘掉的注入宿主（否则 mounted 表只增不减，
    // 而且会因「已注入」跳过重注入，星标从此消失）。
    for (const [key, entry] of mounted) {
      if (entry.host.isConnected) continue
      entry.root.unmount()
      entry.host.remove()
      mounted.delete(key)
    }
    const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-chat-anchor-key]'))
    // ① 0.2.x 结构（issue #86）：消息操作区搬到独立的 `[data-turn-tail]`
    // 节点里，Branch 按钮不在消息节点内——按 data-turn-tail 的轮次号找到
    // 该轮最后一条 assistant-step 作为锚点，按钮与锚点分头取。
    for (const tail of root.querySelectorAll<HTMLElement>('[data-turn-tail]')) {
      const branch = findBranchButton(tail)
      if (branch === null) continue
      const turn = turnOfTail(tail)
      if (turn === null) continue
      const anchor = lastAssistantAnchor(nodes, turn)
      if (anchor === null) continue
      // 分支接管：中间轮（官方禁用）启用 + 换成我们的提示；最后一轮官方不动。
      enableFork(branch, anchor)
      if (branch.getAttribute('aria-disabled') === 'true') continue // 中间轮不打星
      injectStar(anchor, branch, root)
    }
    // ② 兼容旧结构（Branch 按钮仍在 assistant-step 节点内）：某些内嵌场景
    // 或旧版 DSH 里操作区没被搬走时，这条路径仍然有效。
    for (const node of nodes) {
      const parsed = parseAnchorKey(node)
      if (parsed === null) continue
      if (parsed.kind !== 'assistant-step' && parsed.legacySeq === null) continue
      const branch = findTailBranch(node)
      if (branch === null) continue // 非轮尾（user 消息 / 中间轮 / 未完成）
      injectStar(node, branch, root)
    }
  }

  /** 启动保活观察（body childList+subtree；rAF 节流合并高频变更）。 */
  observer = new MutationObserver(() => {
    if (disposed) return
    if (scanRaf !== 0) return
    scanRaf = requestAnimationFrame(() => {
      scanRaf = 0
      if (disposed) return
      scan()
    })
  })
  observer.observe(document.body, { childList: true, subtree: true })
  scan() // 初始注入

  return {
    dispose(): void {
      disposed = true
      if (scanRaf !== 0) {
        cancelAnimationFrame(scanRaf)
        scanRaf = 0
      }
      observer?.disconnect()
      observer = null
      // 卸载全部 React 根并移除宿主容器。
      for (const { root: r, host } of mounted.values()) {
        r.unmount()
        host.remove()
      }
      mounted.clear()
    },
  }
}
