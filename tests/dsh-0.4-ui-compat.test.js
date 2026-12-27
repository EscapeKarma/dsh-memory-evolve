/**
 * dsh-memory-evolve — DSH 0.4 UI 兼容回归（2026-12-27）。
 *
 * DSH 0.4 的两处 DOM / 标记变化会让「Web UI 设置」里的纯 CSS 增强静默失效：
 *  1. 搜索结果行从 <button> 改成 div[role="treeitem"][aria-selected]，与普通
 *     会话行同形——「仅显示进行中」若继续按所有 div 行过滤，会误隐藏空闲/
 *     已归档的搜索结果；
 *  2. 工作区允许同名后，折叠组的运行徽标不能再按标题文本匹配，应按行上的
 *     data-row-key="workspace:<workspaceId>" 精确匹配（未分组桶为 "workspace:"）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { matchRunningGroup } from '../src/client/session-filter.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const UI_CSS = readFileSync(join(ROOT, 'src/client/ui-settings-styles.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//gu, '')

test('session filter targets ordinary session rows by row key, not search result rows', () => {
  // 新版普通会话行带 data-row-key="session:<id>"。
  assert.match(
    UI_CSS,
    /\[role="tree"\][^{}]*div\[role="treeitem"\]\[aria-selected\]\[data-row-key\^="session:"\]:not\(:has\(\[data-state\]\)\)/u,
    'new DSH rows must be selected by their session: row key',
  )
  // 旧版兜底必须排除搜索树，且不碰带 data-row-key 的新版搜索结果行之外的行。
  assert.match(
    UI_CSS,
    /\[role="tree"\]:not\(\[class\*="_searchTree"\]\)[^{}]*div\[role="treeitem"\]\[aria-selected\]:not\(\[data-row-key\]\):not\(:has\(\[data-state\]\)\)/u,
    'legacy fallback must exclude the _searchTree and new rows that carry data-row-key',
  )
  // 不能留下无差别隐藏所有 div 树行的旧危险规则。
  const broad = UI_CSS.match(/\[role="tree"\]\s+div\[role="treeitem"\]\[aria-selected\]:not\(:has\(\[data-state\]\)\)\s*\{/gu)
  assert.equal(broad, null, 'a bare div[role=treeitem] selector would hide DSH 0.4 search results')
})

test('running badge matches duplicate workspace names by data-row-key id', () => {
  const groups = [
    { title: '同名工作区', workspaceId: 'ws-a', running: 2 },
    { title: '同名工作区', workspaceId: 'ws-b', running: 1 },
  ]
  assert.deepEqual(
    matchRunningGroup({ rowKey: 'workspace:ws-b', text: '同名工作区 5' }, groups, '未分组'),
    groups[1],
    'the row key id decides, not the title text',
  )
  assert.equal(matchRunningGroup({ rowKey: 'workspace:ws-missing', text: '同名工作区 5' }, groups, '未分组'), null)
})

test('running badge matches the ungrouped bucket by its empty workspace key', () => {
  const groups = [
    { title: '工作区', workspaceId: 'ws-a', running: 1 },
    { title: null, workspaceId: null, running: 3 },
  ]
  assert.deepEqual(
    matchRunningGroup({ rowKey: 'workspace:', text: '未分组 3' }, groups, '未分组'),
    groups[1],
  )
})

test('running badge keeps legacy title-prefix matching for rows without data-row-key', () => {
  const groups = [
    { title: '项目', workspaceId: 'ws-a', running: 1 },
    { title: '项目二期', workspaceId: 'ws-b', running: 7 },
  ]
  assert.deepEqual(
    matchRunningGroup({ rowKey: null, text: '项目二期 8 个会话' }, groups, '未分组'),
    groups[1],
    'longest title prefix wins',
  )
  assert.deepEqual(
    matchRunningGroup({ rowKey: null, text: '未分组 2' }, [{ title: null, workspaceId: null, running: 4 }], '未分组'),
    { title: null, workspaceId: null, running: 4 },
  )
})
