import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

/**
 * 回归护栏：DSH（cordis）的 Context 是 Proxy，读**未在 inject 里声明**的属性会
 * 抛 `cannot get property "xxx" without inject`，而不是返回 undefined。若异常发生在
 * apply() 里，整个插件都不加载（不是功能降级）——issue #112 / #113 的形态。
 *
 * 锁三件事：
 *   1. 不直接读 `ctx.root`（cordis 内部入口，不同宿主版本未必暴露）；
 *   2. 不用 `a ?? ctx.foo` 当降级回退（`??` 只在 null/undefined 时求值，拦不住抛错）；
 *   3. inject 里不写 root。
 */

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const LIB = join(ROOT, 'lib')

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else if (path.endsWith('.js') && !path.endsWith('client.js')) out.push(path)
  }
  return out
}

/** 去掉块注释与行注释，避免注释里的示例代码误报。 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => {
      const at = line.indexOf('//')
      if (at < 0) return line
      return /https?:$/.test(line.slice(0, at)) ? line : line.slice(0, at)
    })
    .join('\n')
}

const FILES = walk(LIB).map((path) => ({ path, source: stripComments(readFileSync(path, 'utf8')) }))

test('插件代码不直接读 ctx.root（issue #112 / #113 的崩溃点）', () => {
  const offenders = []
  for (const { path, source } of FILES) {
    source.split('\n').forEach((line, index) => {
      if (/\bctx\.root\b/.test(line)) offenders.push(`${path.slice(ROOT.length + 1)}:${index + 1} → ${line.trim()}`)
    })
  }
  assert.deepEqual(offenders, [], `root 只能经 ctx.get('root') 读取并包 try/catch：\n${offenders.join('\n')}`)
})

test('不用「?? ctx.xxx」当降级回退（?? 拦不住 cordis 抛的异常）', () => {
  const offenders = []
  for (const { path, source } of FILES) {
    source.split('\n').forEach((line, index) => {
      if (/\?\?\s*(this\.)?ctx\.[A-Za-z_$]/.test(line)) {
        offenders.push(`${path.slice(ROOT.length + 1)}:${index + 1} → ${line.trim()}`)
      }
    })
  }
  assert.deepEqual(offenders, [], `可选服务请写成 try { ctx.get('名字') } catch {}：\n${offenders.join('\n')}`)
})

test('模块级 inject 不写 root（不同宿主版本未必暴露，硬依赖会让插件整体不加载）', () => {
  const entry = readFileSync(join(LIB, 'index.js'), 'utf8')
  const match = entry.match(/export const inject = \[([^\]]*)\]/)
  assert.ok(match, '找不到模块级 inject 声明')
  assert.ok(!/['"]root['"]/.test(match[1]), 'inject 里不要写 root：Cordis 4 的根上下文只通过 ctx.get() 读取')
})

test('advisor 的 llm / root / logger 解析都有异常降级', () => {
  const source = stripComments(readFileSync(join(LIB, 'advisor', 'index.js'), 'utf8'))
  assert.ok(!/ctx\.root\b/.test(source), 'advisor 不应直接读 ctx.root')
  assert.ok(source.includes('ctx.get?.(name)'), '可选服务应经统一的 ctx.get 查询助手读取')
  assert.ok(
    (source.match(/catch\s*[({]/g) ?? []).length >= 3,
    'llm / root / logger 三条降级路径都必须带 catch（读未声明属性会抛错）',
  )
  assert.ok(source.includes("ctx.get?.('logger')"), "logger 应优先经 ctx.get('logger') 读取")
})
