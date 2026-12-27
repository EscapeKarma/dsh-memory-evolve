/**
 * DSH 当前界面语言（供插件内手写的中英双语面板共享）。
 *
 * DSH 在「设置 → 通用设置 → 语言」里维护 active locale；系统/浏览器语言
 * 不应决定插件文案。客户端入口在 apply 时写入初值，并订阅 locale 变化，
 * 组件每次渲染调用 uiLang() 即可跟随切换，不缓存模块级语言常量。
 */
export type UiLang = 'zh' | 'en'

let activeLocaleId = 'zh'

/** 由客户端入口在启动和 locale 变化时调用。 */
export function setActiveUiLocale(id: string | undefined | null): void {
  activeLocaleId = typeof id === 'string' ? id.trim().toLowerCase() : ''
}

/**
 * 插件只有中文和英文两套字典：DSH 的 zh* 用中文，其余语言按 DSH 的
 * fallback 规则落到英文（与 ctx.locale 的最终兜底一致）。
 */
export function uiLang(): UiLang {
  return activeLocaleId.startsWith('zh') ? 'zh' : 'en'
}

export function isEnglishUi(): boolean {
  return uiLang() === 'en'
}
