import type { Hand, Judgement, ScoreNote } from '../judge/types'
import type { HandSelection } from '../modes/hands'
import type { PracticeMode } from '../modes/practiceMode'
import { widenBars } from '../modes/passage'
import { phraseAround } from '../modes/span'
import { noteName } from '../score/pitch'
import type { MetronomeMode } from '../transport/metronome'
import type { FreeTempoMeasure } from './freeTempo'
import type { RunSummary } from './summary'
import { findWeakSpots, flaggedMeasures, reachedMeasure, wentWrong, type WeakHistoryRun, type WeakSpot } from './weakSpots'

export type CauseKind =
  | 'accidental'
  | 'neighbor'
  | 'octave'
  | 'chord-drop'
  | 'bar-join'
  | 'leap'
  | 'hand-sync'
  | 'offbeat'
  | 'pedal'
  | 'drift'

/** One-click practice setup tailored to a diagnosed weakness. */
export interface DrillAction {
  /** Short Chinese button label, e.g. '练衔接' or '只练左手'. */
  label: string
  /** Inclusive measure range to loop. */
  start: number
  end: number
  /** The bars the trouble itself sits in, when it crosses a barline. The loop adds a bar on each side. */
  focus?: { start: number; end: number }
  mode?: PracticeMode
  hands?: HandSelection
  bpm?: number
  metroMode?: MetronomeMode
  /** Plain Chinese one-line practice method for this specific root cause. */
  tip: string
}

/** Concrete root-cause findings for one measure in a finished run. */
export interface MeasureDiagnosis {
  measure: number
  cause?: CauseKind
  /** Short Chinese root-cause note shown alongside the measure's raw reasons. */
  detail?: string
  /** Up to two concrete error samples such as 'F#4→F4' or '漏 E4'. */
  examples: string[]
  /** Tailored one-click drill for this measure. */
  drill?: DrillAction
}

/** A pattern across the whole run rather than a single bar. */
export interface RunFinding {
  kind: CauseKind
  text: string
  action?: DrillAction
}

/** Structured post-run diagnosis attached to a RunSummary. */
export interface RunDiagnosis {
  byMeasure: Record<number, MeasureDiagnosis>
  findings: RunFinding[]
}

export interface DiagnoseOptions {
  notes: readonly ScoreNote[]
  judgements: readonly Judgement[]
  /** Hit timestamps per note id (wait and free modes). Rhythm mode reconstructs them from offsets. */
  hitTimes?: ReadonlyMap<string, number>
  summary: RunSummary
  mode: PracticeMode
  bpm: number
  /** First and last measure of the piece, and first full bar for phrase boundaries. */
  firstMeasure?: number
  lastMeasure?: number
  phraseOrigin?: number
}

const HAND_ZH: Record<Hand, string> = { L: '左手', R: '右手' }
const LEAP_SEMITONES = 8
const LEAP_MAX_GAP_BEATS = 4
const SYNC_THRESHOLD_MS = 50
const SYNC_MAX_MS = 400
const DRIFT_MIN_BPM = 8

function isBlackKey(midi: number): boolean {
  const pc = ((midi % 12) + 12) % 12
  return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10
}

function clampBpm(bpm: number): number {
  return Math.min(180, Math.max(40, Math.round(bpm)))
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

interface OnsetGroup {
  measure: number
  beat: number
  localBeat: number | null
  notes: ScoreNote[]
}

function groupRequiredByOnset(notes: readonly ScoreNote[]): OnsetGroup[] {
  const required = notes
    .filter((note) => !note.optional && !note.fromGrace)
    .sort((a, b) => a.beat - b.beat || a.measure - b.measure || a.pitch - b.pitch || a.id.localeCompare(b.id))
  const groups: OnsetGroup[] = []
  for (const note of required) {
    const last = groups[groups.length - 1]
    if (!last || Math.abs(note.beat - last.beat) > 1e-3 || note.measure !== last.measure) {
      groups.push({ measure: note.measure, beat: note.beat, localBeat: note.localBeat ?? null, notes: [note] })
    } else {
      last.notes.push(note)
    }
  }
  return groups
}

function nearestDifferentNote(notes: readonly ScoreNote[], pitch: number): ScoreNote | undefined {
  let best: ScoreNote | undefined
  let bestDist = Number.POSITIVE_INFINITY
  for (const note of notes) {
    const dist = Math.abs(note.pitch - pitch)
    if (dist === 0 || dist > 12) continue
    if (dist < bestDist) {
      best = note
      bestDist = dist
    }
  }
  return best
}

function formatCountedExamples(counts: ReadonlyMap<string, number>, limit = 2): string[] {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([label, count]) => (count > 1 ? `${label} ×${count}` : label))
}

