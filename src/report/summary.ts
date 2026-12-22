import { isOnTime } from '../judge/judge'
import { BEGINNER_TOLERANCE, type Hand, type Judgement, type ScoreNote } from '../judge/types'
import type { RunDiagnosis } from './diagnose'
import type { ExpressionReport } from './expression'
import type { FreeTempoReport } from './freeTempo'

export interface MeasureReport {
  measure: number
  expected: number
  errors: number
  /** Written notes in the bar that were hit, missed, or played wrong. Absent on runs saved before it existed. */
  played?: number
  /** Errors on left-hand notes. A wrong key goes to the hand whose notes here are nearest in pitch. */
  left?: number
  /** Errors on right-hand notes. */
  right?: number
  /** Timed hits here outside the perfect window (rhythm mode). */
  offTime?: number
  /** Mean signed offset of the timed hits here, in ms. Null without timed hits. */
  meanOffsetMs?: number | null
}

export type MeasureTone = 'unplayed' | 'clean' | 'some' | 'many'

/**
 * How a bar went. A bar the player never reached is 'unplayed', not clean:
 * a run stopped in bar 1 must not paint bars 2 to 11 green.
 */
export function measureTone(report: MeasureReport, stalls = 0): MeasureTone {
  const reached = report.played === undefined || report.played > 0 || report.errors > 0 || stalls > 0
  if (!reached) return 'unplayed'
  if (report.expected <= 0 || report.errors <= 0) return stalls > 0 ? 'some' : 'clean'
  return report.errors / report.expected < 0.34 ? 'some' : 'many'
}

/** How far a run got: bars reached out of all bars, and the last bar reached. */
export function measureReach(reports: readonly MeasureReport[]): { reached: number; total: number; last: number | null } {
  const reachedBars = reports.filter((report) => measureTone(report) !== 'unplayed')
  return { reached: reachedBars.length, total: reports.length, last: reachedBars.at(-1)?.measure ?? null }
}

/** Bars played through without an error, out of the bars reached. */
export function cleanBars(reports: readonly { errors: number; played?: number }[]): { clean: number; reached: number } {
  const reached = reports.filter((row) => row.played === undefined || row.played > 0 || row.errors > 0)
  return { clean: reached.filter((row) => row.errors === 0).length, reached: reached.length }
}

/**
 * Whether a loop pass was good enough to move on. Waiting for each note forgives everything, so there
 * the hit rate stays above 90% even in a pass full of stops. Those passes count slips and hesitations
 * instead, and may have one for every four bars. ponytail: the allowance is a teaching guess.
 */
export function isCleanPass(summary: RunSummary): boolean {
  const pace = summary.freeTempo ?? summary.flow
  if (!pace) return summary.hitRate >= 0.9
  const allowed = Math.max(1, Math.floor(summary.errorsPerMeasure.length / 4))
  return summary.wrongs + summary.misses + pace.stalls <= allowed
}

/** Clean passes in a row that show a passage is learned rather than lucky once. */
export const STEADY_PASSES = 3

/** What the passes of a loop say about going on. Null while there is nothing to tell. */
export function loopAdvice(passes: readonly RunSummary[]): string | null {
  const clean = passes.map(isCleanPass)
  const streak = clean.length - 1 - clean.lastIndexOf(false)
  if (streak >= STEADY_PASSES) return `连着 ${streak} 遍都干净，这一段稳了，可以往后接，或者换「自由拍」连起来弹。`
  if (clean.length > STEADY_PASSES && clean.includes(true)) {
    return `${clean.length} 遍里 ${clean.filter(Boolean).length} 遍干净，还不稳。放慢一点，先连着弹干净 ${STEADY_PASSES} 遍再往后走。`
  }
  return null
}

export interface BeatBucketSummary {
  expected: number
  judged: number
  hits: number
  misses: number
  perfects: number
  timedHits: number
  meanOffsetMs: number | null
  timingSpreadMs: number | null
}

/** On-beat (integer quarter beat) vs off-beat (subdivision) timing breakdown for timed runs. */
export interface BeatBreakdown {
  onBeat: BeatBucketSummary
  offBeat: BeatBucketSummary
}

/** True when a note sits on an integer quarter-note beat rather than a subdivision. */
export function isOnBeat(beat: number): boolean {
  return Math.abs(beat - Math.round(beat)) < 1e-3
}

export interface RunSummary {
  expected: number
  judged: number
  hits: number
  wrongs: number
  misses: number
  extras: number
  /** Written notes that never received a hit, wrong, or miss (stopped early, or still waiting). */
  unplayed: number
  /** Wrongs that did not consume a written note (wait mode). */
  untiedWrongs: number
  /** Hits divided by every judged key: hits, wrong keys, and misses. */
  hitRate: number
  meanOffsetMs: number | null
  /** Sample standard deviation of hit offsets. Null when timing was not scored. */
  timingSpreadMs: number | null
  perfects: number
  timedHits: number
  errorsPerMeasure: MeasureReport[]
  /** Present on timed runs that reached at least one off-beat / subdivision note. */
  beatBreakdown?: BeatBreakdown
  /** Present when real MIDI velocity or sustain pedal data was recorded. */
  expression?: ExpressionReport
  /** Present on free-tempo runs: inferred self-paced BPM, fluency, and rhythm stability. */
  freeTempo?: FreeTempoReport
  /** Present on wait-mode runs: the same analysis, used only to find where the player hesitated. */
  flow?: FreeTempoReport
  /** Root-cause diagnosis per measure and across the run, plus tailored drill setups. */
  diagnosis?: RunDiagnosis
}

