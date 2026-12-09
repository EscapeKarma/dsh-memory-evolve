/**
 * 条目展示顺序（0.7.10）：按条目头时间戳倒序、最新在上。
 *
 * 文件里条目是追加写入的（新条目在最后），排序只发生在渲染层——这里锁的是
 * 纯函数本身：有时间戳的降序在前，没有时间戳的保持原顺序排在最后，函数不改
 * 入参数组。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ENTRY_TIME_RE, sortEntriesNewestFirst } from '../lib/entry-order.js'

const entry = (time, text) => ({ time, text })

test('sortEntriesNewestFirst：按时间戳倒序（最新在前）', () => {
  const input = [
    entry('2026-12-08 09:00', 'a'),
    entry('2026-12-10 01:00', 'b'),
    entry('2026-12-09 23:59', 'c'),
  ]
  const sorted = sortEntriesNewestFirst(input)
  assert.deepEqual(sorted.map((item) => item.text), ['b', 'c', 'a'])
  // 入参数组不能被改（React 渲染依赖原数组）
  assert.deepEqual(input.map((item) => item.text), ['a', 'b', 'c'])
})

test('sortEntriesNewestFirst：没有时间戳的条目排在最后且保持原顺序', () => {
  const input = [
    entry(null, 'no-time-1'),
    entry('2026-12-01 10:00', 'old'),
    entry(null, 'no-time-2'),
    entry('2026-12-10 01:00', 'new'),
  ]
  assert.deepEqual(
    sortEntriesNewestFirst(input).map((item) => item.text),
    ['new', 'old', 'no-time-1', 'no-time-2'],
  )
})

test('sortEntriesNewestFirst：空值 / 非数组 / 空串时间戳都安全', () => {
  assert.deepEqual(sortEntriesNewestFirst(null), [])
  assert.deepEqual(sortEntriesNewestFirst([]), [])
  assert.deepEqual(
    sortEntriesNewestFirst([entry('', 'a'), entry(undefined, 'b')]).map((item) => item.text),
    ['a', 'b'],
  )
})

test('ENTRY_TIME_RE：识别条目头的 [YYYY-MM-DD HH:MM]', () => {
  const match = ENTRY_TIME_RE.exec('[2026-12-10 02:08] 正文')
  assert.equal(match?.[1], '2026-12-10 02:08')
  assert.equal(ENTRY_TIME_RE.test('没有时间戳的正文'), false)
})