interface PitchDiagnosis {
  cause?: 'accidental' | 'neighbor' | 'octave' | 'chord-drop'
  detail?: string
  examples: string[]
  missedAccidentals: string[]
}

function diagnoseMeasurePitch(
  measureNotes: readonly ScoreNote[],
  measureJudgements: readonly Judgement[],
  byId: ReadonlyMap<string, ScoreNote>,
): PitchDiagnosis {
  let accidentalMissed = 0
  let accidentalExtra = 0
  let neighborCount = 0
  let octaveCount = 0
  let chordDropCount = 0
  const exampleCounts = new Map<string, number>()
  const missedAccidentalNames = new Set<string>()
  const addExample = (label: string) => exampleCounts.set(label, (exampleCounts.get(label) ?? 0) + 1)

  const hitIds = new Set(
    measureJudgements.filter((item) => item.result === 'hit' && item.noteId).map((item) => item.noteId!),
  )
  const onsetMap = new Map<number, ScoreNote[]>()
  for (const note of measureNotes) {
    const key = Math.round(note.beat * 1000)
    const list = onsetMap.get(key)
    if (list) list.push(note)
    else onsetMap.set(key, [note])
  }

  for (const item of measureJudgements) {
    if (item.result === 'wrong') {
      const meantId = item.noteId ?? item.wantedId
      const expected = (meantId ? byId.get(meantId) : undefined) ?? nearestDifferentNote(measureNotes, item.pitch)
      if (!expected || expected.pitch === item.pitch) continue
      const diff = Math.abs(item.pitch - expected.pitch)
      addExample(`${noteName(expected.pitch)}→${noteName(item.pitch)}`)
      if (diff === 1 && isBlackKey(expected.pitch) !== isBlackKey(item.pitch)) {
        if (isBlackKey(expected.pitch)) {
          accidentalMissed += 1
          missedAccidentalNames.add(noteName(expected.pitch))
        } else {
          accidentalExtra += 1
        }
      } else if (diff === 12) {
        octaveCount += 1
      } else if (diff === 1 || diff === 2) {
        neighborCount += 1
      }
    } else if (item.result === 'miss' && item.noteId) {
      const expected = byId.get(item.noteId)
      if (!expected) continue
      const siblings = onsetMap.get(Math.round(expected.beat * 1000)) ?? []
      if (siblings.length >= 2 && siblings.some((note) => note.id !== expected.id && hitIds.has(note.id))) {
        chordDropCount += 1
        addExample(`漏 ${noteName(expected.pitch)}`)
      }
    }
  }

  const examples = formatCountedExamples(exampleCounts, 2)
  const accidentalTotal = accidentalMissed + accidentalExtra
  const candidates: Array<{ cause: 'accidental' | 'neighbor' | 'octave' | 'chord-drop'; count: number; detail: string }> = [
    {
      cause: 'accidental',
      count: accidentalTotal,
      detail: accidentalMissed >= accidentalExtra ? '漏了升降号/黑键' : '多按了黑键',
    },
    { cause: 'chord-drop', count: chordDropCount, detail: '和弦漏音' },
    { cause: 'octave', count: octaveCount, detail: '差了八度（手位挪错）' },
    { cause: 'neighbor', count: neighborCount, detail: '按偏邻键/看串线间' },
  ]
  const ranked = candidates.filter((entry) => entry.count > 0)

  ranked.sort((a, b) => b.count - a.count)
  const top = ranked[0]
  return {
    ...(top && { cause: top.cause, detail: top.detail }),
    examples,
    missedAccidentals: [...missedAccidentalNames],
  }
}

interface StallDiagnosis {
  cause: 'bar-join' | 'leap'
  detail: string
  /** Previous measure to include when the problem sits right across the barline. */
  joinFrom?: number
}

