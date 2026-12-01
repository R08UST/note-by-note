import type { ScoreNote } from '../judge/types'

export interface MeasureRange {
  start: number
  end: number
}

export function clampRange(start: number, end: number, lastMeasure: number): MeasureRange {
  const last = Math.max(1, lastMeasure)
  const low = Math.min(Math.max(1, start), Math.max(1, end))
  const high = Math.max(low, Math.min(last, Math.max(start, end)))
  return { start: low, end: high }
}

export function notesInRange(notes: readonly ScoreNote[], range: MeasureRange): ScoreNote[] {
  return notes.filter((note) => note.measure >= range.start && note.measure <= range.end)
}

/** Downbeat of the first selected measure, in quarter-note beats. */
export function rangeOriginBeat(notes: readonly ScoreNote[], range: MeasureRange, beatsPerMeasure: number): number {
  const inStart = notes.filter((note) => note.measure === range.start)
  if (inStart.length > 0) return Math.min(...inStart.map((note) => note.beat))
  return (range.start - 1) * beatsPerMeasure
}

export interface BeatSpan {
  startBeat: number
  endBeat: number
}

/** Notes whose onset is inside the span, inclusive. A chord shares one beat. */
export function notesInBeats(notes: readonly ScoreNote[], span: BeatSpan): ScoreNote[] {
  const low = Math.min(span.startBeat, span.endBeat)
  const high = Math.max(span.startBeat, span.endBeat)
  return notes.filter((note) => {
    // A grace-note strike is printed before the note it decorates but belongs to
    // that note's passage. When the passage starts on the written note, the grace
    // still has to be played, so count the anchor too.
    const anchor = note.anchorBeat
    return (
      (note.beat >= low - 1e-3 && note.beat <= high + 1e-3) ||
      (anchor != null && anchor >= low - 1e-3 && anchor <= high + 1e-3)
    )
  })
}

/**
 * Where a mid-measure entry sits in the bar.
 * Count-in is still one full bar; playback time 0 is this downbeat, so the note
 * sounds `offset` quarter-beats later, on its written beat.
 */
export function entryClock(startBeat: number, beatsPerMeasure: number): { downbeat: number; offset: number } {
  const per = Math.max(1, beatsPerMeasure)
  const within = ((startBeat % per) + per) % per
  const offset = within < 0.02 ? 0 : within
  return { downbeat: startBeat - offset, offset }
}

export interface Onset {
  beat: number
  measure: number
  ids: string[]
}

/** One step per sounding time. Both hands at that time are the same step. */
export function onsets(notes: readonly ScoreNote[]): Onset[] {
  const sorted = [...notes].sort((a, b) => a.beat - b.beat || a.pitch - b.pitch || a.id.localeCompare(b.id))
  const groups: Onset[] = []
  for (const note of sorted) {
    const last = groups[groups.length - 1]
    if (!last || Math.abs(last.beat - note.beat) > 1e-3) {
      groups.push({ beat: note.beat, measure: note.measure, ids: [note.id] })
    } else {
      last.ids.push(note.id)
    }
  }
  return groups
}

export function neighborOnset(groups: readonly Onset[], beat: number, direction: -1 | 1): Onset | undefined {
  if (groups.length === 0) return undefined
  let index = 0
  for (let i = 0; i < groups.length; i += 1) {
    if (groups[i].beat <= beat + 1e-3) index = i
  }
  return groups[index + direction]
}

export function firstOnsetInMeasure(groups: readonly Onset[], measure: number): Onset | undefined {
  return groups.find((group) => group.measure === measure)
}

export function lastOnsetInMeasure(groups: readonly Onset[], measure: number): Onset | undefined {
  let found: Onset | undefined
  for (const group of groups) if (group.measure === measure) found = group
  return found
}

/** Copy notes so the range begins at beat 0. Ids stay the same. */
export function shiftNotes(notes: readonly ScoreNote[], originBeat: number): ScoreNote[] {
  return notes.map((note) => {
    const shifted: ScoreNote = { ...note, beat: note.beat - originBeat }
    // A grace strike's anchor is an absolute beat too, so it must move with the note.
    if (note.anchorBeat != null) shifted.anchorBeat = note.anchorBeat - originBeat
    return shifted
  })
}

export function neighborMeasure(current: number, direction: -1 | 1, range: MeasureRange): number {
  return Math.min(range.end, Math.max(range.start, current + direction))
}

/** Bars in a phrase. */
// ponytail: fixed four-bar phrases counted from the first full bar; read real phrasing (slurs, cadences) if pieces disagree.
export const PHRASE_BARS = 4

/** First bar of the phrase a bar belongs to. `origin` is the first full bar; a pickup before it joins the first phrase. */
export function phraseStart(measure: number, origin: number): number {
  return origin + Math.floor((Math.max(origin, measure) - origin) / PHRASE_BARS) * PHRASE_BARS
}

/**
 * Widen bars start–end to whole phrases, so a loop starts and stops where the music
 * breathes. `first` and `last` are the piece's bars, `origin` its first full bar.
 */
export function phraseSpan(start: number, end: number, first: number, last: number, origin = first): MeasureRange {
  const low = phraseStart(start, origin)
  return { start: low <= origin ? first : low, end: Math.min(last, phraseStart(end, origin) + PHRASE_BARS - 1) }
}

/**
 * The passage to loop around trouble in bars start–end: their whole phrases, plus the
 * phrase before when the trouble opens a phrase and the phrase after when it closes one,
 * because the way into or out of a phrase is often what goes wrong.
 */
export function phraseAround(start: number, end: number, first: number, last: number, origin = first): MeasureRange {
  const span = phraseSpan(start, end, first, last, origin)
  return {
    start: start === span.start && start > first ? phraseSpan(start - 1, start - 1, first, last, origin).start : span.start,
    end: end === span.end && end < last ? phraseSpan(end + 1, end + 1, first, last, origin).end : span.end,
  }
}

/** The passage after a clean loop: the same start, one more phrase on the end. Null at the end of the piece. */
export function growPassage(start: number, end: number, first: number, last: number, origin = first): MeasureRange | null {
  if (end >= last) return null
  return { start, end: phraseSpan(end + 1, end + 1, first, last, origin).end }
}

/**
 * The first full bar: the bar after the first when the first is a pickup, which is
 * told by the next bar starting before a whole bar of beats has passed.
 */
export function firstFullBar(groups: readonly Onset[], beatsPerBar: number): number {
  const first = groups[0]?.measure ?? 1
  const next = groups.find((group) => group.measure > first)
  return next && next.beat < beatsPerBar - 1e-3 ? next.measure : first
}
