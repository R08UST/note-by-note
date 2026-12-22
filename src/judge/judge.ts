import {
  BEGINNER_TOLERANCE,
  type JudgeOptions,
  type Judgement,
  type PlayedEvent,
  type ScoreNote,
} from './types'

export interface NoteWindow {
  note: ScoreNote
  expectedMs: number
  earlyMs: number
  lateMs: number
}

export interface ResolvedJudgeOptions {
  bpm: number
  earlyMs: number
  lateMs: number
  chordSpreadMs: number
  neighborFraction: number
  latencyOffsetMs: number
}

/**
 * Narrowest a window may become once a close neighbour shrinks it. A window under
 * this is smaller than the jitter of a real key press and of the MIDI timestamp,
 * so a correctly played short note would be scored a miss for being short. Windows
 * may overlap at this width; the judge resolves that in time order, earliest first.
 */
export const MIN_WINDOW_MS = 60

export function resolveJudgeOptions(options: JudgeOptions): ResolvedJudgeOptions {
  if (!(options.bpm > 0)) throw new Error('BPM must be greater than zero')
  return {
    bpm: options.bpm,
    earlyMs: options.earlyMs ?? BEGINNER_TOLERANCE.earlyMs,
    lateMs: options.lateMs ?? BEGINNER_TOLERANCE.lateMs,
    chordSpreadMs: options.chordSpreadMs ?? BEGINNER_TOLERANCE.chordSpreadMs,
    neighborFraction: options.neighborFraction ?? BEGINNER_TOLERANCE.neighborFraction,
    latencyOffsetMs: options.latencyOffsetMs ?? 0,
  }
}

export function beatToMs(beat: number, bpm: number): number {
  return (beat * 60_000) / bpm
}

/** The window a neighbour gap allows, never narrower than `MIN_WINDOW_MS`. */
function neighborWindow(fraction: number, gap: number): number {
  return Math.max(MIN_WINDOW_MS, fraction * gap)
}

/**
 * Window around each note: the fixed early/late tolerance, tightened to
 * `neighborFraction` of the gap to the nearest note that is not part of the
 * same chord. Notes within `chordSpreadMs` share an attack and do not shrink
 * each other (so a chord rolled by ~50ms still fits).
 */
export function computeWindows(notes: ScoreNote[], options: JudgeOptions): NoteWindow[] {
  const resolved = resolveJudgeOptions(options)
  const ordered = notes.map((note, index) => ({
    note,
    index,
    expectedMs: beatToMs(note.beat, resolved.bpm),
  }))
  ordered.sort((a, b) => a.expectedMs - b.expectedMs || a.index - b.index)

  return ordered.map((entry, index) => {
    // An optional grace or ornament strike may be left out, so it must never narrow
    // the timing window of a required written note next to it.
    const ignoreOptional = !entry.note.optional
    let prevGap = Number.POSITIVE_INFINITY
    for (let i = index - 1; i >= 0; i--) {
      if (ignoreOptional && ordered[i].note.optional) continue
      const gap = entry.expectedMs - ordered[i].expectedMs
      if (gap > resolved.chordSpreadMs) {
        prevGap = gap
        break
      }
    }
    let nextGap = Number.POSITIVE_INFINITY
    for (let i = index + 1; i < ordered.length; i++) {
      if (ignoreOptional && ordered[i].note.optional) continue
      // A grace note belongs to the beat of its anchor, so the anchor must not clip
      // the grace's late edge when both share a pitch in rhythm mode.
      if (
        entry.note.fromGrace &&
        entry.note.anchorBeat != null &&
        Math.abs(ordered[i].note.beat - entry.note.anchorBeat) <= 1e-3
      ) {
        continue
      }
      const gap = ordered[i].expectedMs - entry.expectedMs
      if (gap > resolved.chordSpreadMs) {
        nextGap = gap
        break
      }
    }
    const earlyMs = Number.isFinite(prevGap)
      ? Math.min(resolved.earlyMs, neighborWindow(resolved.neighborFraction, prevGap))
      : resolved.earlyMs
    const lateMs = Number.isFinite(nextGap)
      ? Math.min(resolved.lateMs, neighborWindow(resolved.neighborFraction, nextGap))
      : resolved.lateMs
    return { note: entry.note, expectedMs: entry.expectedMs, earlyMs, lateMs }
  })
}

interface OpenNote extends NoteWindow {
  /** Accounted for: it can no longer be a miss. */
  matched: boolean
  /** The right key landed on it. A note a wrong key took is matched but not hit. */
  hit: boolean
}

interface OrnamentSpan {
  startMs: number
  endMs: number
  marks: OpenNote[]
}

/**
 * Pure rhythm judge. Feed note-on events in time order, and call `advanceTo`
 * with the score clock to close windows that have passed.
 */
export class Judge {
  private readonly options: ResolvedJudgeOptions
  private readonly open: OpenNote[]
  private readonly _judgements: Judgement[] = []
  /** The latest time judged so far, with the latency removed. */
  private clockMs = Number.NEGATIVE_INFINITY