function findHandLeap(
  groups: readonly OnsetGroup[],
  targetIndex: number,
  preferredHand: Hand | null,
): { hand: Hand; from: number; to: number; acrossBar: boolean; prevMeasure: number } | null {
  const target = groups[targetIndex]
  if (!target) return null
  const handsToCheck: Hand[] = preferredHand ? [preferredHand] : ['R', 'L']
  let best: { hand: Hand; from: number; to: number; jump: number; acrossBar: boolean; prevMeasure: number } | null = null

  for (const hand of handsToCheck) {
    const currNotes = target.notes.filter((note) => note.hand === hand)
    if (currNotes.length === 0) continue
    let prevNotes: ScoreNote[] | null = null
    let prevGroup: OnsetGroup | null = null
    for (let i = targetIndex - 1; i >= 0; i -= 1) {
      const candidate = groups[i]!
      if (target.beat - candidate.beat > LEAP_MAX_GAP_BEATS) break
      const inHand = candidate.notes.filter((note) => note.hand === hand)
      if (inHand.length > 0) {
        prevNotes = inHand
        prevGroup = candidate
        break
      }
    }
    if (!prevNotes || !prevGroup) continue
    const currCenter = median(currNotes.map((n) => n.pitch))!
    const prevCenter = median(prevNotes.map((n) => n.pitch))!
    const jump = Math.abs(currCenter - prevCenter)
    if (jump < LEAP_SEMITONES) continue
    // Pick representative outer/nearest-to-center pitches to display in the tip.
    const fromPitch = prevNotes.reduce((a, b) => (Math.abs(b.pitch - prevCenter) < Math.abs(a.pitch - prevCenter) ? b : a)).pitch
    const toPitch = currNotes.reduce((a, b) => (Math.abs(b.pitch - currCenter) < Math.abs(a.pitch - currCenter) ? b : a)).pitch
    if (!best || jump > best.jump) {
      best = {
        hand,
        from: fromPitch,
        to: toPitch,
        jump,
        acrossBar: prevGroup.measure < target.measure,
        prevMeasure: prevGroup.measure,
      }
    }
  }
  return best ? { hand: best.hand, from: best.from, to: best.to, acrossBar: best.acrossBar, prevMeasure: best.prevMeasure } : null
}

function diagnoseMeasureStall(
  measure: number,
  tempoRow: FreeTempoMeasure | undefined,
  groups: readonly OnsetGroup[],
  cleanBars: ReadonlySet<number>,
): StallDiagnosis | null {
  if (!tempoRow || tempoRow.stalls <= 0) return null
  const inBar = groups
    .map((group, index) => ({ group, index }))
    .filter((entry) => entry.group.measure === measure)
  if (inBar.length === 0) return null

  let targetEntry = inBar[0]!
  if (tempoRow.pauseBeat != null) {
    const expectedLocal = tempoRow.pauseBeat - 1
    targetEntry = inBar.reduce((best, curr) => {
      const currDist = Math.abs((curr.group.localBeat ?? 0) - expectedLocal)
      const bestDist = Math.abs((best.group.localBeat ?? 0) - expectedLocal)
      return currDist < bestDist ? curr : best
    })
  }

  const isFirstInBar = targetEntry.index === inBar[0]!.index
  const prevGroup = targetEntry.index > 0 ? groups[targetEntry.index - 1] : undefined
  const prevBar = prevGroup && prevGroup.measure < measure ? prevGroup.measure : undefined
  const leap = findHandLeap(groups, targetEntry.index, tempoRow.pauseHand)

  if (leap) {
    const label = `${HAND_ZH[leap.hand]}跨位大跳 ${noteName(leap.from)}→${noteName(leap.to)}`
    return {
      cause: 'leap',
      detail: leap.acrossBar ? `跨小节${label}` : label,
      ...(leap.acrossBar && { joinFrom: leap.prevMeasure }),
    }
  }

  if (isFirstInBar && prevBar != null && cleanBars.has(prevBar)) {
    return {
      cause: 'bar-join',
      detail: `第 ${prevBar}→${measure} 小节衔接卡顿`,
      joinFrom: prevBar,
    }
  }
  return null
}

