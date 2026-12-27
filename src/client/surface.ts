/**
 * Skin-safe surfaces.
 *
 * The panel styles take their colors from DSH theme tokens
 * (`--dsw-alias-bg-*`). That is normally correct — but "skins" installed by
 * users override those tokens with transparent or translucent values, so our
 * panels end up drawn straight onto the skin's artwork and text stops being
 * readable.
 *
 * We cannot detect a skin by name, so we measure instead: render a probe
 * element that inherits the theme's surface token, read back the computed
 * color and look at its alpha. If the theme surface is see-through we switch
 * the injected stylesheets to a set of built-in opaque surfaces
 * (`data-me-surface="opaque"` on <html>), otherwise we keep the theme look
 * untouched (`data-me-surface="theme"`).
 *
 * The tone (dark / light) is derived from the theme's label color, so an
 * opaque panel never guesses wrong about which palette matches.
 */

export type SurfaceMode = 'theme' | 'opaque'
export type SurfaceTone = 'dark' | 'light'
export type SurfacePreference = 'auto' | 'on' | 'off'

/** Alpha at which a theme surface still counts as opaque enough to keep. */
export const OPAQUE_ALPHA_THRESHOLD = 0.85

export interface SurfaceDecision {
  mode: SurfaceMode
  tone: SurfaceTone
  /** Measured alpha of the theme surface, or null when it could not be read. */
  alpha: number | null
}

/** A resolved sRGB color with straight (non-premultiplied) alpha. */
export interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

/** Solid colors handed to CSS as custom properties when opaque mode applies. */
export interface OpaquePalette {
  surface: string
  raised: string
  sunken: string
  outline: string
  tintSuccess: string
  tintWarn: string
  tintError: string
  tintBusiness: string
  hover: string
  active: string
  shadow: string
}

/** Parse `rgb()` / `rgba()` / `color(...)` into an alpha in 0..1, or null. */
export function parseAlpha(color: unknown): number | null {
  if (typeof color !== 'string') return null
  const text = color.trim().toLowerCase()
  if (text === '') return null
  if (text === 'transparent' || text === 'none') return 0
  // rgb(r g b / a) and rgba(r, g, b, a)
  const slash = /\/([^/)]+)\)\s*$/.exec(text)
  if (slash !== null) {
    const value = parseAlphaValue(slash[1])
    if (value !== null) return value
  }
  const rgba = /^rgba?\(([^)]*)\)$/.exec(text)
  if (rgba !== null) {
    const parts = rgba[1].split(/[,/\s]+/).filter((part) => part !== '')
    if (parts.length >= 4) return parseAlphaValue(parts[3])
    return 1
  }
  // color(srgb r g b / a)
  return text.startsWith('color(') ? 1 : null
}

function parseAlphaValue(raw: string): number | null {
  const text = raw.trim()
  if (text === '') return null
  if (text.endsWith('%')) {
    const percent = Number(text.slice(0, -1))
    return Number.isFinite(percent) ? clamp01(percent / 100) : null
  }
  const value = Number(text)
  return Number.isFinite(value) ? clamp01(value) : null
}

