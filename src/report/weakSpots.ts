import type { Hand, Judgement, ScoreNote } from '../judge/types'
import { noteName } from '../score/pitch'
import type { FreeTempoMeasure } from './freeTempo'
import { measureTone, type MeasureReport, type MeasureTone, type RunSummary } from './summary'

export type WeakKind = 'stall' | 'wrong' | 'slow' | 'uneven' | 'timing'

export interface WeakSpot {
  measure: number
  /** The problem that weighs most in this measure. */
  kind: WeakKind
  /** Hand the main problem belongs to. Null when both hands share it or it cannot tell. */
  hand: Hand | null
  /** Short Chinese phrases, most important first. */
  reasons: string[]
  score: number
}

/** A measure this much slower than the run's own tempo counts as slowing down. */
export const SLOW_PCT = 15
/** A measure whose smooth steps deviate this much from the local pulse counts as uneven. */
export const UNEVEN_PCT = 20
/** Timed hits outside the perfect window, per measure, before timing counts as a weak spot. */
export const OFF_TIME_MIN = 2

const HAND_ZH: Record<Hand, string> = { L: '左手', R: '右手' }

interface Part {
  kind: WeakKind
  hand: Hand | null
  score: number
  text: string
}

function errorPart(m: MeasureReport): Part | null {
  if (m.errors <= 0) return null
  const left = m.left ?? 0
  const right = m.right ?? 0
  const hand: Hand | null = left > 0 && right === 0 ? 'L' : right > 0 && left === 0 ? 'R' : null
  const text = hand
    ? `${HAND_ZH[hand]}错 ${m.errors} 个音`
    : left > 0 && right > 0
      ? `错 ${m.errors} 个音（左 ${left} 右 ${right}）`
      : `错 ${m.errors} 个音`
  return { kind: 'wrong', hand, score: m.errors, text }
}

function stallPart(t: FreeTempoMeasure): Part | null {
  if (t.stalls <= 0) return null
  const where = t.pauseBeat != null ? `第 ${t.pauseBeat} 拍前` : ''
  const who = t.pauseHand ? `（${HAND_ZH[t.pauseHand]}）` : ''
  const more = t.stalls > 1 ? `，共卡 ${t.stalls} 次` : ''
  return {
    kind: 'stall',
    hand: t.pauseHand,
    score: t.stalls * 3 + t.pauseMs / 1000,
    text: `${where}${who}停了 ${(t.pauseMs / 1000).toFixed(1)} 秒${more}`,
  }
}

function timingPart(m: MeasureReport): Part | null {
  const off = m.offTime ?? 0
  if (off < OFF_TIME_MIN) return null
  const offset = m.meanOffsetMs ?? 0
  const lean = Math.abs(offset) >= 60 ? `，平均偏${offset > 0 ? '晚' : '早'} ${Math.round(Math.abs(offset))} ms` : ''
  return { kind: 'timing', hand: null, score: off * 0.7, text: `${off} 个音没踩准拍${lean}` }
}

/**
 * Rank the measures that most need practice in any mode. Wrong and missed notes count
 * everywhere; free-tempo runs add stalls, slowing down, and uneven rhythm; wait-mode runs
 * add where the player hesitated; rhythm-mode runs add notes that missed the beat.
 */
/** How each bar went in one run. A weak spot without wrong notes (a stall, slowing down) still shows as yellow. */
export function runTones(summary: RunSummary): Map<number, MeasureTone> {
  const stalls = new Map(summary.freeTempo?.perMeasure.map((item) => [item.measure, item.stalls]) ?? [])
  const weak = new Set(findWeakSpots(summary).map((spot) => spot.measure))
  return new Map(
    summary.errorsPerMeasure.map((report) => {
      const count = stalls.get(report.measure) ?? 0
      return [report.measure, measureTone(report, weak.has(report.measure) ? Math.max(1, count) : count)]
    }),
  )
}

export function findWeakSpots(summary: RunSummary, limit = 5): WeakSpot[] {
  const tempo = summary.freeTempo ?? summary.flow
  const tempoBy = new Map(tempo?.perMeasure.map((item) => [item.measure, item]) ?? [])
  // Slowing down and uneven rhythm only mean something when the player sets a steady pace.
  const paced = Boolean(summary.freeTempo?.bpm)
  const spots: WeakSpot[] = []
  for (const m of summary.errorsPerMeasure) {
    const t = tempo?.bpm != null ? tempoBy.get(m.measure) : undefined
    const parts: Part[] = []
    const error = errorPart(m)
    if (error) parts.push(error)
    const stall = t && stallPart(t)
    if (stall) parts.push(stall)
    const slow = paced && t?.slowPct != null && t.slowPct >= SLOW_PCT
    if (slow) parts.push({ kind: 'slow', hand: null, score: (t?.slowPct ?? 0) / 10, text: `比平时慢 ${t?.slowPct}%` })
    // A tempo shift drags the local pulse behind it, so a slow measure also reads as uneven; count it once.
    if (paced && !slow && t?.unevenPct != null && t.unevenPct >= UNEVEN_PCT) {
      parts.push({ kind: 'uneven', hand: null, score: t.unevenPct / 15, text: `节奏不均 ${t.unevenPct}%` })
    }
    const timing = timingPart(m)
    if (timing) parts.push(timing)
    if (parts.length === 0) continue
    parts.sort((a, b) => b.score - a.score)
    spots.push({
      measure: m.measure,
      kind: parts[0].kind,
      hand: parts[0].hand,
      reasons: parts.map((part) => part.text),
      score: parts.reduce((sum, part) => sum + part.score, 0),
    })
  }
  return spots.sort((a, b) => b.score - a.score || a.measure - b.measure).slice(0, limit)
}

