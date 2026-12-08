import type { PlayedEvent } from '../judge/types'

export interface RecordedTake {
  events: readonly PlayedEvent[]
  pedal: readonly { timeMs: number; down: boolean }[]
  /** Anchors mapping take-clock ms to score beat so the cursor follows the player's timing. */
  beats: readonly { timeMs: number; beat: number }[]
  startBeat: number
}

export interface ReplayNote {
  pitch: number
  startMs: number
  endMs: number
  velocity: number
}

export interface ReplayPedal {
  timeMs: number
  down: boolean
}

export interface CompiledReplay {
  notes: ReplayNote[]
  pedals: ReplayPedal[]
  beats: { timeMs: number; beat: number }[]
  startBeat: number
  durationMs: number
}

const DEFAULT_HOLD_MS = 350
const MIN_HOLD_MS = 40
const MAX_HOLD_MS = 8000
const TAIL_MS = 350

/**
 * Turns a recorded take's raw note-on/off, pedal and beat anchors into a 0-based
 * millisecond timeline ready for the sampled piano engine.
 */
export function compileReplay(take: RecordedTake): CompiledReplay {
  const ordered = [...take.events].sort((a, b) => a.timeMs - b.timeMs)
  const firstOn = ordered.find((event) => event.type === 'on')
  if (!firstOn) {
    return { notes: [], pedals: [], beats: [], startBeat: take.startBeat, durationMs: 0 }
  }
  const originMs = firstOn.timeMs

  const active = new Map<number, ReplayNote>()
  const notes: ReplayNote[] = []
  for (const event of ordered) {
    const t = event.timeMs - originMs
    if (event.type === 'on') {
      const prev = active.get(event.pitch)
      if (prev) {
        prev.endMs = Math.max(prev.startMs + MIN_HOLD_MS, Math.min(prev.startMs + MAX_HOLD_MS, t))
        active.delete(event.pitch)
      }
      const note: ReplayNote = {
        pitch: event.pitch,
        startMs: Math.max(0, t),
        endMs: Math.max(0, t) + DEFAULT_HOLD_MS,
        velocity: Math.min(127, Math.max(1, Math.round(event.velocity || 80))),
      }
      notes.push(note)
      active.set(event.pitch, note)
    } else {
      const held = active.get(event.pitch)
      if (held && t >= held.startMs) {
        held.endMs = Math.max(held.startMs + MIN_HOLD_MS, Math.min(held.startMs + MAX_HOLD_MS, t))
        active.delete(event.pitch)
      }
    }
  }
  notes.sort((a, b) => a.startMs - b.startMs || a.pitch - b.pitch)

  const lastNoteEnd = notes.reduce((max, note) => Math.max(max, note.endMs), 0)
  const durationMs = lastNoteEnd + TAIL_MS

  const sortedPedal = [...take.pedal].sort((a, b) => a.timeMs - b.timeMs)
  const pedals: ReplayPedal[] = []
  let downBeforeStart = false
  for (const entry of sortedPedal) {
    const t = entry.timeMs - originMs
    if (t <= 0) {
      downBeforeStart = entry.down
    } else if (t <= durationMs) {
      if (downBeforeStart && pedals.length === 0) {
        pedals.push({ timeMs: 0, down: true })
        downBeforeStart = false
      }
      pedals.push({ timeMs: t, down: entry.down })
    }
  }
  if (downBeforeStart) pedals.push({ timeMs: 0, down: true })
  if (pedals.at(-1)?.down) pedals.push({ timeMs: durationMs, down: false })

  const beats = take.beats
    .map((anchor) => ({ timeMs: Math.max(0, anchor.timeMs - originMs), beat: anchor.beat }))
    .sort((a, b) => a.timeMs - b.timeMs)

  return { notes, pedals, beats, startBeat: take.startBeat, durationMs }
}