function clamp01(value: number): number {
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

/** Relative luminance of a computed `rgb()` color, for tone detection. */
export function parseLuminance(color: unknown): number | null {
  if (typeof color !== 'string') return null
  const match = /rgba?\(([^)]*)\)/.exec(color.trim().toLowerCase())
  if (match === null) return null
  const parts = match[1].split(/[,/\s]+/).filter((part) => part !== '')
  if (parts.length < 3) return null
  const channel = (raw: string): number | null => {
    if (raw.endsWith('%')) {
      const percent = Number(raw.slice(0, -1))
      return Number.isFinite(percent) ? clamp01(percent / 100) : null
    }
    const value = Number(raw)
    return Number.isFinite(value) ? clamp01(value / 255) : null
  }
  const red = channel(parts[0])
  const green = channel(parts[1])
  const blue = channel(parts[2])
  if (red === null || green === null || blue === null) return null
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

function channel01(raw: string): number | null {
  const text = raw.trim()
  if (text === '') return null
  if (text.endsWith('%')) {
    const percent = Number(text.slice(0, -1))
    return Number.isFinite(percent) ? clamp01(percent / 100) : null
  }
  const value = Number(text)
  return Number.isFinite(value) ? clamp01(value / 255) : null
}

/** Parse a computed `rgb()` / `rgba()` / `color(srgb …)` color into channels. */
export function parseColor(input: unknown): Rgba | null {
  if (typeof input !== 'string') return null
  const text = input.trim().toLowerCase()
  if (text === '' || text === 'none') return null
  if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }

  const rgb = /^rgba?\(([^)]*)\)$/.exec(text)
  if (rgb !== null) {
    const parts = rgb[1].split(/[,/\s]+/).filter((part) => part !== '')
    if (parts.length < 3) return null
    const red = channel01(parts[0])
    const green = channel01(parts[1])
    const blue = channel01(parts[2])
    if (red === null || green === null || blue === null) return null
    const alpha = parts.length >= 4 ? parseAlphaValue(parts[3]) : 1
    return {
      r: Math.round(red * 255),
      g: Math.round(green * 255),
      b: Math.round(blue * 255),
      a: alpha ?? 1,
    }
  }

  const srgb = /^color\(srgb\s+([^)]*)\)$/.exec(text)
  if (srgb !== null) {
    const parts = srgb[1].split(/[/\s]+/).filter((part) => part !== '')
    if (parts.length < 3) return null
    const channel = (raw: string): number | null => {
      if (raw.endsWith('%')) {
        const percent = Number(raw.slice(0, -1))
        return Number.isFinite(percent) ? clamp01(percent / 100) : null
      }
      const value = Number(raw)
      return Number.isFinite(value) ? clamp01(value) : null
    }
    const red = channel(parts[0])
    const green = channel(parts[1])
    const blue = channel(parts[2])
    if (red === null || green === null || blue === null) return null
    const alpha = parts.length >= 4 ? parseAlphaValue(parts[3]) : 1
    return {
      r: Math.round(red * 255),
      g: Math.round(green * 255),
      b: Math.round(blue * 255),
      a: alpha ?? 1,
    }
  }
  return null
}

/** Standard source-over compositing: `foreground` painted on top of `background`. */
export function blendOver(foreground: Rgba, background: Rgba): Rgba {
  const alpha = foreground.a + background.a * (1 - foreground.a)
  if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 }
  const mix = (fg: number, bg: number): number =>
    Math.round((fg * foreground.a + bg * background.a * (1 - foreground.a)) / alpha)
  return {
    r: mix(foreground.r, background.r),
    g: mix(foreground.g, background.g),
    b: mix(foreground.b, background.b),
    a: Math.round(clamp01(alpha) * 1000) / 1000,
  }
}

/** Serialize a color for a CSS custom property. */
export function toCssColor(color: Rgba): string {
  const alpha = Math.round(clamp01(color.a) * 1000) / 1000
  return alpha >= 0.999
    ? `rgb(${color.r}, ${color.g}, ${color.b})`
    : `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha})`
}

const PALETTE_TOKENS = {
  surface: '--dsw-alias-bg-base',
  raised: '--dsw-alias-bg-layer-1',
  sunken: '--dsw-alias-bg-layer-2',
  outline: '--dsw-alias-border-l2',
  tintSuccess: '--dsw-alias-state-success-tertiary',
  tintWarn: '--dsw-alias-state-warn-tertiary',
  tintBusiness: '--dsw-alias-state-business-tertiary',
  hover: '--dsw-alias-interactive-bg-hover',
  active: '--dsw-alias-interactive-bg-active',
} as const

const STATE_PRIMARY = {
  success: '--dsw-alias-state-success-primary',
  warn: '--dsw-alias-state-warn-primary',
  error: '--dsw-alias-state-error-primary',
  business: '--dsw-alias-state-business-primary',
} as const

function withAlpha(color: Rgba, alpha: number): Rgba {
  return { r: color.r, g: color.g, b: color.b, a: clamp01(alpha) }
}

function readToken(win: Window, probe: HTMLElement, token: string): Rgba | null {
  try {
    probe.style.backgroundColor = `var(${token})`
    const computed = win.getComputedStyle(probe)
    // `var(--missing)` computes to transparent. Custom properties inherit, so
    // ask the probe directly: an empty value means the token is not defined yet
    // (for example before the host installs its theme stylesheet) and must not
    // be mistaken for a deliberately transparent skin token.
    if (typeof computed.getPropertyValue === 'function' && computed.getPropertyValue(token).trim() === '') {
      return null
    }
    return parseColor(computed.backgroundColor)
  } catch {
    return null
  }
}

/** A token that actually paints something (missing/fully-transparent tokens are "absent"). */
function readVisibleToken(win: Window, probe: HTMLElement, token: string): Rgba | null {
  const color = readToken(win, probe, token)
  return color !== null && color.a > 0 ? color : null
}