const ADVICE: Record<WeakKind, string> = {
  stall: '卡顿最多：多半是读谱或找键跟不上。先用等待模式把这几小节弹熟，再回来连着弹。',
  wrong: '错音最多：先单手慢弹这几小节，看清每个音再合手。',
  slow: '一到这几小节就放慢：手指还不熟。单独循环它们，直到和前后一样快。',
  uneven: '节奏不均：长短音的比例没弹准。打开节拍器，用慢速跟拍练这几小节。',
  timing: '踩拍不准：把速度调慢 10–20 BPM，跟着节拍器循环这几小节。',
}

/** Wait mode already holds the cursor, so a hesitation there means the notes are not read yet. */
const WAIT_STALL = '停顿最多：这几小节的音还没认熟。先单手慢慢读谱，认清每个音再合手。'

/**
 * Practice tips for the run: one for the kind of problem that dominates the weak spots,
 * and one more when most of the trouble sits in one hand.
 */
export function weakSpotAdvice(summary: RunSummary, spots: readonly WeakSpot[]): string[] {
  const tips: string[] = []
  const weight = new Map<WeakKind, number>()
  for (const spot of spots) weight.set(spot.kind, (weight.get(spot.kind) ?? 0) + spot.score)
  const top = [...weight.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  if (top) tips.push(top === 'stall' && summary.flow ? WAIT_STALL : ADVICE[top])

  let left = 0
  let right = 0
  for (const m of summary.errorsPerMeasure) {
    left += m.left ?? 0
    right += m.right ?? 0
  }
  for (const t of (summary.freeTempo ?? summary.flow)?.perMeasure ?? []) {
    if (t.pauseHand === 'L') left += t.stalls
    else if (t.pauseHand === 'R') right += t.stalls
  }
  const total = left + right
  if (total >= 4) {
    const weak: Hand | null = left / total >= 0.7 ? 'L' : right / total >= 0.7 ? 'R' : null
    if (weak) {
      tips.push(`${HAND_ZH[weak]}的问题占 ${Math.round(((weak === 'L' ? left : right) / total) * 100)}%：先只选${HAND_ZH[weak]}，把上面几小节单独练顺。`)
    }
  }
  return tips
}

/** A weak spot as a saved run keeps it. */
export interface SavedSpot {
  measure: number
  kind: WeakKind
  hand: Hand | null
}

/** A wrong key and the written note it was meant for. */
export interface SavedSlip {
  measure: number
  wanted: number
  played: number
}

/** The wrong keys of a run paired with the notes they were meant for, each pair once. */
export function slipsOf(notes: readonly ScoreNote[], judgements: readonly Judgement[]): SavedSlip[] {
  const byId = new Map(notes.map((note) => [note.id, note]))
  const out = new Map<string, SavedSlip>()
  for (const item of judgements) {
    const wanted = item.result === 'wrong' && item.wantedId ? byId.get(item.wantedId) : undefined
    if (!wanted || wanted.pitch === item.pitch) continue
    out.set(`${wanted.measure}:${wanted.pitch}:${item.pitch}`, { measure: wanted.measure, wanted: wanted.pitch, played: item.pitch })
  }
  return [...out.values()]
}

/** Runs with the same slip before it reads as learned wrong rather than a stray finger. */
const HABIT_RUNS = 3

/**
 * The slip that keeps coming back in a bar: the same wrong key for the same note in at least three
 * of the latest `recent` runs (newest first) that played the bar, the newest one included.
 */
export function habitSlip(runs: readonly WeakHistoryRun[], measure: number, recent = 10): string | null {
  const played = runs.filter((run) => reachedMeasure(run, measure)).slice(0, recent)
  const counts = new Map<string, { slip: SavedSlip; times: number }>()
  for (const run of played) {
    for (const slip of run.slips ?? []) {
      if (slip.measure !== measure) continue
      const key = `${slip.wanted}:${slip.played}`
      counts.set(key, { slip, times: (counts.get(key)?.times ?? 0) + 1 })
    }
  }
  const now = new Set((played[0]?.slips ?? []).filter((slip) => slip.measure === measure).map((slip) => `${slip.wanted}:${slip.played}`))
  const top = [...counts.entries()]
    .filter(([key, item]) => now.has(key) && item.times >= HABIT_RUNS)
    .sort((a, b) => b[1].times - a[1].times)[0]?.[1]
  return top ? `总把 ${noteName(top.slip.wanted)} 弹成 ${noteName(top.slip.played)}（近 ${played.length} 次里 ${top.times} 次）` : null
}

/** What the history panel needs from a saved run. */
export interface WeakHistoryRun {
  /** Wrong keys with the notes they were meant for. Missing on older runs and outside wait mode. */
  slips?: SavedSlip[]
  /** Weak spots with their kind and hand. Runs saved before it fall back to `weakMeasures`. */
  spots?: SavedSpot[]
  /** Measures flagged as weak spots. Older runs fall back to measures with errors. */
  weakMeasures?: number[]
  errorsPerMeasure?: { measure: number; errors: number; played?: number }[]
  measures?: { start: number; end: number }
}

export function flaggedMeasures(run: WeakHistoryRun): number[] {
  return (
    run.spots?.map((spot) => spot.measure) ??
    run.weakMeasures ??
    run.errorsPerMeasure?.filter((item) => item.errors > 0).map((item) => item.measure) ??
    []
  )
}

/**
 * Whether the run actually reached the measure. A run stopped in bar 5 still spans the whole
 * passage, so the per-bar count of judged notes decides when the run recorded it.
 */
export function reachedMeasure(run: WeakHistoryRun, measure: number): boolean {
  const rows = run.errorsPerMeasure
  if (rows?.some((row) => row.played !== undefined)) {
    const row = rows.find((item) => item.measure === measure)
    return row !== undefined && ((row.played ?? 0) > 0 || row.errors > 0)
  }
  if (run.measures) return measure >= run.measures.start && measure <= run.measures.end
  return rows?.some((item) => item.measure === measure) ?? false
}

/**
 * Whether the bar had any trouble in the run. The saved weak spots are only the worst few, so a bar
 * missing from them is clean only when it has no errors either.
 */
export function wentWrong(run: WeakHistoryRun, measure: number): boolean {
  return flaggedMeasures(run).includes(measure) || (run.errorsPerMeasure?.some((row) => row.measure === measure && row.errors > 0) ?? false)
}

const flagged = flaggedMeasures
const covers = reachedMeasure

export interface MeasureHistory {
  /** Runs among the recent ones that flagged this measure. */
  flagged: number
  /** Recent runs that played this measure at all. */
  played: number
}

/**
 * For each measure, how many of the latest `recent` runs (newest first) that played it
 * flagged it as weak, so a spot that keeps coming back stands out from a one-off slip.
 * Each measure counts only the runs that covered it, so looping one passage many times
 * neither forgets nor clears the trouble left elsewhere in the piece.
 */
export function weakHistory(runs: readonly WeakHistoryRun[], recent = 5): Map<number, MeasureHistory> {
  const out = new Map<number, MeasureHistory>()
  for (const measure of new Set(runs.flatMap(flagged))) {
    const played = runs.filter((run) => covers(run, measure)).slice(0, recent)
    const count = played.filter((run) => flagged(run).includes(measure)).length
    if (count > 0) out.set(measure, { flagged: count, played: played.length })
  }
  return out
}

/**
 * Measures that were weak in at least two of the earlier runs but are clean in the
 * newest one, so the player sees what practice has fixed.
 */
export function improvedMeasures(runs: readonly WeakHistoryRun[], recent = 5): number[] {
  const [latest, ...earlier] = runs.slice(0, recent)
  if (!latest || earlier.length === 0) return []
  const before = weakHistory(earlier, recent)
  return [...before.entries()]
    .filter(([measure, item]) => item.flagged >= 2 && covers(latest, measure) && !wentWrong(latest, measure))
    .map(([measure]) => measure)
    .sort((a, b) => a - b)
}

export interface TroubleSpot extends MeasureHistory {
  measure: number
}

/**
 * Measures that keep going wrong across the recent saved runs, worst first, so practice
 * can start on them before playing the whole piece. While a measure has been played only
 * once or twice, one flag is enough; after that it must come back at least twice.
 */
export function troubleSpots(runs: readonly WeakHistoryRun[], recent = 10, limit = 4): TroubleSpot[] {
  return [...weakHistory(runs, recent).entries()]
    .filter(([, item]) => item.flagged >= (item.played >= 3 ? 2 : 1))
    .map(([measure, item]) => ({ measure, ...item }))
    .sort((a, b) => b.flagged - a.flagged || b.flagged / b.played - a.flagged / a.played || a.measure - b.measure)
    .slice(0, limit)
}
