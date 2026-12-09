/**
 * 记忆条目的显示顺序（0.7.10）。
 *
 * 文件里条目始终**追加**（新条目在最下面），这样去重键、`§` 拼接与 append
 * 写入都不受影响；用户看到的列表则按时间**倒序**（最新在上）。排序只发生在
 * 渲染层，纯函数、无副作用，前后端都能用。
 *
 * 时间取自条目头的 `[YYYY-MM-DD HH:MM]`，零填充后按字符串比较即为时间序；
 * 没有时间戳的条目（手动加入、早期格式）排在最后，彼此保持原有顺序。
 */

/**
 * @param {{ time?: string | null }[]} entries - 条目列表（文件顺序）。
 * @returns {{ time?: string | null }[]} 新数组：有时间戳的倒序在前，其余按原顺序在后。
 */
export function sortEntriesNewestFirst(entries) {
  if (!Array.isArray(entries)) return []
  const stamped = []
  const unstamped = []
  for (const entry of entries) {
    const time = typeof entry?.time === 'string' ? entry.time : null
    if (time === null || time === '') unstamped.push({ entry, time: '' })
    else stamped.push({ entry, time })
  }
  stamped.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0))
  return stamped.map((item) => item.entry).concat(unstamped.map((item) => item.entry))
}

/** 条目头的时间戳正则（`[2026-12-10 02:08]`），供归档/展示复用。 */
export const ENTRY_TIME_RE = /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\]/