/**
 * Walk up from the probe until an ancestor paints an opaque background. Every
 * translucent token is composited over that backdrop, which is exactly what the
 * host itself does when it draws a panel (its own surface over the artwork).
 */
function findBackdrop(start: Element | null, win: Window, tone: SurfaceTone): Rgba {
  let node: Element | null = start
  while (node != null) {
    try {
      const color = parseColor(win.getComputedStyle(node).backgroundColor)
      if (color !== null && color.a >= 0.999) return color
    } catch {
      /* keep walking */
    }
    node = node.parentElement ?? null
  }
  // Neutral fallback: match the harness window chrome closely enough that the
  // composited surfaces still read as "the theme, but solid".
  return tone === 'light'
    ? { r: 255, g: 255, b: 255, a: 1 }
    : { r: 44, g: 44, b: 46, a: 1 }
}

/**
 * Derive solid replacements for the theme's translucent layout tokens. The
 * result follows the active theme (and skin) instead of inventing a palette,
 * so the plugin keeps looking like the harness.
 */
export function buildOpaquePalette(
  doc: Document | null | undefined,
  tone: SurfaceTone,
): OpaquePalette | null {
  if (doc === null || doc === undefined) return null
  const win = doc.defaultView
  if (win === null || doc.body === null) return null

  const probe = doc.createElement('div')
  probe.setAttribute('aria-hidden', 'true')
  probe.style.cssText =
    'position:absolute;left:-9999px;top:0;width:1px;height:1px;pointer-events:none;border:0;padding:0;margin:0'
  doc.body.appendChild(probe)

  try {
    const backdrop = findBackdrop(probe, win, tone)
    const base = readVisibleToken(win, probe, PALETTE_TOKENS.surface) ?? backdrop
    const surface = blendOver(base, backdrop)
    const raisedFallback = tone === 'dark' ? { r: 255, g: 255, b: 255, a: 0.06 } : { r: 15, g: 23, b: 42, a: 0.04 }
    const sunkenFallback = tone === 'dark' ? { r: 0, g: 0, b: 0, a: 0.25 } : { r: 15, g: 23, b: 42, a: 0.05 }
    const raisedToken = readVisibleToken(win, probe, PALETTE_TOKENS.raised)
    let raised = blendOver(raisedToken ?? raisedFallback, surface)
    if (toCssColor(raised) === toCssColor(surface)) raised = blendOver(raisedFallback, surface)
    const sunkenToken = readVisibleToken(win, probe, PALETTE_TOKENS.sunken)
    let sunken = blendOver(sunkenToken ?? sunkenFallback, surface)
    if (toCssColor(sunken) === toCssColor(surface)) sunken = blendOver(sunkenFallback, surface)

    const outlineFallback = { r: 128, g: 128, b: 128, a: 0.35 }
    const outlineToken = readVisibleToken(win, probe, PALETTE_TOKENS.outline)
    let outline = blendOver(outlineToken ?? outlineFallback, raised)
    if (toCssColor(outline) === toCssColor(raised)) outline = blendOver(outlineFallback, raised)

    const hoverFallback = tone === 'dark' ? { r: 255, g: 255, b: 255, a: 0.07 } : { r: 15, g: 23, b: 42, a: 0.06 }
    const activeFallback = tone === 'dark' ? { r: 255, g: 255, b: 255, a: 0.12 } : { r: 15, g: 23, b: 42, a: 0.1 }
    const hoverToken = readVisibleToken(win, probe, PALETTE_TOKENS.hover)
    let hover = blendOver(hoverToken ?? hoverFallback, surface)
    if (toCssColor(hover) === toCssColor(surface)) hover = blendOver(hoverFallback, surface)
    const activeToken = readVisibleToken(win, probe, PALETTE_TOKENS.active)
    let active = blendOver(activeToken ?? activeFallback, surface)
    if (toCssColor(active) === toCssColor(surface)) active = blendOver(activeFallback, surface)

    const tint = (tertiaryToken: string, primaryToken: string, alpha: number, fallback: Rgba): Rgba => {
      const tertiary = readVisibleToken(win, probe, tertiaryToken)
      if (tertiary !== null && tertiary.a > 0) return blendOver(tertiary, surface)
      const primary = readVisibleToken(win, probe, primaryToken) ?? fallback
      return blendOver(withAlpha(primary, alpha), surface)
    }

    const tintSuccess = tint(
      PALETTE_TOKENS.tintSuccess,
      STATE_PRIMARY.success,
      0.16,
      { r: 34, g: 197, b: 94, a: 1 },
    )
    const tintWarn = tint(
      PALETTE_TOKENS.tintWarn,
      STATE_PRIMARY.warn,
      0.16,
      { r: 245, g: 158, b: 11, a: 1 },
    )
    const tintBusiness = tint(
      PALETTE_TOKENS.tintBusiness,
      STATE_PRIMARY.business,
      0.16,
      { r: 59, g: 130, b: 246, a: 1 },
    )
    const tintError = blendOver(
      withAlpha(readVisibleToken(win, probe, STATE_PRIMARY.error) ?? { r: 229, g: 72, b: 77, a: 1 }, 0.14),
      surface,
    )

    return {
      surface: toCssColor(surface),
      raised: toCssColor(raised),
      sunken: toCssColor(sunken),
      outline: toCssColor(outline),
      tintSuccess: toCssColor(tintSuccess),
      tintWarn: toCssColor(tintWarn),
      tintError: toCssColor(tintError),
      tintBusiness: toCssColor(tintBusiness),
      hover: toCssColor(hover),
      active: toCssColor(active),
      shadow:
        tone === 'dark'
          ? '0 10px 30px rgba(0, 0, 0, 0.45)'
          : '0 10px 30px rgba(15, 23, 42, 0.16)',
    }
  } finally {
    probe.remove()
  }
}

