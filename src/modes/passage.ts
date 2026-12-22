import type { ScoreNote } from '../judge/types'
import type { BeatSpan, MeasureRange, Onset } from './span'

/**
 * The bars being practised. It is kept apart from the start point: moving the start
 * inside a passage, or listening to the demo, never changes which bars are practised.
 */
export interface Passage extends MeasureRange, BeatSpan {}

const EPS = 1e-3

/** The whole piece, first onset to last. */
export function wholePassage(groups: readonly Onset[]): Passage {
  const first = groups[0]
  const last = groups[groups.length - 1]
  return { start: first?.measure ?? 1, end: last?.measure ?? 1, startBeat: first?.beat ?? 0, endBeat: last?.beat ?? 0 }
}

/** Bars start–end, read from the notes of both hands so a hand switch keeps every note of them. Null when they hold no note. */
export function barsPassage(groups: readonly Onset[], start: number, end: number): Passage | null {
  const from = groups.find((group) => group.measure >= start)
  const to = groups.findLast((group) => group.measure <= end)
  if (!from || !to || to.beat < from.beat) return null
  return { start, end, startBeat: from.beat, endBeat: to.beat }
}

/** The passage between two onsets, in either order, for a selection that starts or ends inside a bar. */
export function beatsPassage(groups: readonly Onset[], a: number, b: number): Passage | null {
  const low = Math.min(a, b)
  const high = Math.max(a, b)
  const inside = groups.filter((group) => group.beat >= low - EPS && group.beat <= high + EPS)
  return inside.length === 0 ? null : wholePassage(inside)
}

export function isWhole(passage: BeatSpan, groups: readonly Onset[]): boolean {
  const whole = wholePassage(groups)
  return passage.startBeat <= whole.startBeat + EPS && passage.endBeat >= whole.endBeat - EPS
}

export function inPassage(passage: BeatSpan, beat: number): boolean {
  return beat >= passage.startBeat - EPS && beat <= passage.endBeat + EPS
}

/**
 * Where a run starts: the chosen start point, or the first note the playing hand has in
 * the passage. `groups` are the onsets of that hand.
 */
export function entryBeat(passage: BeatSpan, cursor: number | null, groups: readonly Onset[]): number {
  if (cursor != null && inPassage(passage, cursor)) return cursor
  return groups.find((group) => inPassage(passage, group.beat))?.beat ?? passage.startBeat
}

/** Where the sound of a passage ends: at the next onset after it, or when the last note of the piece dies away. */
export function soundingEnd(notes: readonly ScoreNote[], endBeat: number): number {
  let next = Number.POSITIVE_INFINITY
  let ring = endBeat
  for (const note of notes) {
    if (note.beat > endBeat + EPS) next = Math.min(next, note.beat)
    else ring = Math.max(ring, note.beat + note.duration)
  }
  // Just short of the next onset, so that note is not played.
  return Number.isFinite(next) ? next - 0.02 : ring
}

/** Bars start–end with `pad` bars of run-up and follow-through, inside the piece. */
export function widenBars(start: number, end: number, first: number, last: number, pad = 1): MeasureRange {
  return { start: Math.max(first, start - pad), end: Math.min(last, end + pad) }
}

/** What is being practised, in words, for the chip beside the start button. */
export function passageText(options: { whole: boolean; start: number; end: number; loop: boolean; loopLimit?: number; from: { measure: number; midBar: boolean } | null }): string {
  const { whole, start, end, loop, loopLimit = 0, from } = options
  const bars = whole ? '整首' : start === end ? `第 ${start} 小节` : `第 ${start}–${end} 小节`
  const entry = from ? `，从第 ${from.measure} 小节${from.midBar ? '中间' : ''}起` : ''
  const times = loop && loopLimit > 0 ? ` ${loopLimit} 遍` : ''
  return `${loop ? '循环' : '练'} ${bars}${times}${entry}`
}

/** Put back what a drill changed, except settings the player has changed again since. */
export function undoSetup<T extends object>(current: T, before: T, applied: T): T {
  const next = { ...current }
  for (const key of Object.keys(before) as (keyof T)[]) if (current[key] === applied[key]) next[key] = before[key]
  return next
}
