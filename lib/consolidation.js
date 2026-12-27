/**
 * Consolidation-window tracker for memory snapshot injection.
 *
 * Problem: while a session batch-edits memory (review / merge / dedup /
 * archive), every write changes the rendered snapshot, and DSH appends the
 * new runtime-context copy to history without reclaiming previous copies.
 * This tracker turns "memory is being reshaped right now" into an explicit
 * state driven only by write timestamps of the three slow tracks
 * (memory / user / key). daily / project are written every turn and are
 * deliberately ignored.
 *
 *   off ──(writes within window reach threshold)──▶ on  (enter: one full copy)
 *    ▲                                             │
 *    └──────────(no write for activeMs)────────────┘  (exit: one full copy)
 *
 * While on, the snapshot renders a static short notice instead of the memory
 * bodies, so the text stops changing and the host stops appending copies.
 * A safety valve (`pass`) releases one full copy when maxHoldMs has passed
 * without the model seeing the bodies.
 *
 * @module dsh-memory-evolve/consolidation
 */

/** Bounded number of tracked agent states (oldest dropped first). */
const MAX_TRACKED_AGENTS = 256

/** Slow tracks whose writes count as memory consolidation activity. */
export const CONSOLIDATION_TRACKS = Object.freeze(['memory', 'user', 'key'])

/**
 * @param {{ getConfig?: () => object, now?: () => number }} [options]
 * @returns {{ noteWrite: Function, noteFull: Function, modeOf: Function, reset: Function }}
 */
export function createConsolidationTracker(options = {}) {
  const getConfig = typeof options.getConfig === 'function' ? options.getConfig : () => ({})
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  /** @type {Map<string, {stamps: number[], lastWriteAt: number, lastFullAt: number, phase: 'on'|'off'}>} */
  const states = new Map()

  const settings = () => {
    const config = getConfig() ?? {}
    return {
      enabled: config.consolidationGuard !== false,
      windowMs: config.consolidationWindowMs ?? 600000,
      activeMs: config.consolidationActiveMs ?? 300000,
      threshold: config.consolidationWriteThreshold ?? 2,
      maxHoldMs: config.consolidationMaxHoldMs ?? 1200000,
    }
  }

  const idOf = (agent) => agent?.id ?? agent?.session?.id ?? 'anonymous'

  function stateOf(agent) {
    const id = idOf(agent)
    let state = states.get(id)
    if (state === undefined) {
      if (states.size >= MAX_TRACKED_AGENTS) {
        const oldest = states.keys().next()
        if (!oldest.done) states.delete(oldest.value)
      }
      state = { stamps: [], lastWriteAt: 0, lastFullAt: 0, phase: 'off' }
      states.set(id, state)
    }
    return state
  }

  function isActive(state, stamp, windowMs, activeMs, threshold) {
    while (state.stamps.length > 0 && stamp - state.stamps[0] > windowMs) state.stamps.shift()
    return state.stamps.length >= threshold && stamp - state.lastWriteAt <= activeMs
  }

  return {
    /** Record one successful write to a slow track. */
    noteWrite(agent, target) {
      if (target !== undefined && !CONSOLIDATION_TRACKS.includes(target)) return
      const { enabled, windowMs, activeMs, threshold } = settings()
      if (!enabled) return
      const state = stateOf(agent)
      const stamp = now()
      state.lastWriteAt = stamp
      state.stamps.push(stamp)
      // Drop entries outside the counting window (and keep the array bounded).
      while (state.stamps.length > 0 && stamp - state.stamps[0] > windowMs) state.stamps.shift()
      if (state.stamps.length > 512) state.stamps.splice(0, state.stamps.length - 512)
      // Keep phase in sync at write time only for the idle case: if a previous
      // consolidation has settled, the next full render will settle it.
      void activeMs
      void threshold
    },

    /**
     * Record that a full snapshot was actually rendered for this agent.
     * Updates the lastFullAt baseline and the delivered phase.
     */
    noteFull(agent) {
      const { windowMs, activeMs, threshold } = settings()
      const state = stateOf(agent)
      const stamp = now()
      state.lastFullAt = stamp
      state.phase = isActive(state, stamp, windowMs, activeMs, threshold) ? 'on' : 'off'
    },

    /**
     * Resolve the injection mode for one rendering step. Deterministic for a
     * given state and clock: repeated calls without a noteFull return the same
     * mode (no event is consumed by rendering).
     * @returns {'off'|'enter'|'hold'|'exit'|'pass'}
     */
    modeOf(agent) {
      const { enabled, windowMs, activeMs, threshold, maxHoldMs } = settings()
      const state = stateOf(agent)
      if (!enabled) {
        state.phase = 'off'
        return 'off'
      }
      const stamp = now()
      const active = isActive(state, stamp, windowMs, activeMs, threshold)
      if (active) {
        if (state.phase !== 'on') return 'enter'
        if (stamp - state.lastFullAt >= maxHoldMs) return 'pass'
        return 'hold'
      }
      return state.phase === 'on' ? 'exit' : 'off'
    },

    /** Test hook: forget one agent's window. */
    reset(agent) {
      states.delete(idOf(agent))
    },
  }
}