function buildEffectiveHitTimes(
  notes: readonly ScoreNote[],
  judgements: readonly Judgement[],
  bpm: number,
  provided?: ReadonlyMap<string, number>,
): Map<string, number> {
  if (provided && provided.size > 0) return new Map(provided)
  const out = new Map<string, number>()
  if (!(bpm > 0)) return out
  const byId = new Map(notes.map((note) => [note.id, note]))
  for (const item of judgements) {
    if (item.result !== 'hit' || !item.noteId || typeof item.offsetMs !== 'number') continue
    const note = byId.get(item.noteId)
    if (!note) continue
    out.set(item.noteId, (note.beat * 60_000) / bpm + item.offsetMs)
  }
  return out
}

interface SyncStats {
  byMeasure: Map<number, { medianDiff: number; count: number }>
  runMedianDiff: number | null
  runAsyncRatio: number
  runTotal: number
}

function analyzeHandSync(groups: readonly OnsetGroup[], hitTimes: ReadonlyMap<string, number>): SyncStats {
  const byMeasureDiffs = new Map<number, number[]>()
  const allDiffs: number[] = []

  for (const group of groups) {
    const rTimes: number[] = []
    const lTimes: number[] = []
    for (const note of group.notes) {
      const t = hitTimes.get(note.id)
      if (t == null) continue
      if (note.hand === 'R') rTimes.push(t)
      else lTimes.push(t)
    }
    if (rTimes.length === 0 || lTimes.length === 0) continue
    const diff = median(rTimes)! - median(lTimes)!
    if (Math.abs(diff) > SYNC_MAX_MS) continue
    allDiffs.push(diff)
    const list = byMeasureDiffs.get(group.measure)
    if (list) list.push(diff)
    else byMeasureDiffs.set(group.measure, [diff])
  }

  const byMeasure = new Map<number, { medianDiff: number; count: number }>()
  for (const [measure, diffs] of byMeasureDiffs) {
    const asyncOnes = diffs.filter((d) => Math.abs(d) >= SYNC_THRESHOLD_MS)
    const med = median(diffs)
    if (asyncOnes.length >= 2 && med != null && Math.abs(med) >= SYNC_THRESHOLD_MS) {
      byMeasure.set(measure, { medianDiff: med, count: asyncOnes.length })
    }
  }

  const runAsync = allDiffs.filter((d) => Math.abs(d) >= SYNC_THRESHOLD_MS)
  return {
    byMeasure,
    runMedianDiff: median(allDiffs),
    runAsyncRatio: allDiffs.length > 0 ? runAsync.length / allDiffs.length : 0,
    runTotal: allDiffs.length,
  }
}

function syncLagLabel(medianDiff: number): string {
  const late = medianDiff > 0 ? '右手' : '左手'
  return `双手落键不齐（${late}常晚 ${Math.round(Math.abs(medianDiff))} ms）`
}

