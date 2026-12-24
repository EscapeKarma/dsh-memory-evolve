/**
 * Advisor 观察游标持久化（#13，配置开关 `advisorPersistCursor` 控制，默认关）。
 *
 * 落盘位置：<dataDir>/cursors/<safeId(sessionId)>.json（dataDir 默认 <memoryDir>/advisor），
 * 内容形如 `{ "cursor": 12 }`。
 *
 * 只存「消费到第几条 deriveMessages」的整数游标；读取失败、非 JSON、非对象、
 * 非整数或负数一律返回 null（视为无缓存，回退现有行为）。写盘走同目录临时文件
 * + rename 原子替换，避免半写文件被当成有效游标。
 *
 * @module dsh-memory-evolve/advisor/cursors
 */

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

let writeNonce = 0

/** 与 advisor/index.js 一致的会话 id 文件名安全化（防路径穿越）。 */
export function cursorFileOf(dataDir, sessionId) {
  const safe = String(sessionId).replace(/[^a-zA-Z0-9_-]/g, '_')
  return join(dataDir, 'cursors', `${safe}.json`)
}

/** 读取持久化游标：合法返回非负整数，否则一律返回 null。 */
export function readCursorFile(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const cursor = parsed.cursor
    if (!Number.isSafeInteger(cursor) || cursor < 0) return null
    return cursor
  } catch {
    return null
  }
}

/** 原子写入游标（自动确保 cursors/ 目录存在；写失败由调用方捕获）。 */
export function writeCursorFile(file, cursor) {
  writeNonce += 1
  mkdirSync(dirname(file), { recursive: true })
  const tmp = join(dirname(file), `.tmp-${process.pid}-${writeNonce}`)
  writeFileSync(tmp, JSON.stringify({ cursor }), 'utf8')
  renameSync(tmp, file)
}

/** 删除持久化游标文件（不存在视为成功）。 */
export function removeCursorFile(file) {
  try {
    rmSync(file, { force: true })
  } catch {
    // 清理失败不阻断会话流程；残留的游标下次加载时按既有截断/增量规则处理
  }
}

/** 清空 cursors/ 下全部游标文件（用于关闭持久化开关时回到非持久化语义）。 */
export function removeAllCursorFiles(dataDir) {
  const dir = join(dataDir, 'cursors')
  let names = []
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (name.endsWith('.json')) removeCursorFile(join(dir, name))
  }
}
