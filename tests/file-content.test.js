/**
 * 面板内预览（0.7.6）：宿主读文件、前端渲染。
 *
 * 为什么不用「调用系统默认程序」：Windows 上 .md 常常没有关联，而且
 * DSH 作为无控制台的宿主进程拉起的外部窗口会被创建在不可见层
 * （实测 explorer / notepad 的窗口 IsWindowVisible=false），
 * 用户看到的就是「提示已打开但什么都没发生」。预览走宿主自己读文件，
 * 任何机器上都有确定反馈。
 *
 * 这里锁三件事：
 * 1. 只读插件数据目录内的真实文件（越界、目录、缺失都拒绝）；
 * 2. 二进制与超大文件拒绝，避免把 1MB+ 塞进前端；
 * 3. 前端必须走 /api/file-content，且产物里带弹窗。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { PREVIEW_MAX_BYTES, readConfinedFile, resolveConfig } from '../lib/index.js'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
/** 读仓库内文本文件，统一把 CRLF 归一（windows-latest 的检出是 CRLF）。 */
const read = (relative) => readFileSync(join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')

function makeConfig() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-preview-'))
  const memoryDir = join(dir, 'memories')
  mkdirSync(memoryDir, { recursive: true })
  return { dir, memoryDir, config: resolveConfig({ memoryDir }) }
}

test('预览：插件数据目录内的文本文件正常返回内容', () => {
  const { dir, memoryDir, config } = makeConfig()
  try {
    const file = join(memoryDir, 'MEMORY.md')
    writeFileSync(file, '## 规则\n- 用 pnpm\n', 'utf8')
    const result = readConfinedFile(config, file)
    assert.equal(result.path, file)
    assert.match(result.content, /用 pnpm/)
    assert.equal(result.bytes, Buffer.byteLength('## 规则\n- 用 pnpm\n'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('预览：目录外的路径一律拒绝', () => {
  const { dir, config } = makeConfig()
  try {
    assert.throws(() => readConfinedFile(config, join(tmpdir(), 'outside-file.md')), /不在插件数据目录内/)
    assert.throws(() => readConfinedFile(config, 'C:/Windows/win.ini'), /不在插件数据目录内|不在插件数据目录/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('预览：目录与缺失文件分别报错，不会把目录当文件读', () => {
  const { dir, memoryDir, config } = makeConfig()
  try {
    assert.throws(() => readConfinedFile(config, memoryDir), /不是文件/)
    assert.throws(() => readConfinedFile(config, join(memoryDir, 'missing.md')), /不是文件|不存在/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('预览：二进制文件与超大文件拒绝', () => {
  const { dir, memoryDir, config } = makeConfig()
  try {
    const binary = join(memoryDir, 'blob.bin')
    writeFileSync(binary, Buffer.from([0x00, 0x01, 0x02]))
    assert.throws(() => readConfinedFile(config, binary), /二进制/)

    const huge = join(memoryDir, 'huge.md')
    writeFileSync(huge, 'x'.repeat(PREVIEW_MAX_BYTES + 1), 'utf8')
    assert.throws(() => readConfinedFile(config, huge), /文件太大/)

    // 刚好等于上限要放行（边界不能多拒）
    const edge = join(memoryDir, 'edge.md')
    writeFileSync(edge, 'y'.repeat(PREVIEW_MAX_BYTES), 'utf8')
    assert.equal(readConfinedFile(config, edge).bytes, PREVIEW_MAX_BYTES)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('预览：API 与面板都接在 /api/file-content 上（源码 + 产物契约）', () => {
  const api = read('lib/api.js')
  assert.match(api, /'\/memory-evolve\/api\/file-content'/)
  assert.match(api, /deps\.readConfinedPath/)
  assert.match(api, /GET' && path === '\/memory-evolve\/api\/file-content'/)

  const view = read('src/client/MemoryTabView.tsx')
  assert.match(view, /\/api\/file-content\?path=/)
  assert.match(view, /mt-modal-backdrop/)
  assert.match(view, /memoryTab\.previewCopy/)
  // 主按钮不再是「打开文件」：外部程序在本机不可靠，预览才是确定路径
  assert.match(view, /t\('memoryTab\.preview'\)/)

  const dict = read('src/client/index.ts')
  for (const key of ['memoryTab.preview', 'memoryTab.previewTitle', 'memoryTab.previewCopy', 'memoryTab.previewClose']) {
    assert.ok(dict.includes(`'${key}'`), `缺少文案键 ${key}`)
  }

  const bundle = read('lib/client.js')
  assert.match(bundle, /file-content/)
  assert.match(bundle, /mt-modal-backdrop/)
})
