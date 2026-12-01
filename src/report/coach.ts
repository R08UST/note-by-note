import type { Hand } from '../judge/types'
import type { HandSelection } from '../modes/hands'
import type { PracticeMode } from '../modes/practiceMode'
import { phraseAround, phraseSpan } from '../modes/span'
import { flaggedMeasures, reachedMeasure, troubleSpots, type WeakHistoryRun, type WeakKind } from './weakSpots'

/**
 * The practice coach: reads the saved runs of one piece across days and says what happened
 * last time, how far each measure has come, and what to practise today.
 *
 * ponytail: every threshold here is a first guess. Tune them against the uploaded takes.
 */

/** A saved run as the coach reads it. Runs are passed newest first. */
export interface CoachRun extends WeakHistoryRun {
  createdAt: number
  mode: PracticeMode
  hitRate: number
  bpm?: number
  hands?: HandSelection
}

const DAY_MS = 86_400_000
/** A practice day starts at 4 am, so a late-night session counts as the evening before. */
const DAY_START_HOURS = 4
/** A learned measure that has not been played for this many days is due for review. */
// ponytail: one fixed interval; grow it with the stage (spaced repetition) once the data shows how fast bars fade.
export const REVIEW_DAYS = 5
/** Rhythm practice of a weak passage starts this much slower than it was last played. */
export const SLOWER = 0.85
/** A whole piece that is clean against the beat is pushed this many BPM faster. */
export const SPEED_STEP = 4
/** Longest passage a plan loops, in measures. */
const BLOCK = 4

/** Local calendar day of a timestamp, as a day number, shifted so the day starts at 4 am. */
export function practiceDay(ts: number): number {
  const d = new Date(ts - DAY_START_HOURS * 3_600_000)
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS)
}

export function daysAgoText(days: number): string {
  if (days <= 0) return '今天'
  if (days === 1) return '昨天'
  if (days === 2) return '前天'
  return `${days} 天前`
}

export function barsText(start: number, end: number): string {
  return start === end ? `第 ${start} 小节` : `第 ${start}–${end} 小节`
}

const HAND_ZH: Record<Hand, string> = { L: '左手', R: '右手' }
export const KIND_ZH: Record<WeakKind, string> = { wrong: '错音', stall: '卡顿', slow: '放慢', uneven: '节奏不均', timing: '没踩准拍' }
export const MODE_ZH: Record<PracticeMode, string> = { wait: '等我', free: '自由拍', rhythm: '跟拍' }

function mostCommon<T>(items: readonly T[]): T | null {
  const counts = new Map<T, number>()
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1)
  let best: T | null = null
  let bestCount = 0
  for (const [item, count] of counts) {
    if (count > bestCount) {
      best = item
      bestCount = count
    }
  }
  return best
}

/** The hand behind at least 70% of the hand-tagged problems, or null when both share them. */
function mainHand(hands: readonly (Hand | null)[]): Hand | null {
  const tagged = hands.filter((hand): hand is Hand => hand != null)
  if (tagged.length === 0) return null
  const left = tagged.filter((hand) => hand === 'L').length
  if (left / tagged.length >= 0.7) return 'L'
  if ((tagged.length - left) / tagged.length >= 0.7) return 'R'
  return null
}

// ---------------------------------------------------------------- progress

/** 0 not played, 1 practising, 2 clean in 等我, 3 clean at a free tempo, 4 clean against the beat. */
export type Stage = 0 | 1 | 2 | 3 | 4
export const STAGE_ZH = ['没弹过', '在练', '认熟', '连贯', '合拍'] as const
const MODE_STAGE: Record<PracticeMode, Stage> = { wait: 2, free: 3, rhythm: 4 }

export interface MeasureProgress {
  measure: number
  stage: Stage
  /** The newest run that reached it, at that stage or an easier one, went wrong there again. */
  slipped: boolean
  /** Learned, and not played for REVIEW_DAYS days. */
  due: boolean
  /** Days since a run last reached it. Null when none has. */
  idleDays: number | null
}