/** Probe the document for the theme's surface alpha and label luminance. */
export function detectSurface(doc: Document | null | undefined): SurfaceDecision {
  if (doc === null || doc === undefined) return { mode: 'theme', tone: 'dark', alpha: null }
  const win = doc.defaultView
  if (win === null) return { mode: 'theme', tone: 'dark', alpha: null }
  const body = doc.body
  if (body === null) return { mode: 'theme', tone: 'dark', alpha: null }

  const probe = doc.createElement('div')
  probe.setAttribute('aria-hidden', 'true')
  probe.style.cssText = [
    'position:absolute',
    'left:-9999px',
    'top:0',
    'width:1px',
    'height:1px',
    'background:var(--dsw-alias-bg-base, rgb(1, 2, 3))',
    'color:var(--dsw-alias-label-primary, rgb(230,230,230))',
    'pointer-events:none',
  ].join(';')
  body.appendChild(probe)
  let alpha: number | null = null
  let luminance: number | null = null
  try {
    const computed = win.getComputedStyle(probe)
    const parsed = parseColor(computed.backgroundColor)
    // The sentinel means the token is not installed yet; treat it as unknown
    // (keep the host theme) rather than as a transparent skin surface.
    alpha = parsed !== null && parsed.r === 1 && parsed.g === 2 && parsed.b === 3 && parsed.a === 1
      ? null
      : parseAlpha(computed.backgroundColor)
    luminance = parseLuminance(computed.color)
  } catch {
    alpha = null
    luminance = null
  } finally {
    probe.remove()
  }

  // Label color is the inverse of the theme: bright label text means a dark
  // theme, dark label text means a light theme.
  const tone: SurfaceTone = luminance !== null && luminance > 0.6 ? 'dark' : 'light'
  const mode: SurfaceMode = alpha === null || alpha >= OPAQUE_ALPHA_THRESHOLD ? 'theme' : 'opaque'
  return { mode, tone, alpha }
}

/** Resolve the user preference (`off` / `on`) or fall back to detection. */
export function resolveSurfaceMode(
  preference: SurfacePreference | string | null | undefined,
  detected: SurfaceDecision,
): SurfaceDecision {
  if (preference === 'on') return { mode: 'opaque', tone: detected.tone, alpha: detected.alpha }
  if (preference === 'off') return { mode: 'theme', tone: detected.tone, alpha: detected.alpha }
  return detected
}

/**
 * Write the decision onto <html> so the injected stylesheets can react, and —
 * in opaque mode — publish solid colors derived from the *current* theme so the
 * plugin keeps the harness look instead of shipping its own palette.
 */