function buildMeasureDrill(args: {
  measure: number
  cause?: CauseKind
  hand: Hand | null
  joinFrom?: number
  mode: PracticeMode
  bpm: number
  freeBpm: number | null
  weakKind?: WeakSpot['kind']
  offBeatWeak: boolean
  firstBar: number
  lastBar: number
  phraseOrigin: number
}): DrillAction {
  const { measure, cause, hand, joinFrom, mode, bpm, freeBpm, weakKind, offBeatWeak, firstBar, lastBar, phraseOrigin } = args
  const phrase = phraseAround(measure, measure, firstBar, lastBar, phraseOrigin)
  const baseBpm = freeBpm ?? bpm
  const slowerBpm = clampBpm(baseBpm * 0.85)

  if (cause === 'bar-join' && joinFrom != null) {
    return {
      label: `练衔接 ${joinFrom}–${measure}`,
      ...widenBars(joinFrom, measure, firstBar, lastBar),
      focus: { start: joinFrom, end: measure },
      mode: mode === 'rhythm' ? 'rhythm' : 'wait',
      ...(mode === 'rhythm' && { bpm: slowerBpm }),
      tip: `带上前后各一小节循环，重点把第 ${joinFrom}→${measure} 小节的提前看谱和换手练顺。`,
    }
  }

  if (cause === 'leap') {
    return {
      label: hand ? `单练${HAND_ZH[hand]}移位` : joinFrom != null ? `练大跳 ${joinFrom}–${measure}` : '慢练大跳',
      ...widenBars(joinFrom ?? measure, measure, firstBar, lastBar),
      ...(joinFrom != null && { focus: { start: joinFrom, end: measure } }),
      mode: 'wait',
      ...(hand && { hands: hand }),
      tip: '卡在跨位大跳：先放慢只练跳前和跳后的移位，眼睛先落到目标键再动手。',
    }
  }

  if (cause === 'accidental') {
    return {
      label: hand ? `单练${HAND_ZH[hand]}黑键` : '慢弹认黑键',
      start: phrase.start,
      end: phrase.end,
      mode: 'wait',
      ...(hand && { hands: hand }),
      tip: '重点盯住这一小节的升降号，先用「等我」慢弹两遍建立黑键位置感。',
    }
  }

  if (cause === 'chord-drop') {
    return {
      label: hand ? `单练${HAND_ZH[hand]}和弦` : '慢练和弦',
      start: phrase.start,
      end: phrase.end,
      mode: 'wait',
      ...(hand && { hands: hand }),
      tip: '和弦漏音：先在键面上把每个音的手指摆齐，再同时按下确认每个音都响。',
    }
  }

  if (cause === 'hand-sync') {
    return {
      label: '慢速合手对齐',
      start: phrase.start,
      end: phrase.end,
      mode: 'rhythm',
      hands: 'both',
      bpm: slowerBpm,
      tip: `按 ${slowerBpm} BPM 慢速合手，落键前两只手同时在键面上准备好再一起按下。`,
    }
  }

  if (cause === 'pedal') {
    const start = Math.max(firstBar, measure - 1)
    return {
      label: `练踏板 ${start}–${measure}`,
      ...widenBars(start, measure, firstBar, lastBar),
      focus: { start, end: measure },
      mode: 'free',
      tip: `进入第 ${measure} 小节第一拍时先抬起踏板再踩下（音后踏板），避免前后和声糊在一起。`,
    }
  }

  if (weakKind === 'timing' || weakKind === 'uneven') {
    return {
      label: offBeatWeak ? `细分拍 ${slowerBpm}` : `跟拍 ${slowerBpm}`,
      start: phrase.start,
      end: phrase.end,
      mode: 'rhythm',
      bpm: slowerBpm,
      ...(offBeatWeak && { metroMode: 'eighth' as const }),
      tip: offBeatWeak
        ? `打开八分音符细分节拍器，用 ${slowerBpm} BPM 把反拍落点踩实。`
        : `降速到 ${slowerBpm} BPM 跟着节拍器循环，把长短音时值弹稳。`,
    }
  }

  if (weakKind === 'slow') {
    return {
      label: `跟拍 ${slowerBpm}`,
      start: phrase.start,
      end: phrase.end,
      mode: 'rhythm',
      bpm: slowerBpm,
      tip: `先用 ${slowerBpm} BPM 跟着节拍器循环熟手，再慢慢提回原速。`,
    }
  }

  if (hand) {
    return {
      label: `只练${HAND_ZH[hand]}`,
      start: phrase.start,
      end: phrase.end,
      mode: 'wait',
      hands: hand,
      tip: `问题主要在${HAND_ZH[hand]}：先单独用「等我」练熟再合手。`,
    }
  }

  return {
    label: '循环这一句',
    start: phrase.start,
    end: phrase.end,
    tip: '单独循环这一句，慢速把音和节奏弹稳后再连回整首。',
  }
}

/**
 * Inspects a finished take's notes, judgements, timing and expression to explain
 * why weak bars failed (missed accidentals, leaps, barline joins, chord drops,
 * hand-sync lag, offbeat bias, pedal blur) and prescribe one-click drills.
 */
