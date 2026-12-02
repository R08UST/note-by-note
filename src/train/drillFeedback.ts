import { isOnTime } from '../judge/judge'
import type { Judgement, ScoreNote } from '../judge/types'
import { quarterBeatsPerMeasure, type TimeSignature } from '../score/parseMusicXml'
import { noteName } from '../score/pitch'

export interface DrillBeatState {
  phase: 'countin' | 'playing'
  /** 1-based beat inside the current measure. */
  beat: number
  /** Whole quarter-note clicks per measure, matching the metronome. */
  beatsPerBar: number
  /** 1-based measure number inside the current phase. */
  bar: number
  /** Number of count-in measures before beat 0. */
  countInBars: number
  /** 1-based count-in beat across all count-in measures. */
  countBeat: number
  /** Total count-in beats before beat 0. */
  countTotal: number
}

export interface SightFeedbackSummary {
  hits: number
  expected: number
  wrongs: number
  misses: number
  extras: number
  offTime: number
  /** Plain Chinese timing advice when the take had timing issues, or null when steady. */
  timingTip: string | null
  /** Short list of wrong or missed notes with measure numbers. */
  mistakes: string[]
  /** Extra nudge when the player could barely keep up in strict mode. */
  paceTip: string | null
}

/**
 * Decide whether a key press in strict mode falls inside or after the first note's
 * early window. Keys pressed earlier in the count-in are ignored, while an early
 * entrance on beat 1 is still handed to the judge instead of being dropped.
 */
export function acceptStrictTime(
  timeMs: number,
  firstNoteMs: number,
  earlyMs: number,
  latencyOffsetMs: number,
): boolean {
  return timeMs - latencyOffsetMs >= firstNoteMs - earlyMs
}

/**
 * Continuous practice only auto-advances when the take passed. Failed takes stay on
 * the current exercise so the player can review mistakes or retry before moving on.
 */
export function shouldAutoAdvance(continuous: boolean, clean: boolean): boolean {
  return continuous && clean
}

/**
 * Count-in bars for sight-reading. Short bars like 2/4 get two bars (four beats)
 * so the player hears a steady pulse before entering.
 */
export function sightCountInBars(time: TimeSignature, extraBar = false): number {
  const base = quarterBeatsPerMeasure(time) <= 2 ? 2 : 1
  return extraBar ? Math.max(2, base) : base
}

/**
 * Visual beat pulse for both count-in and playing phases of a strict drill.
 * Beats advance on the same quarter-note grid as the metronome click.
 */
export function drillBeatState(
  scoreMs: number,
  bpm: number,
  barBeats: number,
  countInBars: number,
): DrillBeatState {
  const beatsPerBar = Math.max(1, Math.round(barBeats))
  const bars = Math.max(1, Math.round(countInBars))
  const countTotal = beatsPerBar * bars
  const beatMs = 60_000 / bpm
  if (scoreMs < 0) {
    const elapsedBeats = Math.max(0, Math.floor((scoreMs + countTotal * beatMs) / beatMs))
    const clamped = Math.min(countTotal - 1, elapsedBeats)
    return {
      phase: 'countin',
      beat: (clamped % beatsPerBar) + 1,
      beatsPerBar,
      bar: Math.floor(clamped / beatsPerBar) + 1,
      countInBars: bars,
      countBeat: clamped + 1,
      countTotal,
    }
  }
  const elapsedBeats = Math.max(0, Math.floor(scoreMs / beatMs))
  return {
    phase: 'playing',
    beat: (elapsedBeats % beatsPerBar) + 1,
    beatsPerBar,
    bar: Math.floor(elapsedBeats / beatsPerBar) + 1,
    countInBars: bars,
    countBeat: countTotal,
    countTotal,
  }
}

/** Whether two beat states fall on the same visible beat, to skip redundant UI updates. */
export function sameBeatState(a: DrillBeatState | null, b: DrillBeatState | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.phase === b.phase &&
    a.bar === b.bar &&
    a.beat === b.beat &&
    a.beatsPerBar === b.beatsPerBar &&
    a.countInBars === b.countInBars
  )
}

/** Turn a sight-reading take into counts, timing direction, and concrete wrong/missed notes. */
export function describeSightFeedback(
  notes: readonly ScoreNote[],
  judgements: readonly Judgement[],
  perfectMs: number,
  scoredTiming: boolean,
  maxMistakes = 4,
): SightFeedbackSummary {
  const required = notes.filter((note) => !note.optional)
  const byId = new Map(required.map((note) => [note.id, note]))
  const hits = judgements.filter((item) => item.result === 'hit' && (!item.noteId || byId.has(item.noteId)))
  const wrongs = judgements.filter((item) => item.result === 'wrong')
  const misses = judgements.filter((item) => item.result === 'miss')
  const extras = judgements.filter((item) => item.result === 'extra')
  const offsets = hits
    .map((item) => item.offsetMs)
    .filter((offset): offset is number => typeof offset === 'number')
  const offTime = offsets.filter((offset) => !isOnTime(offset, perfectMs)).length

  let timingTip: string | null = null
  if (scoredTiming) {
    if (hits.length === 0 && required.length > 0) {
      timingTip = '一个音都没接上。数完预备拍后，跟着第一声强拍进入。'
    } else if (offsets.length > 0) {
      const mean = offsets.reduce((sum, value) => sum + value, 0) / offsets.length
      const spread =
        offsets.length > 1
          ? Math.sqrt(offsets.reduce((sum, value) => sum + (value - mean) ** 2, 0) / offsets.length)
          : 0
      if (Math.abs(mean) > perfectMs * 0.55) {
        timingTip =
          mean > 0
            ? `整体偏晚约 ${Math.round(mean)} 毫秒，可以早一点下键。`
            : `整体偏早约 ${Math.round(-mean)} 毫秒，等拍点到再按。`
      } else if (spread > perfectMs * 0.65) {
        timingTip = `节奏忽早忽晚（波动约 ${Math.round(spread)} 毫秒），放慢一点求稳。`
      }
    }
  }

  const mistakes: string[] = []
  for (const item of judgements) {
    if (mistakes.length >= maxMistakes) break
    if (item.result === 'wrong') {
      const expected = item.noteId ? byId.get(item.noteId) : undefined
      if (expected) {
        mistakes.push(`第 ${expected.measure} 小节：弹成 ${noteName(item.pitch)}（应弹 ${noteName(expected.pitch)}）`)
      } else {
        mistakes.push(`错音 ${noteName(item.pitch)}`)
      }
    } else if (item.result === 'miss') {
      const expected = item.noteId ? byId.get(item.noteId) : undefined
      if (expected) {
        mistakes.push(`第 ${expected.measure} 小节：漏了 ${noteName(expected.pitch)}`)
      } else {
        mistakes.push(`漏了 ${noteName(item.pitch)}`)
      }
    }
  }

  const accuracy = required.length === 0 ? 1 : hits.length / required.length
  const onTimeRate = required.length === 0 ? 1 : (offsets.length - offTime) / required.length
  const paceTip =
    scoredTiming && required.length > 0 && (accuracy < 0.7 || onTimeRate < 0.6)
      ? '跟不上时可以把速度调慢，或先切到「等我」认一遍音再跟拍。'
      : null

  return {
    hits: hits.length,
    expected: required.length,
    wrongs: wrongs.length,
    misses: misses.length,
    extras: extras.length,
    offTime,
    timingTip,
    mistakes,
    paceTip,
  }
}