export function applySurfaceMode(doc: Document | null | undefined, decision: SurfaceDecision): void {
  if (doc === null || doc === undefined) return
  const root = doc.documentElement
  if (root === null) return
  let palette: OpaquePalette | null = null
  if (decision.mode === 'opaque') {
    try {
      palette = buildOpaquePalette(doc, decision.tone)
    } catch {
      palette = null
    }
  }
  // Never leave data-me-surface="opaque" with no palette: the stylesheet would
  // then map every --dsw-alias-* token to an undefined --me-* variable, which
  // collapses backgrounds and borders to transparent. Fall back to the theme.
  const mode: SurfaceMode = decision.mode === 'opaque' && palette === null ? 'theme' : decision.mode
  root.setAttribute('data-me-surface', mode)
  root.setAttribute('data-me-surface-tone', decision.tone)

  const style = root.style
  if (style === undefined || typeof style.setProperty !== 'function') return
  const vars: Array<[string, string]> =
    palette === null
      ? []
      : [
          ['--me-surface', palette.surface],
          ['--me-surface-raised', palette.raised],
          ['--me-surface-sunken', palette.sunken],
          ['--me-outline', palette.outline],
          ['--me-tint-success', palette.tintSuccess],
          ['--me-tint-warn', palette.tintWarn],
          ['--me-tint-error', palette.tintError],
          ['--me-tint-business', palette.tintBusiness],
          ['--me-hover', palette.hover],
          ['--me-active', palette.active],
          ['--me-shadow', palette.shadow],
        ]
  const names = [
    '--me-surface',
    '--me-surface-raised',
    '--me-surface-sunken',
    '--me-outline',
    '--me-tint-success',
    '--me-tint-warn',
    '--me-tint-error',
    '--me-tint-business',
    '--me-hover',
    '--me-active',
    '--me-shadow',
  ]
  if (palette === null) {
    for (const name of names) style.removeProperty(name)
    return
  }
  for (const [name, value] of vars) style.setProperty(name, value)
}

/** Detect + resolve + apply in one step; returns the applied decision. */
export function syncSurface(
  doc: Document | null | undefined,
  preference: SurfacePreference | string | null | undefined,
): SurfaceDecision {
  const decision = resolveSurfaceMode(preference, determineSurface(doc))
  applySurfaceMode(doc, decision)
  return decision
}

/** The effective decision. Detection runs on every call (see below). */
export function determineSurface(doc: Document | null | undefined): SurfaceDecision {
  // Detection is cheap (one off-screen probe) and the host can change the
  // active theme at runtime, so do not cache it for the lifetime of the page.
  return detectSurface(doc)
}

/**
 * Subscribe to theme/skin changes made by the host. The host writes the dark
 * attribute and token variables on <body>, the theme source on <html>, and
 * swaps theme stylesheets in <head>; system theme changes also fire
 * prefers-color-scheme. Changes are coalesced to the next animation frame.
 */
export function observeSurfaceChanges(
  doc: Document | null | undefined,
  onChange: () => void,
): () => void {
  if (doc === null || doc === undefined) return () => {}
  const win = doc.defaultView
  if (win === null || typeof MutationObserver !== 'function') return () => {}

  let scheduled = false
  let bodyObserved = false
  const observers: MutationObserver[] = []
  const schedule = (): void => {
    if (scheduled) return
    scheduled = true
    const run = (): void => {
      scheduled = false
      onChange()
    }
    if (typeof win.requestAnimationFrame === 'function') win.requestAnimationFrame(run)
    else win.setTimeout(run, 0)
  }
  const onMutation = (): void => {
    attachBody()
    schedule()
  }
  const observe = (target: Node | null | undefined, options: MutationObserverInit): void => {
    if (target === null || target === undefined) return
    const observer = new MutationObserver(onMutation)
    observer.observe(target, options)
    observers.push(observer)
  }
  const attachBody = (): void => {
    if (bodyObserved || doc.body === null || doc.body === undefined) return
    bodyObserved = true
    observe(doc.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style', 'class'] })
  }

  attachBody()
  // Watch <html> childList for a late <body>, and the theme-source attribute.
  observe(doc.documentElement, { childList: true })
  observe(doc.documentElement, { attributes: true, attributeFilter: ['data-ds-theme-source'] })
  // ThemePresenter swaps/inserts <style> nodes in <head> after boot.
  observe(doc.head, { childList: true, subtree: true, characterData: true })

  const mql = typeof win.matchMedia === 'function' ? win.matchMedia('(prefers-color-scheme: dark)') : null
  const onMedia = (): void => {
    attachBody()
    schedule()
  }
  if (mql !== null && typeof mql.addEventListener === 'function') mql.addEventListener('change', onMedia)
  return () => {
    for (const observer of observers) observer.disconnect()
    if (mql !== null && typeof mql.removeEventListener === 'function') mql.removeEventListener('change', onMedia)
  }
}

/** Test hook retained for compatibility: detection is no longer cached. */
export function resetSurfaceCache(): void {
  /* no-op */
}