export function diagnoseRun(options: DiagnoseOptions): RunDiagnosis {
  const { notes, judgements, summary, mode, bpm } = options
  const groups = groupRequiredByOnset(notes)
  const byId = new Map(notes.map((note) => [note.id, note]))
  const requiredByMeasure = new Map<number, ScoreNote[]>()
  for (const note of notes) {
    if (note.optional || note.fromGrace) continue
    const list = requiredByMeasure.get(note.measure)
    if (list) list.push(note)
    else requiredByMeasure.set(note.measure, [note])
  }

  const judgementsByMeasure = new Map<number, Judgement[]>()
  for (const item of judgements) {
    const measure = item.measure ?? (item.noteId ? byId.get(item.noteId)?.measure : undefined)
    if (measure == null) continue
    const list = judgementsByMeasure.get(measure)
    if (list) list.push(item)
    else judgementsByMeasure.set(measure, [item])
  }

  const tempo = summary.freeTempo ?? summary.flow
  const tempoByMeasure = new Map(tempo?.perMeasure.map((item) => [item.measure, item]) ?? [])
  const cleanBars = new Set<number>()
  for (const report of summary.errorsPerMeasure) {
    const reached = report.played === undefined || report.played > 0 || report.errors > 0
    const stalls = tempoByMeasure.get(report.measure)?.stalls ?? 0
    if (reached && report.errors === 0 && stalls === 0) cleanBars.add(report.measure)
  }

  const hitTimes = buildEffectiveHitTimes(notes, judgements, bpm, options.hitTimes)
  const sync = analyzeHandSync(groups, hitTimes)
  const blurryPedal = new Set(summary.expression?.pedal?.blurryMeasures ?? [])

  const measures = summary.errorsPerMeasure.map((row) => row.measure)
  const firstBar = options.firstMeasure ?? measures[0] ?? 1
  const lastBar = options.lastMeasure ?? measures[measures.length - 1] ?? firstBar
  const phraseOrigin = options.phraseOrigin ?? firstBar
  const reachedBars = summary.errorsPerMeasure
    .filter((row) => row.played === undefined || row.played > 0 || row.errors > 0)
    .map((row) => row.measure)
  const firstPlayed = reachedBars[0] ?? firstBar
  const lastPlayed = reachedBars[reachedBars.length - 1] ?? lastBar

  const offBeat = summary.beatBreakdown?.offBeat
  const onBeat = summary.beatBreakdown?.onBeat
  const offRate = offBeat && offBeat.judged > 0 ? offBeat.perfects / offBeat.judged : null
  const onRate = onBeat && onBeat.judged > 0 ? onBeat.perfects / onBeat.judged : null
  const offBeatWeak =
    offBeat != null &&
    onBeat != null &&
    offBeat.judged >= 4 &&
    onBeat.judged >= 4 &&
    offRate != null &&
    onRate != null &&
    offRate < 0.7 &&
    offRate <= onRate - 0.15

  const byMeasure: Record<number, MeasureDiagnosis> = {}
  const allMissedAccidentals = new Set<string>()
  let accidentalBars = 0

  for (const row of summary.errorsPerMeasure) {
    const measure = row.measure
    const mNotes = requiredByMeasure.get(measure) ?? []
    const mJudgements = judgementsByMeasure.get(measure) ?? []
    const pitch = diagnoseMeasurePitch(mNotes, mJudgements, byId)
    if (pitch.missedAccidentals.length > 0) {
      accidentalBars += 1
      for (const name of pitch.missedAccidentals) allMissedAccidentals.add(name)
    }

    const tempoRow = tempoByMeasure.get(measure)
    const stall = diagnoseMeasureStall(measure, tempoRow, groups, cleanBars)
    const syncRow = sync.byMeasure.get(measure)
    const hasPedal = blurryPedal.has(measure)

    // Determine dominant hand from errors or stall when available.
    const left = (row.left ?? 0) + (tempoRow?.pauseHand === 'L' ? tempoRow.stalls : 0)
    const right = (row.right ?? 0) + (tempoRow?.pauseHand === 'R' ? tempoRow.stalls : 0)
    const hand: Hand | null = left > 0 && right === 0 ? 'L' : right > 0 && left === 0 ? 'R' : null

    const cause: CauseKind | undefined =
      pitch.cause ?? stall?.cause ?? (syncRow ? 'hand-sync' : undefined) ?? (hasPedal ? 'pedal' : undefined)

    const detailParts: string[] = []
    if (pitch.detail) detailParts.push(pitch.detail)
    if (stall?.detail) detailParts.push(stall.detail)
    if (syncRow) detailParts.push(syncLagLabel(syncRow.medianDiff))
    if (hasPedal) detailParts.push('换小节踏板没松干净')

    const hasProblem =
      row.errors > 0 ||
      (tempoRow?.stalls ?? 0) > 0 ||
      (row.offTime ?? 0) >= 2 ||
      (summary.freeTempo != null && ((tempoRow?.slowPct ?? 0) >= 15 || (tempoRow?.unevenPct ?? 0) >= 20)) ||
      syncRow != null ||
      hasPedal

    if (!hasProblem && detailParts.length === 0 && pitch.examples.length === 0) continue

    const weakKind: WeakSpot['kind'] | undefined =
      (tempoRow?.stalls ?? 0) > 0
        ? 'stall'
        : row.errors > 0
          ? 'wrong'
          : (summary.freeTempo != null && (tempoRow?.slowPct ?? 0) >= 15)
            ? 'slow'
            : (summary.freeTempo != null && (tempoRow?.unevenPct ?? 0) >= 20)
              ? 'uneven'
              : (row.offTime ?? 0) >= 2
                ? 'timing'
                : undefined

    byMeasure[measure] = {
      measure,
      ...(cause && { cause }),
      ...(detailParts.length > 0 && { detail: detailParts.join(' · ') }),
      examples: pitch.examples,
      drill: buildMeasureDrill({
        measure,
        cause,
        hand,
        joinFrom: stall?.joinFrom,
        mode,
        bpm,
        freeBpm: summary.freeTempo?.bpm ?? null,
        weakKind,
        offBeatWeak,
        firstBar,
        lastBar,
        phraseOrigin,
      }),
    }
  }

  const findings: RunFinding[] = []

  if (accidentalBars >= 2 && allMissedAccidentals.size > 0) {
    const names = [...allMissedAccidentals].slice(0, 4).join('、')
    findings.push({
      kind: 'accidental',
      text: `多个小节反复漏了黑键/升降号（${names}），开弹前先扫一遍调号和临时变音记号。`,
    })
  }

  if (offBeatWeak && offBeat && offRate != null && onRate != null) {
    const biasMs = offBeat.meanOffsetMs != null ? Math.round(offBeat.meanOffsetMs) : 0
    const bias = Math.abs(biasMs) >= 35 ? `，平均偏${biasMs > 0 ? '晚' : '早'} ${Math.abs(biasMs)} ms` : ''
    const slower = clampBpm(bpm * 0.85)
    findings.push({
      kind: 'offbeat',
      text: `反拍/子拍明显弱于正拍（准时 ${Math.round(offRate * 100)}% vs 正拍 ${Math.round(onRate * 100)}%${bias}），建议开八分细分节拍器慢练。`,
      action: {
        label: `开细分拍 ${slower} BPM`,
        start: firstPlayed,
        end: lastPlayed,
        mode: 'rhythm',
        bpm: slower,
        metroMode: 'eighth',
        tip: '用八分音符细分节拍器把每个反拍落点踩实。',
      },
    })
  }

  if (summary.freeTempo?.bpm != null && summary.freeTempo.driftBpm != null && Math.abs(summary.freeTempo.driftBpm) >= DRIFT_MIN_BPM) {
    const drift = summary.freeTempo.driftBpm
    const targetBpm = clampBpm(drift > 0 ? summary.freeTempo.bpm : summary.freeTempo.bpm * 0.9)
    findings.push({
      kind: 'drift',
      text:
        drift > 0
          ? `后半段越弹越快（+${drift} BPM），建议按 ${targetBpm} BPM 开节拍器稳住速度。`
          : `后半段越弹越慢（${drift} BPM），说明后段手指还不够熟，建议按 ${targetBpm} BPM 跟拍巩固。`,
      action: {
        label: `按 ${targetBpm} BPM 跟拍`,
        start: firstPlayed,
        end: lastPlayed,
        mode: 'rhythm',
        bpm: targetBpm,
        tip: '跟着节拍器走一遍，把前后半段速度拉齐。',
      },
    })
  }

  if (sync.runTotal >= 4 && sync.runAsyncRatio >= 0.4 && sync.runMedianDiff != null && Math.abs(sync.runMedianDiff) >= SYNC_THRESHOLD_MS) {
    const late = sync.runMedianDiff > 0 ? '右手' : '左手'
    const early = sync.runMedianDiff > 0 ? '左手' : '右手'
    findings.push({
      kind: 'hand-sync',
      text: `合手齐奏时${late}常比${early}晚约 ${Math.round(Math.abs(sync.runMedianDiff))} ms，落键前先两手一起就位再按下。`,
    })
  }

  return { byMeasure, findings }
}

