/**
 * 全局书签（#16）源码 / 产物静态契约。
 *
 * 真实 DOM 交互在本地 Node 跑不到，这里锁定几条容易回归的接线：
 *   - 列表读取不带 sessionId（全局）且搜索走跨会话解析；
 *   - 改名 / 删除 / 分支都用书签自己的来源会话，不用当前所在会话；
 *   - 跨会话先切换再定位；已存档先确认再取消存档；已删除只提示不改数据；
 *   - 新建书签会带来源标题/工作区快照；中英文案与构建产物齐全。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const view = read('src/client/BookmarksView.tsx')
const sources = read('src/client/bookmark-sources.ts')
const styles = read('src/client/bookmark-styles.css')
const star = read('src/client/TurnBookmarkButton.tsx')
const injector = read('src/client/bookmark-injector.tsx')
const entry = read('src/client/index.ts')
const bundle = read('lib/client.js')

test('#16 列表：无 sessionId 全局读取 + 来源解析与搜索 / 状态渲染', () => {
  assert.match(view, /api<\{ bookmarks: Bookmark\[\] \}>\(''\)\s*\n\s*\.then\(\(data\) => setBookmarks\(data\.bookmarks \?\? \[\]\)\)/)
  assert.ok(!view.includes("api<{ bookmarks: Bookmark[] }>('?"), '列表不应再按当前会话过滤')
  assert.match(view, /bookmarkMatchesQuery\(bm, runtime, q\)/)
  assert.match(view, /resolveBookmarkSource\(bm, runtime\)/)
  assert.match(view, /bookmark\.source\.unknownSession/)
  assert.match(view, /bookmark\.source\.unknownWorkspace/)
  assert.match(view, /bookmark\.status\.active/)
  assert.match(view, /bookmark\.status\.archived/)
  assert.match(view, /bookmark\.status\.missing/)
  assert.match(view, /bm-item-source-title/)
  assert.match(view, /bm-item-source-workspace/)
  assert.match(view, /className="bm-source-state" data-state=\{source\.state\}/)
  assert.match(view, /useBookmarkRuntime\(ctx\)/)
  assert.match(view, /window\.setInterval\(refresh, 1200\)/)
})

test('#16 跨会话：切来源会话再定位；改名/删除/分支都用书签自己的 sessionId', () => {
  assert.match(view, /const crossSession = bm\.sessionId !== currentSessionRef\.current/)
  assert.match(view, /openSessionCompat\(opts\.ctx, bm\.sessionId\)/)
  assert.match(view, /if \(opts\.crossSession === true\)/)
  assert.match(view, /const deadline = Date\.now\(\) \+ 15000/)
  assert.match(view, /const result = await jumpToAnchor\(bm, \{ ctx, crossSession \}\)/)
  // 改名 / 删除 / 分支：不能用当前 props.sessionId
  assert.match(view, /body: JSON\.stringify\(\{ sessionId: bm\.sessionId, id: bm\.id, label \}\)/)
  assert.match(view, /body: JSON\.stringify\(\{ sessionId: bm\.sessionId, id: bm\.id \}\)/)
  assert.match(view, /JSON\.stringify\(\{ sessionId: bm\.sessionId, seq: bm\.seq, anchorKey: bm\.anchorKey \?\? undefined \}\)/)
  // 搜索时删除键不会被误用于其它会话的条目
  assert.ok(!/body: JSON\.stringify\(\{ sessionId, id:/.test(view), 'BookmarksView 内不应再用当前会话的 sessionId 改/删全局书签')
})

test('#16 已存档 / 已删除：确认后取消存档再跳；删除后只报不可用、书签仍可改名/删除', () => {
  assert.match(view, /if \(source\.state === 'missing'\) \{\n\s+setNotice\(\{ kind: 'error', text: t\('bookmark\.jump\.missing'\) \}\)\n\s+return/)
  assert.match(view, /if \(source\.state === 'archived'\) \{\n\s+const ok = await confirmDialog\(t\('bookmark\.jump\.archived\.confirm', \{ label: bm\.label \}\)\)\n\s+if \(!ok\) return/)
  assert.match(view, /typeof uiWorkspace\?\.unarchiveSession !== 'function'/)
  assert.match(view, /await Promise\.resolve\(uiWorkspace\.unarchiveSession\(bm\.sessionId\)\)/)
  assert.match(view, /bookmark\.jump\.unarchiveFailed/)
  // 已删除：跳转按钮禁用；改名/删除仍只受 busy 限制
  assert.match(view, /disabled=\{busy \|\| missing\}\s*\n\s*onClick=\{\(\) => void onJump\(bm\)\}/)
  assert.match(view, /disabled=\{busy \|\| missing \|\| archived\} onClick=\{\(\) => void onFork\(bm\)\}/)
  assert.match(view, /disabled=\{busy\} onClick=\{\(\) => void onRename\(bm\)\}/)
  assert.match(view, /className="bm-danger" disabled=\{busy\} onClick=\{\(\) => void onDelete\(bm\)\}/)
})

test('#16 来源快照：打星时写入、注入器/入口接线、纯逻辑模块可测', () => {
  assert.match(star, /getSourceMeta\?: \(\) => BookmarkSourceSnapshot/)
  assert.match(star, /const meta = props\.getSourceMeta\?\.\(\)/)
  assert.match(star, /sessionTitle: sessionTitle \?\? undefined,\n\s+workspaceName: workspaceName \?\? undefined,/)
  assert.match(injector, /getSourceMeta\?: \(sessionId: string\) => BookmarkSourceSnapshot/)
  assert.match(injector, /getSourceMeta=\{deps\.getSourceMeta === undefined \? undefined : \(\) => deps\.getSourceMeta!\(getSessionId\(\)\)\}/)
  assert.match(entry, /import \{ getBookmarkSourceSnapshot \} from '\.\/bookmark-sources\.ts'/)
  assert.match(entry, /getSourceMeta: \(sid\) => getBookmarkSourceSnapshot\(ctx, sid\)/)
  assert.match(entry, /\(props\) => BookmarksView\(\{ \.\.\.props, t, ctx \}\)/)
  assert.match(sources, /export function readBookmarkRuntime\(ctx: ServiceReader \| undefined\): BookmarkRuntimeSnapshot/)
  assert.match(sources, /export function resolveBookmarkSource\(/)
  assert.match(sources, /export function getBookmarkSourceSnapshot\(/)
  assert.match(sources, /export function bookmarkMatchesQuery\(/)
})

test('#16 样式与双语文案 + 构建产物（src/lib 一致）', () => {
  for (const selector of ['.bm-item-source', '.bm-item-source-title', '.bm-item-source-workspace', '.bm-source-state', '.bm-item-archived']) {
    assert.ok(styles.includes(selector), `bookmark-styles.css 缺少 ${selector}`)
  }
  for (const key of [
    'bookmark.jump.switching', 'bookmark.jump.unarchiving', 'bookmark.jump.openFailed',
    'bookmark.jump.missing', 'bookmark.jump.archived.confirm', 'bookmark.jump.archived.hint',
    'bookmark.jump.unarchiveUnavailable', 'bookmark.jump.unarchiveFailed',
    'bookmark.source.unknownSession', 'bookmark.source.unknownWorkspace',
    'bookmark.status.active', 'bookmark.status.archived', 'bookmark.status.missing',
    'bookmark.guide.cross.title', 'bookmark.guide.cross.body',
  ]) {
    const hits = [...entry.matchAll(new RegExp(`'${key.replace('.', '\\.')}':`, 'g'))].length
    assert.ok(hits >= 2, `中英文案都应有 ${key}（实际 ${hits}）`)
    assert.ok(bundle.includes(key), `lib/client.js 需重建并包含 ${key}`)
  }
  assert.ok(bundle.includes('bookmark.list.help'))
  assert.ok(bundle.includes('All bookmarks'))
  assert.ok(bundle.includes('Source unavailable'))
  assert.ok(bundle.includes('bookmark.guide.cross.body'))
})