/** A stage counts only with both hands, unless the piece has one hand. */
function fullHands(run: CoachRun, oneHanded: boolean): boolean {
  return oneHanded || run.hands == null || run.hands === 'both'
}

/** The highest stage each measure has been played clean at, and whether it has slipped or needs review. */
export function measureProgress(runs: readonly CoachRun[], measures: readonly number[], now: number, oneHanded = false): MeasureProgress[] {
  const today = practiceDay(now)
  return measures.map((measure): MeasureProgress => {
    const played = runs.filter((run) => reachedMeasure(run, measure))
    if (played.length === 0) return { measure, stage: 0, slipped: false, due: false, idleDays: null }
    let stage: Stage = 1
    for (const run of played) {
      if (!fullHands(run, oneHanded) || flaggedMeasures(run).includes(measure)) continue
      if (MODE_STAGE[run.mode] > stage) stage = MODE_STAGE[run.mode]
    }
    const latest = played[0]
    // Going wrong at a harder stage is expected; going wrong at one already passed is a slip.
    const slipped =
      stage >= 2 && fullHands(latest, oneHanded) && MODE_STAGE[latest.mode] <= stage && flaggedMeasures(latest).includes(measure)
    const idleDays = today - practiceDay(latest.createdAt)
    return { measure, stage, slipped, due: stage >= 2 && idleDays >= REVIEW_DAYS, idleDays }
  })
}

// ---------------------------------------------------------------- last session

export interface DayTrouble {
  measure: number
  /** Runs that day that flagged it. */
  times: number
  kind: WeakKind | null
  hand: Hand | null
}

export interface SessionRecap {
  daysAgo: number
  takes: number
  best: number
  /** Up to three measures that went wrong most often that day. */
  troubles: DayTrouble[]
  /** Measures that went wrong that day and are clean in today's newest run that reached them. */
  fixed: number[]
}

/** The newest practice day before today, or null when every run is from today. */
export function lastSession(runs: readonly CoachRun[], now: number): SessionRecap | null {
  const today = practiceDay(now)
  let day: number | null = null
  for (const run of runs) {
    const at = practiceDay(run.createdAt)
    if (at < today && (day == null || at > day)) day = at
  }
  if (day == null) return null
  const those = runs.filter((run) => practiceDay(run.createdAt) === day)
  const todays = runs.filter((run) => practiceDay(run.createdAt) === today)
  const flagged = new Map<number, { times: number; kinds: WeakKind[]; hands: (Hand | null)[] }>()
  for (const run of those) {
    for (const measure of flaggedMeasures(run)) {
      const entry = flagged.get(measure) ?? { times: 0, kinds: [], hands: [] }
      entry.times += 1
      const spot = run.spots?.find((item) => item.measure === measure)
      if (spot) {
        entry.kinds.push(spot.kind)
        entry.hands.push(spot.hand)
      }
      flagged.set(measure, entry)
    }
  }
  const troubles = [...flagged.entries()]
    .map(([measure, entry]): DayTrouble => ({ measure, times: entry.times, kind: mostCommon(entry.kinds), hand: mainHand(entry.hands) }))
    .sort((a, b) => b.times - a.times || a.measure - b.measure)
    .slice(0, 3)
  const fixed = [...flagged.keys()]
    .filter((measure) => {
      const latest = todays.find((run) => reachedMeasure(run, measure))
      return latest !== undefined && !flaggedMeasures(latest).includes(measure)
    })
    .sort((a, b) => a - b)
  return {
    daysAgo: today - day,
    takes: those.length,
    best: Math.max(...those.map((run) => run.hitRate)),
    troubles,
    fixed,
  }
}

// ---------------------------------------------------------------- today's plan

export interface Prescription {
  start: number
  end: number
  hands: HandSelection
  mode: PracticeMode
  /** Tempo to set. Null keeps the current one. */
  bpm: number | null
  /** One sentence: what to do and why. */
  why: string
}