export interface RunComparison {
  /** Current hit rate minus previous hit rate (0..1 scale). */
  hitRateDelta: number
  /** Measures flagged in the previous run that are clean and reached in this run. */
  fixedMeasures: number[]
  /** Measures flagged in both the previous run and this run. */
  stubbornMeasures: number[]
  /** Current stall count minus previous stall count, when both runs tracked stalls. */
  stallDelta: number | null
  /** Bars without an error now minus before, over the bars both runs reached. Null when they share none. */
  cleanBarsDelta: number | null
}

/**
 * Compares the current take against the immediately preceding pass (or saved run)
 * so the player immediately sees what just got fixed and what still sticks.
 */
export function compareRuns(args: {
  currentSummary: RunSummary
  currentWeak: readonly number[]
  previousSummary?: RunSummary
  previousHistory?: WeakHistoryRun & { hitRate?: number }
}): RunComparison | null {
  const { currentSummary, currentWeak, previousSummary, previousHistory } = args
  if (!previousSummary && !previousHistory) return null

  const currentWeakSet = new Set(currentWeak)
  // `currentWeak` is only the short list on screen. A bar below its cut still went wrong, so it is not fixed.
  const stillWeak = new Set(findWeakSpots(currentSummary, Number.POSITIVE_INFINITY).map((spot) => spot.measure))
  const reachedCurrent = new Set(
    currentSummary.errorsPerMeasure
      .filter((row) => row.played === undefined || row.played > 0 || row.errors > 0)
      .map((row) => row.measure),
  )

  const prevFlagged = previousSummary
    ? previousSummary.errorsPerMeasure
        .filter((row) => row.errors > 0)
        .map((row) => row.measure)
        .concat(
          (previousSummary.freeTempo ?? previousSummary.flow)?.perMeasure
            .filter((m) => m.stalls > 0 || (previousSummary.freeTempo != null && ((m.slowPct ?? 0) >= 15 || (m.unevenPct ?? 0) >= 20)))
            .map((m) => m.measure) ?? [],
        )
    : flaggedMeasures(previousHistory!)

  const prevFlaggedUnique = [...new Set(prevFlagged)]
  const fixedMeasures = prevFlaggedUnique
    .filter((measure) => reachedCurrent.has(measure) && !currentWeakSet.has(measure) && !stillWeak.has(measure))
    .sort((a, b) => a - b)

  const stubbornMeasures = prevFlaggedUnique
    .filter((measure) => currentWeakSet.has(measure) && (!previousHistory || reachedMeasure(previousHistory, measure)))
    .sort((a, b) => a - b)

  const prevHitRate = previousSummary?.hitRate ?? previousHistory?.hitRate
  const hitRateDelta = prevHitRate != null ? currentSummary.hitRate - prevHitRate : 0

  const currStalls = (currentSummary.freeTempo ?? currentSummary.flow)?.stalls
  const prevStalls = previousSummary ? (previousSummary.freeTempo ?? previousSummary.flow)?.stalls : undefined
  const stallDelta = currStalls != null && prevStalls != null ? currStalls - prevStalls : null

  const before: WeakHistoryRun = previousSummary ? { errorsPerMeasure: previousSummary.errorsPerMeasure } : previousHistory!
  const shared = before.errorsPerMeasure ? [...reachedCurrent].filter((measure) => reachedMeasure(before, measure)) : []
  const errorsOf = (run: WeakHistoryRun) => shared.filter((measure) => wentWrong({ errorsPerMeasure: run.errorsPerMeasure }, measure)).length
  const cleanBarsDelta = shared.length > 0 ? errorsOf(before) - errorsOf({ errorsPerMeasure: currentSummary.errorsPerMeasure }) : null

  if (
    fixedMeasures.length === 0 &&
    stubbornMeasures.length === 0 &&
    Math.abs(hitRateDelta) < 0.03 &&
    (stallDelta == null || stallDelta === 0) &&
    !cleanBarsDelta
  ) {
    return null
  }
  return { hitRateDelta, fixedMeasures, stubbornMeasures, stallDelta, cleanBarsDelta }
}
