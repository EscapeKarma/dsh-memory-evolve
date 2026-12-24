import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/**
 * DSH 0.3.0-rc.5 的 error-secondary 在明暗主题下都是亮红（red-400），
 * 而 error-primary 在暗色主题下也是 red-400。直接把 error-secondary 当底色、
 * error-primary 当文字色会得到 1:1 的暗色不可读报错条；固定深红字配亮红底也只有
 * 约 1.66:1。这里锁定修复后的安全写法：浅红底（error-primary 12%~14% 混入
 * layer-1）+ 正常正文色，防止以后被改回去。
 */
const read = (name) => readFileSync(new URL(`../src/client/${name}`, import.meta.url), 'utf8')

function blockOf(css, selector) {
  // 同一个选择器可能先出现在共享排版规则里；取第一个带背景色的规则块。
  let from = 0
  for (;;) {
    const start = css.indexOf(selector, from)
    if (start === -1) break
    const end = css.indexOf('}', start)
    assert.notEqual(end, -1, `样式规则没有闭合：${selector}`)
    const block = css.slice(start, end)
    if (block.includes('background:')) return block
    from = start + selector.length
  }
  assert.fail(`找不到带背景色的样式规则：${selector}`)
}

const SAFE_BACKGROUND = /background:\s*color-mix\(\s*in srgb,\s*var\(--dsw-alias-state-error-primary\)\s+(10|12|14)%,\s*var\(--dsw-alias-bg-layer-1\)\s*\)/

test('错误提示样式：Advisor / 提示词 / COI / 广播不再用亮红底配低对比文字', () => {
  const files = ['advisor/advisor-styles.css', 'prompt-styles.css', 'coi-styles.css', 'broadcast-styles.css']
  for (const file of files) {
    const css = read(file)
    assert.doesNotMatch(
      css,
      /background:\s*var\(--dsw-alias-state-error-secondary\)/,
      `${file} 仍把 error-secondary 直接用作背景（暗色下与 error-primary 文字同色）`,
    )
  }

  const advisor = read('advisor/advisor-styles.css')
  for (const selector of ['.advisor-status-halted', '.advisor-inline-error', '.advisor-notice-error', '.advisor-card-error']) {
    const block = blockOf(advisor, selector)
    assert.match(block, SAFE_BACKGROUND, `${selector} 应使用安全的浅红底`)
    assert.match(block, /color:\s*var\(--dsw-alias-label-primary\)/, `${selector} 应使用跨主题可读的正文色`)
  }

  const prompt = read('prompt-styles.css')
  const promptError = blockOf(prompt, '.pm-banner-error')
  assert.match(promptError, SAFE_BACKGROUND)
  assert.match(promptError, /color:\s*var\(--dsw-alias-label-primary\)/)

  const coi = read('coi-styles.css')
  for (const selector of ['.coi-notice-error', '.coi-error']) {
    const block = blockOf(coi, selector)
    assert.match(block, SAFE_BACKGROUND)
    assert.match(block, /color:\s*var\(--dsw-alias-label-primary\)/)
    assert.doesNotMatch(block, /static-red-900/, `${selector} 不应再使用固定暗红文字`)
  }

  const broadcast = read('broadcast-styles.css')
  for (const selector of ['.bb-notice-error', '.bb-error']) {
    const block = blockOf(broadcast, selector)
    assert.match(block, SAFE_BACKGROUND)
    assert.match(block, /color:\s*var\(--dsw-alias-label-primary\)/)
    assert.doesNotMatch(block, /static-red-900/)
  }
})
