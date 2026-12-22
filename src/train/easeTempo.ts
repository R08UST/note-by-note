/** Missing the same item this many times in a row at one tempo is the cue to offer a slower one. */
export const EASE_AFTER = 3
/** The offered tempo, as a share of the one that keeps failing. */
const EASE_FACTOR = 0.85
/** The slowest tempo the drill sliders reach. */
const MIN_BPM = 40
/** How much each clean take climbs on the way back up. */
const CLIMB_BPM = 5

export interface EaseState {
  item: string
  bpm: number
  /** Takes missed in a row on `item` at `bpm`. */
  misses: number
  /** The tempo that was left behind, while the player is still below it. */
  from: number | null
  /** The tempo this module last chose. A different one means the player moved the slider. */
  chosen: number | null
}

export const EASE_START: EaseState = { item: '', bpm: 0, misses: 0, from: null, chosen: null }

export interface EaseStep {
  state: EaseState
  /** A slower tempo worth offering now, or null. */
  offer: number | null
  /** The tempo to move to after a clean take on the way back up, or null to leave it alone. */
  next: number | null
}

/** Take one finished drill into account. */
export function noteTry(state: EaseState, take: { item: string; bpm: number; clean: boolean }): EaseStep {
  const climbing = state.from != null && state.chosen === take.bpm && take.bpm < state.from
  const from = climbing ? state.from : null
  const chosen = climbing ? state.chosen : null
  if (take.clean) {
    if (from == null) return { state: EASE_START, offer: null, next: null }
    const next = Math.min(from, take.bpm + CLIMB_BPM)
    return { state: next < from ? { ...EASE_START, from, chosen: next } : EASE_START, offer: null, next }
  }
  const misses = state.item === take.item && state.bpm === take.bpm ? state.misses + 1 : 1
  const slower = Math.max(MIN_BPM, Math.round(take.bpm * EASE_FACTOR))
  return {
    state: { item: take.item, bpm: take.bpm, misses, from, chosen },
    offer: misses >= EASE_AFTER && slower < take.bpm ? slower : null,
    next: null,
  }
}

/** The player took the slower tempo. The first tempo left behind stays the goal, however many steps down it takes. */
export function acceptEase(state: EaseState, bpm: number): EaseState {
  return { ...state, misses: 0, from: state.from ?? state.bpm, chosen: bpm }
}