/** ponytail: the nearest written pitch guesses the hand of a stray key; crossed hands can fool it. */
function nearestHand(notes: readonly ScoreNote[], pitch: number): Hand | undefined {
  let best: ScoreNote | undefined
  for (const note of notes) if (!best || Math.abs(note.pitch - pitch) < Math.abs(best.pitch - pitch)) best = note
  return best?.hand
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function sampleSpread(values: number[]): number | null {
  if (values.length === 0) return null
  if (values.length === 1) return 0
  const center = mean(values) ?? 0
  const variance = values.reduce((sum, value) => sum + (value - center) ** 2, 0) / (values.length - 1)
  return Math.sqrt(variance)
}

export function summarize(
  notes: ScoreNote[],
  judgements: readonly Judgement[],
  perfectMs: number = BEGINNER_TOLERANCE.perfectMs,
): RunSummary {
  // A strike a printed mark adds is optional: it is never a miss, and counting it
  // in `expected` would make the hit rate fall when the player simply reads the
  // sheet without the ornament.
  const required = notes.filter((note) => !note.optional)
  const byId = new Map(notes.map((note) => [note.id, note]))
  // A trill counts as the one written note it decorates, so its alternations neither
  // lift the hit rate nor put grid offsets into the timing figures.
  const hits = judgements.filter(
    (item) => item.result === 'hit' && !(item.noteId && byId.get(item.noteId)?.optional && !byId.get(item.noteId)?.fromGrace),
  )
  const wrongs = judgements.filter((item) => item.result === 'wrong')
  const misses = judgements.filter((item) => item.result === 'miss')
  const extras = judgements.filter((item) => item.result === 'extra')
  const judgedIds = new Set<string>()
  for (const item of judgements) {
    if (item.noteId && item.result !== 'extra') judgedIds.add(item.noteId)
  }
  const offsets = hits
    .map((item) => item.offsetMs)
    .filter((offset): offset is number => typeof offset === 'number')

  const measures = [...new Set(notes.map((note) => note.measure))].sort((a, b) => a - b)
  const errorsPerMeasure = measures.map((measure): MeasureReport => {
    const here = required.filter((note) => note.measure === measure)
    const errorItems = judgements.filter((item) => {
      if (item.result !== 'wrong' && item.result !== 'miss') return false
      const at = item.measure ?? (item.noteId ? byId.get(item.noteId)?.measure : undefined)
      return at === measure
    })
    let left = 0
    let right = 0
    for (const item of errorItems) {
      const meantId = item.noteId ?? item.wantedId
      const hand = (meantId ? byId.get(meantId)?.hand : undefined) ?? nearestHand(here, item.pitch)
      if (hand === 'L') left += 1
      else if (hand === 'R') right += 1
    }
    const played = here.filter((note) => judgedIds.has(note.id)).length
    const timed: number[] = []
    for (const item of hits) {
      if (typeof item.offsetMs === 'number' && item.noteId && byId.get(item.noteId)?.measure === measure) timed.push(item.offsetMs)
    }
    return {
      measure,
      expected: here.length,
      errors: errorItems.length,
      played,
      left,
      right,
      offTime: timed.filter((offset) => !isOnTime(offset, perfectMs)).length,
      meanOffsetMs: mean(timed),
    }
  })

  const bucketOf = (onBeat: boolean): BeatBucketSummary => {
    const bucketNotes = required.filter((note) => isOnBeat(note.beat) === onBeat)
    const bucketIds = new Set(bucketNotes.map((note) => note.id))
    const bucketHits = hits.filter((item) => item.noteId != null && bucketIds.has(item.noteId))
    const bucketMisses = misses.filter((item) => item.noteId != null && bucketIds.has(item.noteId))
    const bucketOffsets = bucketHits
      .map((item) => item.offsetMs)
      .filter((offset): offset is number => typeof offset === 'number')
    return {
      expected: bucketNotes.length,
      judged: bucketNotes.filter((note) => judgedIds.has(note.id)).length,
      hits: bucketHits.length,
      misses: bucketMisses.length,
      perfects: bucketOffsets.filter((offset) => isOnTime(offset, perfectMs)).length,
      timedHits: bucketOffsets.length,
      meanOffsetMs: mean(bucketOffsets),
      timingSpreadMs: sampleSpread(bucketOffsets),
    }
  }
  const onBeatBucket = bucketOf(true)
  const offBeatBucket = bucketOf(false)
  const beatBreakdown =
    offBeatBucket.judged > 0 && (offsets.length > 0 || misses.length > 0)
      ? { onBeat: onBeatBucket, offBeat: offBeatBucket }
      : undefined

  // Every wrong key counts against the rate. A wait-mode wrong takes no written
  // note, and a rhythm-mode slip can be followed by the right key, so dividing by
  // notes alone would score a run full of wrong keys as perfect.
  const attempts = hits.length + wrongs.length + misses.length
  return {
    expected: required.length,
    judged: judgedIds.size,
    hits: hits.length,
    wrongs: wrongs.length,
    misses: misses.length,
    extras: extras.length,
    unplayed: required.filter((note) => !judgedIds.has(note.id)).length,
    untiedWrongs: wrongs.filter((item) => !item.noteId).length,
    hitRate: attempts === 0 ? 0 : hits.length / attempts,
    meanOffsetMs: mean(offsets),
    timingSpreadMs: sampleSpread(offsets),
    perfects: offsets.filter((offset) => isOnTime(offset, perfectMs)).length,
    timedHits: offsets.length,
    errorsPerMeasure,
    ...(beatBreakdown && { beatBreakdown }),
  }
}
