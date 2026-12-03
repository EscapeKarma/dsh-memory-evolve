import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { dirname, extname } from 'node:path'

// 打开/定位一个路径（issue 反馈：面板「打开文件」点了没反应）。
//
// 根因不是权限，而是这台机器的 .md 没有任何默认程序：
//   - explorer <文件> 在没有关联时静默退出（exit 1，什么都不发生）；
//   - cmd /c start "" <文件> 本该弹「选择打开方式」，但从无控制台的宿主
//     进程里启动时并不会弹；
//   - 服务端只要子进程 spawn 成功就回 200，于是前端显示「已用系统工具
//     打开」，用户却什么都没看到 —— 把「发起」当成了「成功」。
//
// 因此这里把动作拆成三种显式模式，并在「系统默认程序」不可用时改走
// 记事本（一定看得见），让用户永远能拿到反馈：
//   open    系统默认程序打开（目录直接开目录；文件无关联则退记事本）
//   select  在文件夹中显示（explorer /select，任何扩展名都能开窗）
//   notepad 用记事本打开（纯文本编辑兜底）
export const REVEAL_MODES = Object.freeze(['open', 'select', 'notepad'])

const associationCache = new Map()

// 测试用：清掉扩展名关联缓存（真实运行时按进程缓存一次足够）。
export function resetAssociationCache() {
  associationCache.clear()
}

// 判断某个扩展名在本机是否「登记过」默认程序。
// 只做保守判定：HKCU 的 UserChoice 或 HKCR 的默认 ProgId 任一存在即视为有
// 关联；没有关联时不要去试 explorer（会静默失败）。
export function hasFileAssociation(path, options = {}) {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') return true
  const ext = extname(String(path)).toLowerCase()
  if (ext === '') return false
  if (associationCache.has(ext)) return associationCache.get(ext)
  const run = options.run ?? spawnSync
  let known = false
  try {
    const userChoice = run(
      'reg',
      ['query', `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\${ext}\\UserChoice`, '/v', 'ProgId'],
      { encoding: 'utf8', windowsHide: true, timeout: 4000 },
    )
    known = typeof userChoice?.stdout === 'string' && userChoice.stdout.includes('ProgId')
  } catch {
    known = false
  }
  if (!known) {
    try {
      const extKey = run('reg', ['query', `HKCR\\${ext}`, '/ve'], { encoding: 'utf8', windowsHide: true, timeout: 4000 })
      const match = /REG_SZ\s+(\S.*)$/m.exec(String(extKey?.stdout ?? ''))
      known = match !== null && match[1].trim() !== ''
    } catch {
      known = false
    }
  }
  associationCache.set(ext, known)
  return known
}

// 规划一次打开动作：纯函数，便于测试。
// 返回 { command, args, kind, reason? }；kind 是实际发生的动作，
// 前端据此给出准确提示（而不是一律「已打开」）。
export function planReveal(path, mode = 'open', options = {}) {
  const platform = options.platform ?? process.platform
  const isDir = platform === 'win32' ? existsSync(path) && statSync(path).isDirectory() : false
  const want = REVEAL_MODES.includes(mode) ? mode : 'open'

  if (platform === 'darwin') {
    return want === 'select'
      ? { command: 'open', args: ['-R', path], kind: 'select' }
      : { command: 'open', args: [path], kind: 'open' }
  }

  if (platform === 'win32') {
    if (want === 'select') {
      // explorer 需要 /select,"<path>" 这种整体作为一个参数的形式；
      // 目录本身没有「选中」概念，直接开目录。
      return isDir
        ? { command: 'explorer', args: [path], kind: 'select' }
        : { command: 'explorer', args: [`/select,"${path}"`], kind: 'select' }
    }
    if (want === 'notepad') {
      return isDir
        ? { command: 'explorer', args: [path], kind: 'select' }
        : { command: 'notepad.exe', args: [path], kind: 'notepad' }
    }
    if (isDir) return { command: 'explorer', args: [path], kind: 'open' }
    if (!hasFileAssociation(path, options)) {
      // 没有默认程序：直接记事本，至少用户看得见内容。
      return { command: 'notepad.exe', args: [path], kind: 'notepad', reason: 'no-association' }
    }
    return { command: 'cmd', args: ['/c', 'start', '', path], kind: 'open' }
  }

  // Linux / WSL
  if (want === 'select') {
    return { command: 'xdg-open', args: [dirname(path)], kind: 'select' }
  }
  return { command: 'xdg-open', args: [path], kind: 'open', reason: 'linux' }
}