  constructor(notes: ScoreNote[], options: JudgeOptions) {
    this.options = resolveJudgeOptions(options)
    this.open = computeWindows(notes, options).map((window) => ({ ...window, matched: false, hit: false }))
    // Each ornament or tremolo covers the time from its written note's early edge to
    // its last strike's late edge. A player's trill never sits on the grid it was
    // expanded into, so any of its keys inside that stretch belongs to the ornament.
    const byId = new Map(this.open.map((note) => [note.note.id, note]))
    const spans = new Map<string, OrnamentSpan>()
    for (const note of this.open) {
      if (!note.note.optional || note.note.fromGrace) continue
      const sourceId = note.note.id.split('~m')[0]
      const source = byId.get(sourceId)
      let span = spans.get(sourceId)
      if (!span) {
        const startMs = source ? source.expectedMs - source.earlyMs : note.expectedMs - note.earlyMs
        span = { startMs, endMs: startMs, marks: [] }
        spans.set(sourceId, span)
      }
      span.startMs = Math.min(span.startMs, note.expectedMs - note.earlyMs)
      span.endMs = Math.max(span.endMs, note.expectedMs + note.lateMs)
      span.marks.push(note)
    }
    this.ornaments = [...spans.values()]
  }

  private readonly ornaments: OrnamentSpan[]

  /** The ornament strikes of this pitch whose ornament is sounding at `timeMs`. */
  private ornamentKeys(pitch: number, timeMs: number): OpenNote[] {
    return this.ornaments
      .filter((span) => timeMs >= span.startMs && timeMs <= span.endMs)
      .flatMap((span) => span.marks.filter((mark) => mark.note.pitch === pitch))
  }

  get judgements(): readonly Judgement[] {
    return this._judgements
  }

  /** Notes still waiting, at the earliest remaining attack (a chord stays together). */
  upcoming(): ScoreNote[] {
    const pending = this.open.filter((note) => !note.matched && !note.note.optional)
    if (pending.length === 0) return []
    const onset = pending[0].expectedMs
    return pending
      .filter((note) => note.expectedMs - onset <= this.options.chordSpreadMs)
      .map((note) => note.note)
  }

  /**
   * Finished once every required strike is accounted for. An optional one may remain. A note a wrong
   * key took stays open until its window ends, so the last note can be corrected like any other.
   */
  done(): boolean {
    return this.open.every(
      (note) => note.note.optional || note.hit || (note.matched && note.expectedMs + note.lateMs < this.clockMs),
    )
  }

  push(event: PlayedEvent): Judgement[] {
    if (event.type !== 'on') return []
    const timeMs = event.timeMs - this.options.latencyOffsetMs
    const produced = this.closeBefore(timeMs)

    const inWindow = this.open.filter(
      (note) =>
        !note.hit &&
        timeMs >= note.expectedMs - note.earlyMs &&
        timeMs <= note.expectedMs + note.lateMs,
    )
    // A note a wrong key already took can still be hit while its window is open,
    // so one slip inside a chord costs one wrong, not a wrong for every tone after it.
    const samePitch = inWindow.filter((note) => note.note.pitch === event.pitch)
    const waiting = inWindow.filter((note) => !note.matched)
    if (samePitch.length > 0) {
      // Required written notes take priority over optional marks of the same pitch, so
      // skipping a grace or ornament can never steal the written note and turn it into a miss.
      const hit = samePitch.find((note) => !note.note.optional) ?? samePitch[0]
      hit.matched = true
      hit.hit = true
      produced.push({
        noteId: hit.note.id,
        pitch: event.pitch,
        result: 'hit',
        offsetMs: timeMs - hit.expectedMs,
      })
    } else if (this.ornamentKeys(event.pitch, timeMs).length > 0) {
      // A trill key off the expanded grid, or one more alternation than it was
      // expanded into. It is credited once per strike and never a wrong. Its offset
      // from a made-up grid says nothing about timing, so it carries none.
      const mark = this.ornamentKeys(event.pitch, timeMs).find((note) => !note.hit)
      if (mark) {
        mark.matched = true
        mark.hit = true
        produced.push({ noteId: mark.note.id, pitch: event.pitch, result: 'hit' })
      }
    } else if (waiting.length > 0) {
      const wrong = waiting[0]
      wrong.matched = true
      produced.push({
        noteId: wrong.note.id,
        pitch: event.pitch,
        result: 'wrong',
        offsetMs: timeMs - wrong.expectedMs,
      })
    } else {
      produced.push({ pitch: event.pitch, result: 'extra' })
    }

    this._judgements.push(...produced)
    return produced
  }

  /**
   * Mark every still-open note whose late window ended before `timeMs` as a miss. `timeMs` is the same
   * clock the keys are stamped on, so the latency comes off here too. Otherwise a window would close
   * that much early, and a last note played slightly late would end the take as a miss.
   */
  advanceTo(timeMs: number): Judgement[] {
    const produced = this.closeBefore(timeMs - this.options.latencyOffsetMs)
    this._judgements.push(...produced)
    return produced
  }

  private closeBefore(timeMs: number): Judgement[] {
    this.clockMs = Math.max(this.clockMs, timeMs)
    const produced: Judgement[] = []
    for (const note of this.open) {
      if (note.matched) continue
      // A strike a printed mark adds is never a miss: leaving it out is a valid
      // reading of the sheet, so its window simply lapses.
      if (note.note.optional && note.expectedMs + note.lateMs < timeMs) {
        note.matched = true
        continue
      }
      if (note.expectedMs + note.lateMs < timeMs) {
        note.matched = true
        produced.push({ noteId: note.note.id, pitch: note.note.pitch, result: 'miss' })
      }
    }
    return produced
  }
}

export function isOnTime(offsetMs: number, perfectMs: number = BEGINNER_TOLERANCE.perfectMs): boolean {
  return Math.abs(offsetMs) <= perfectMs
}