/** Consecutive measures from `from` that pass `keep`, at most `cap` long. */
function stretch(measures: readonly number[], from: number, keep: (measure: number) => boolean, cap = BLOCK): { start: number; end: number } {
  const at = measures.indexOf(from)
  let end = from
  for (let i = at + 1; i < measures.length && i - at < cap && keep(measures[i]); i += 1) end = measures[i]
  return { start: from, end }
}

function clampBpm(bpm: number): number {
  return Math.min(200, Math.max(40, Math.round(bpm)))
}

/** The plan for a recurring weak passage: the kind of problem picks the mode, the hand, and the tempo. */
function fixPlan(runs: readonly CoachRun[], start: number, end: number): Prescription {
  const kinds: WeakKind[] = []
  const hands: (Hand | null)[] = []
  let lastBpm: number | null = null
  for (let measure = start; measure <= end; measure += 1) {
    for (const run of runs.filter((item) => reachedMeasure(item, measure)).slice(0, 10)) {
      const spot = run.spots?.find((item) => item.measure === measure)
      if (spot) {
        kinds.push(spot.kind)
        hands.push(spot.hand)
      }
      if (lastBpm == null && run.bpm != null) lastBpm = run.bpm
    }
  }
  // Runs saved before kinds were kept only know the measure went wrong.
  const kind = mostCommon(kinds) ?? 'wrong'
  const hand = mainHand(hands)
  const where = barsText(start, end)
  if (kind === 'wrong' || kind === 'stall') {
    const what = kind === 'wrong' ? '错音最多' : '卡顿最多，多半是找键跟不上'
    return {
      start,
      end,
      hands: hand ?? 'both',
      mode: 'wait',
      bpm: null,
      why: hand
        ? `${where}${HAND_ZH[hand]}${what}。先只弹${HAND_ZH[hand]}，用「等我」把音认熟，再合手。`
        : `${where}${what}。用「等我」慢慢弹，看清每个音再按。`,
    }
  }
  const bpm = lastBpm != null ? clampBpm(lastBpm * SLOWER) : null
  const tempo = bpm != null ? `用 ${bpm} BPM ` : '放慢速度'
  const why = {
    slow: `${where}一到这里就放慢：手指还不熟。${tempo}跟着节拍器循环，熟了再提速。`,
    uneven: `${where}节奏不均。${tempo}跟着节拍器慢慢弹，长短音弹准。`,
    timing: `${where}踩拍不准。${tempo}跟着节拍器循环。`,
  }[kind]
  return { start, end, hands: 'both', mode: 'rhythm', bpm, why }
}

/**
 * What to practise today, in order of need: a passage that keeps going wrong, a learned one
 * that slipped, one not played for days, the next unplayed passage, and finally the next
 * stage up (等我 → 自由拍 → 跟拍 → faster). Passages cover whole phrases counted from `origin`,
 * the first full bar. Null before the piece has any saved run.
 */
