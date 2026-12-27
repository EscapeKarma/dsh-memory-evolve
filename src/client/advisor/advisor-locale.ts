/**
 * Advisor 面板与状态库的手写文案（#107 补全）。
 *
 * 中文和英文成对给出，每次调用时按 DSH 当前活动语言选择一条；不在模块
 * 加载时缓存语言，因此「设置 → 通用设置 → 语言」切换后界面会立即跟随。
 */
import { isEnglishUi } from '../ui-locale.ts'

export function tr(zh: string, en: string): string {
  return isEnglishUi() ? en : zh
}