/** Beat the score cursor should stand on at `elapsedMs` of the replay. */
export function beatAtReplayMs(replay: CompiledReplay, elapsedMs: number): number {
  let current = replay.startBeat
  for (const anchor of replay.beats) {
    if (anchor.timeMs <= elapsedMs + 1e-3) current = anchor.beat
    else break
  }
  return current
}

/** Pitches currently held down at `elapsedMs` of the replay. */
export function pitchesAtReplayMs(replay: CompiledReplay, elapsedMs: number): number[] {
  const result: number[] = []
  for (const note of replay.notes) {
    if (note.startMs <= elapsedMs && elapsedMs < note.endMs) result.push(note.pitch)
  }
  return result
}

const SLICE_LEAD_MS = 180
const SLICE_BOUNDARY_GAP_MS = 20

/**
 * Extracts the portion of a compiled replay covering `[startBeat, endBeat]` so the
 * player can listen back to a single weak bar without replaying the whole take.
 */
export function sliceReplay(replay: CompiledReplay, startBeat: number, endBeat: number): CompiledReplay {
  const low = Math.min(startBeat, endBeat)
  const high = Math.max(startBeat, endBeat)
  const inside = replay.beats.filter((anchor) => anchor.beat >= low - 1e-3 && anchor.beat <= high + 1e-3)
  if (inside.length === 0) {
    return { notes: [], pedals: [], beats: [], startBeat: low, durationMs: 0 }
  }
  const firstMs = inside[0]!.timeMs
  const lastMs = inside[inside.length - 1]!.timeMs

  let prevMs: number | null = null
  let nextMs: number | null = null
  for (const anchor of replay.beats) {
    if (anchor.beat < low - 1e-3 && anchor.timeMs < firstMs - SLICE_BOUNDARY_GAP_MS) {
      prevMs = anchor.timeMs
    } else if (anchor.beat > high + 1e-3 && anchor.timeMs > lastMs + SLICE_BOUNDARY_GAP_MS && nextMs == null) {
      nextMs = anchor.timeMs
    }
  }

  let windowStart = Math.max(0, firstMs - SLICE_LEAD_MS)
  if (prevMs != null) windowStart = Math.max(windowStart, prevMs + SLICE_BOUNDARY_GAP_MS)
  const windowEnd = nextMs != null ? Math.max(lastMs + 150, nextMs - SLICE_BOUNDARY_GAP_MS) : replay.durationMs

  const rawNotes = replay.notes.filter((note) => note.startMs >= windowStart && note.startMs <= windowEnd)
  if (rawNotes.length === 0) {
    return { notes: [], pedals: [], beats: [], startBeat: low, durationMs: 0 }
  }
  const originMs = rawNotes[0]!.startMs
  const maxEndMs = Math.max(windowEnd - originMs, 0) + TAIL_MS
  const notes: ReplayNote[] = rawNotes.map((note) => ({
    ...note,
    startMs: Math.max(0, note.startMs - originMs),
    endMs: Math.min(maxEndMs, Math.max(note.startMs - originMs + MIN_HOLD_MS, note.endMs - originMs)),
  }))
  const durationMs = notes.reduce((max, note) => Math.max(max, note.endMs), 0) + TAIL_MS

  const pedals: ReplayPedal[] = []
  let downAtStart = false
  for (const entry of replay.pedals) {
    const t = entry.timeMs - originMs
    if (t <= 0) {
      downAtStart = entry.down
    } else if (t <= durationMs) {
      if (downAtStart && pedals.length === 0) {
        pedals.push({ timeMs: 0, down: true })
        downAtStart = false
      }
      pedals.push({ timeMs: t, down: entry.down })
    }
  }
  if (downAtStart) pedals.push({ timeMs: 0, down: true })
  if (pedals.at(-1)?.down) pedals.push({ timeMs: durationMs, down: false })

  const beats = inside.map((anchor) => ({
    timeMs: Math.max(0, anchor.timeMs - originMs),
    beat: anchor.beat,
  }))

  return { notes, pedals, beats, startBeat: inside[0]!.beat, durationMs }
}