export function planToday(runs: readonly CoachRun[], measures: readonly number[], now: number, oneHanded = false, origin = measures[0]): Prescription | null {
  if (runs.length === 0 || measures.length === 0) return null
  const inPiece = new Set(measures)
  const firstBar = measures[0]
  const lastBar = measures[measures.length - 1]
  const trouble = troubleSpots(runs).filter((spot) => inPiece.has(spot.measure))
  if (trouble.length > 0) {
    const bad = new Set(trouble.map((spot) => spot.measure))
    const focus = trouble[0].measure
    // Grow over neighbouring trouble on both sides, so 12 and 13 are one passage.
    let start = focus
    while (bad.has(start - 1) && focus - start + 1 < BLOCK) start -= 1
    const { end } = stretch(measures, focus, (measure) => bad.has(measure), BLOCK - (focus - start))
    // The sentence names the bars that go wrong; the loop covers their phrases, so they are played in context.
    return { ...fixPlan(runs, start, end), ...phraseAround(start, end, firstBar, lastBar, origin) }
  }

  const progress = measureProgress(runs, measures, now, oneHanded)
  const byMeasure = new Map(progress.map((item) => [item.measure, item]))
  const first = (test: (item: MeasureProgress) => boolean) => progress.find(test)?.measure
  const block = (from: number, test: (item: MeasureProgress) => boolean, cap = BLOCK) => {
    const { start, end } = stretch(measures, from, (measure) => test(byMeasure.get(measure)!), cap)
    return phraseSpan(start, end, firstBar, lastBar, origin)
  }

  const slipped = first((item) => item.slipped)
  if (slipped != null) {
    const { start, end } = block(slipped, (item) => item.slipped)
    return { start, end, hands: 'both', mode: 'wait', bpm: null, why: `${barsText(start, end)}之前弹好了，最近又出错。用「等我」重新过一遍。` }
  }
  const due = first((item) => item.due)
  if (due != null) {
    const { start, end } = block(due, (item) => item.due, 8)
    const days = byMeasure.get(due)?.idleDays ?? REVIEW_DAYS
    return { start, end, hands: 'both', mode: 'free', bpm: null, why: `${barsText(start, end)}已经 ${days} 天没弹了。先用「自由拍」完整过一遍，看还记不记得。` }
  }
  const fresh = first((item) => item.stage <= 1)
  if (fresh != null) {
    const { start, end } = block(fresh, (item) => item.stage <= 1)
    const started = byMeasure.get(fresh)?.stage === 1
    return {
      start,
      end,
      hands: 'both',
      mode: 'wait',
      bpm: null,
      why: started ? `${barsText(start, end)}还没有完整弹对过。用「等我」双手弹熟。` : `接着学新的：${barsText(start, end)}。先用「等我」弹熟。`,
    }
  }
  const waitOnly = first((item) => item.stage === 2)
  if (waitOnly != null) {
    const { start, end } = block(waitOnly, (item) => item.stage === 2, 8)
    return { start, end, hands: 'both', mode: 'free', bpm: null, why: `${barsText(start, end)}在「等我」里已经干净。试试用「自由拍」不停顿地连起来弹。` }
  }
  const flowing = first((item) => item.stage === 3)
  if (flowing != null) {
    const { start, end } = block(flowing, (item) => item.stage === 3, 8)
    return { start, end, hands: 'both', mode: 'rhythm', bpm: null, why: `${barsText(start, end)}能连贯弹了。下一步用「跟拍」跟着节拍器弹。` }
  }
  const best = Math.max(0, ...runs.filter((run) => run.mode === 'rhythm' && run.bpm != null && flaggedMeasures(run).length === 0).map((run) => run.bpm!))
  const bpm = best > 0 ? clampBpm(best + SPEED_STEP) : null
  return {
    start: measures[0],
    end: measures[measures.length - 1],
    hands: 'both',
    mode: 'rhythm',
    bpm,
    why: bpm != null ? `整首都能合拍了。速度加到 ${bpm} BPM 试试。` : '整首都能合拍了。试着加快一点速度。',
  }
}

// ---------------------------------------------------------------- history by day

export interface DayTotal {
  day: number
  /** Like 12月1日. */
  date: string
  takes: number
  pieces: number
  best: number
  mean: number
}

/** Takes, pieces and hit rates per practice day, newest day first. */
export function dailyTotals(runs: readonly (CoachRun & { pieceId: string })[], limit = 14): DayTotal[] {
  const days = new Map<number, (CoachRun & { pieceId: string })[]>()
  for (const run of runs) {
    const day = practiceDay(run.createdAt)
    days.set(day, [...(days.get(day) ?? []), run])
  }
  return [...days.entries()]
    .sort((a, b) => b[0] - a[0])
    .slice(0, limit)
    .map(([day, those]) => {
      const date = new Date(day * DAY_MS)
      return {
        day,
        date: `${date.getUTCMonth() + 1}月${date.getUTCDate()}日`,
        takes: those.length,
        pieces: new Set(those.map((run) => run.pieceId)).size,
        best: Math.max(...those.map((run) => run.hitRate)),
        mean: those.reduce((sum, run) => sum + run.hitRate, 0) / those.length,
      }
    })
}
