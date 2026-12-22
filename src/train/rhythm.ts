import type { Judgement, ScoreNote } from '../judge/types'
import { Judge, isOnTime } from '../judge/judge'
import { summarize, type BeatBreakdown, type RunSummary } from '../report/summary'
import type { TimeSignature } from '../score/parseMusicXml'
import { RHYTHM_LEVELS, rhythmLevel } from './curriculum'
import { generateRhythmLine, type BuiltExercise } from './generate'
import { materialize, TICKS, type WrittenNote, type WrittenScore } from './musicXml'
import { timingForExercise } from './timing'
import { mulberry32, pickOne } from './rng'

export { RHYTHM_LEVELS, rhythmLevel, isOnTime }

export function generateRhythm(levelId: number, seed: number, bars = 4): BuiltExercise {
  return generateRhythmLine(levelId, seed, bars)
}

export interface RhythmBuild {
  title: string
  xml: string
  notes: ScoreNote[]
  time: TimeSignature
  level: number
}

function finish(title: string, time: TimeSignature, notes: WrittenNote[]): RhythmBuild {
  const score: WrittenScore = {
    title,
    fifths: 0,
    time,
    staves: notes.some((note) => note.hand === 'L') ? 2 : 1,
    clef: notes.some((note) => note.hand === 'L') ? 'grand' : 'treble',
    notes,
  }
  const built = materialize(score)
  return { title, xml: built.xml, notes: built.notes, time, level: 0 }
}

/** Harris: pulse in one hand, the rhythm in the other. */
export function generateHandsRhythm(seed: number, bars = 2): RhythmBuild {
  const rng = mulberry32(seed)
  const notes: WrittenNote[] = []
  for (let measure = 1; measure <= bars; measure += 1) {
    const right = pickOne(rng, [
      [6, 6, 6, 6, 6, 6, 6, 6],
      [6, 6, 12, 6, 6, 12],
      [12, 6, 6, 12, 6, 6],
    ])
    for (const ticks of right) notes.push({ pitch: 72, ticks, hand: 'R', measure })
    const left = pickOne(rng, [
      [12, 12, 12, 12],
      [24, 24],
      [12, 12, 24],
    ])
    for (const ticks of left) notes.push({ pitch: 48, ticks, hand: 'L', measure })
  }
  return finish('双手节奏', { beats: 4, beatType: 4 }, notes)
}

/** RCM: the left hand keeps the beat while the right hand plays the rhythm. */
export function generatePulseAndRhythm(levelId: number, seed: number): RhythmBuild {
  const line = generateRhythmLine(levelId, seed, 2)
  const beat = 12
  const perBar = Math.round(line.time.beats * (4 / line.time.beatType) * beat)
  const notes: WrittenNote[] = line.notes.map((note) => ({
    pitch: note.pitch,
    ticks: Math.round(note.duration * TICKS),
    hand: 'R' as const,
    measure: note.measure,
  }))
  const measures = new Set(notes.map((note) => note.measure))
  for (const measure of measures) {
    for (let tick = 0; tick < perBar; tick += beat) notes.push({ pitch: 48, ticks: beat, hand: 'L', measure })
  }
  return finish('拍加节奏', line.time, notes)
}

export function generatePulse(subdivision: 'quarter' | 'eighth', bars = 4): RhythmBuild {
  const ticks = subdivision === 'quarter' ? 12 : 6
  const notes: WrittenNote[] = []
  for (let measure = 1; measure <= bars; measure += 1) {
    for (let used = 0; used < 48; used += ticks) notes.push({ pitch: 71, ticks, hand: 'R', measure })
  }
  return finish(subdivision === 'quarter' ? '跟拍 四分' : '跟拍 八分', { beats: 4, beatType: 4 }, notes)
}

export type OffbeatPattern = 'pure' | 'switch' | 'hands-off' | 'sixteenth'

export interface OffbeatSpec {
  id: OffbeatPattern
  label: string
  hint: string
  twoHands: boolean
}

export const OFFBEAT_PATTERNS: OffbeatSpec[] = [
  {
    id: 'pure',
    label: '纯反拍',
    hint: '正拍休止、反拍（&）落键。嘴里念“1 & 2 &”，只在 & 落下。',
    twoHands: false,
  },
  {
    id: 'switch',
    label: '正反切换',
    hint: '第 1 小节全八分建网 → 第 2 小节纯反拍 → 第 3 小节切分 → 第 4 小节回八分，切换时绝不降速。',
    twoHands: false,
  },
  {
    id: 'hands-off',
    label: '左手稳拍·右手反拍',
    hint: '左手全程稳踩四分拍，右手从正拍 → 全八分 → 纯反拍切换，体会左右手像乒乓球交替（左-右-左-右）。中央 C 以上算右手，以下算左手。',
    twoHands: true,
  },
  {
    id: 'sixteenth',
    label: '十六分反拍',
    hint: '专练附点八+十六（1 - - a）和小切分（1 e - a），把最后一个十六分靠向下一拍，避免弹平变成八分。',
    twoHands: false,
  },
]

function pushBeatEvents(
  notes: WrittenNote[],
  measure: number,
  hand: 'R' | 'L',
  pitch: number,
  pattern: readonly { ticks: number; rest?: boolean }[],
): void {
  for (const item of pattern) {
    notes.push({ pitch: item.rest ? null : pitch, ticks: item.ticks, hand, measure })
  }
}

/** Targeted drills for off-beat (&) and 16th-note subdivisions. */
export function generateOffbeat(pattern: OffbeatPattern, seed = 1): RhythmBuild {
  const rng = mulberry32(seed + 17)
  const notes: WrittenNote[] = []
  const time: TimeSignature = { beats: 4, beatType: 4 }
  const off = [{ ticks: 6, rest: true }, { ticks: 6 }]
  const pair = [{ ticks: 6 }, { ticks: 6 }]
  const beat = [{ ticks: 12 }]
  const sync = [{ ticks: 6 }, { ticks: 12 }, { ticks: 6 }]

  if (pattern === 'hands-off') {
    for (let measure = 1; measure <= 4; measure += 1) {
      for (let b = 0; b < 4; b += 1) notes.push({ pitch: 48, ticks: 12, hand: 'L', measure })
    }
    // Bar 1: on-beat quarters together
    for (let b = 0; b < 4; b += 1) pushBeatEvents(notes, 1, 'R', 72, beat)
    // Bar 2: steady eighths in RH
    for (let b = 0; b < 4; b += 1) pushBeatEvents(notes, 2, 'R', 72, pair)
    // Bar 3: pure off-beats in RH against steady LH quarters
    for (let b = 0; b < 4; b += 1) pushBeatEvents(notes, 3, 'R', 72, off)
    // Bar 4: two off-beats then eighths resolving on beat 4
    pushBeatEvents(notes, 4, 'R', 72, off)
    pushBeatEvents(notes, 4, 'R', 72, off)
    pushBeatEvents(notes, 4, 'R', 72, pair)
    pushBeatEvents(notes, 4, 'R', 72, beat)
    return finish('反拍 · 左手稳拍右手反拍', time, notes)
  }

  if (pattern === 'switch') {
    for (let b = 0; b < 4; b += 1) pushBeatEvents(notes, 1, 'R', 71, pair)
    for (let b = 0; b < 4; b += 1) pushBeatEvents(notes, 2, 'R', 71, off)
    pushBeatEvents(notes, 3, 'R', 71, sync)
    pushBeatEvents(notes, 3, 'R', 71, sync)
    for (let b = 0; b < 3; b += 1) pushBeatEvents(notes, 4, 'R', 71, pair)
    pushBeatEvents(notes, 4, 'R', 71, beat)
    return finish('反拍 · 正反切换', time, notes)
  }

  if (pattern === 'sixteenth') {
    const dotted = [{ ticks: 9 }, { ticks: 3 }]
    const off16 = [{ ticks: 3 }, { ticks: 6 }, { ticks: 3 }]
    const ess = [{ ticks: 6 }, { ticks: 3 }, { ticks: 3 }]
    const barsPool = [
      [dotted, dotted, pair, beat],
      [dotted, pair, dotted, beat],
      [off16, pair, off16, beat],
      [ess, dotted, ess, beat],
      [dotted, off16, pair, beat],
    ]
    for (let measure = 1; measure <= 4; measure += 1) {
      const cells = measure === 1 ? barsPool[0]! : pickOne(rng, barsPool)
      for (const cell of cells) pushBeatEvents(notes, measure, 'R', 71, cell)
    }
    return finish('反拍 · 十六分反拍', time, notes)
  }

  // 'pure': rest-8th + 8th patterns with occasional anchor beats varied by seed.
  const barsPool = [
    [beat, off, off, off],
    [off, off, off, off],
    [pair, off, pair, off],
    [off, off, pair, off],
    [off, pair, off, beat],
  ]
  for (let measure = 1; measure <= 4; measure += 1) {
    const cells =
      measure === 1
        ? barsPool[0]!
        : measure === 2
          ? barsPool[1]!
          : measure === 4
            ? [off, off, off, beat]
            : pickOne(rng, barsPool.slice(1))
    for (const cell of cells) pushBeatEvents(notes, measure, 'R', 71, cell)
  }
  return finish('反拍 · 纯反拍', time, notes)
}

export type PolyrhythmPattern = '3v2-slow' | '3v2' | '2v3' | '4v3'

export interface PolyrhythmSpec {
  id: PolyrhythmPattern
  label: string
  hint: string
  recommendedBpm: number
}

export const POLYRHYTHM_PATTERNS: PolyrhythmSpec[] = [
  {
    id: '3v2-slow',
    label: '3对2（慢）',
    hint: '每小节两拍做一轮 3 对 2：右手 3 个四分三连音，左手 2 个四分音符。口诀：合 - 右 - 左 - 右。中央 C 以上算右手，以下算左手。',
    recommendedBpm: 66,
  },
  {
    id: '3v2',
    label: '3对2（一拍）',
    hint: '每一拍里右手 3 个八分三连音对左手 2 个八分音符。口诀仍是：合 - 右 - 左 - 右。先用 52–60 BPM 听示范再跟弹。',
    recommendedBpm: 56,
  },
  {
    id: '2v3',
    label: '2对3（换手）',
    hint: '左右手互换：右手稳打 2 个四分音符，左手塞 3 个四分三连音。口诀：合 - 左 - 右 - 左。',
    recommendedBpm: 64,
  },
  {
    id: '4v3',
    label: '4对3',
    hint: '每拍右手 4 个十六分对左手 3 个八分三连音。口诀：合 - 右 - 左 - 右 - 左 - 右，建议从 48–54 BPM 起步。',
    recommendedBpm: 50,
  },
]

function pushTriplet(notes: WrittenNote[], measure: number, hand: 'R' | 'L', pitch: number, ticks: number): void {
  notes.push({ pitch, ticks, hand, measure, triplet: 'start' })
  notes.push({ pitch, ticks, hand, measure, triplet: 'mid' })
  notes.push({ pitch, ticks, hand, measure, triplet: 'stop' })
}

/** Two-hand polyrhythm drills (3:2 slow, 3:2 per beat, 2:3 swapped, and 4:3). */
export function generatePolyrhythm(pattern: PolyrhythmPattern, bars = 4): RhythmBuild {
  const notes: WrittenNote[] = []
  const time: TimeSignature = { beats: 2, beatType: 4 }
  for (let measure = 1; measure <= bars; measure += 1) {
    if (pattern === '3v2-slow') {
      pushTriplet(notes, measure, 'R', 72, 8)
      notes.push({ pitch: 48, ticks: 12, hand: 'L', measure })
      notes.push({ pitch: 48, ticks: 12, hand: 'L', measure })
    } else if (pattern === '2v3') {
      notes.push({ pitch: 72, ticks: 12, hand: 'R', measure })
      notes.push({ pitch: 72, ticks: 12, hand: 'R', measure })
      pushTriplet(notes, measure, 'L', 48, 8)
    } else if (pattern === '3v2') {
      for (let beat = 0; beat < 2; beat += 1) {
        pushTriplet(notes, measure, 'R', 72, 4)
        notes.push({ pitch: 48, ticks: 6, hand: 'L', measure })
        notes.push({ pitch: 48, ticks: 6, hand: 'L', measure })
      }
    } else {
      // 4v3: 4 sixteenths in RH against 3 eighth-note triplets in LH per beat
      for (let beat = 0; beat < 2; beat += 1) {
        for (let i = 0; i < 4; i += 1) notes.push({ pitch: 72, ticks: 3, hand: 'R', measure })
        pushTriplet(notes, measure, 'L', 48, 4)
      }
    }
  }
  const spec = POLYRHYTHM_PATTERNS.find((item) => item.id === pattern)
  return finish(`复合节奏 · ${spec?.label ?? pattern}`, time, notes)
}

export interface PieceRhythmSource {
  notes: readonly ScoreNote[]
  measures: readonly number[]
  time: TimeSignature
}

export function rhythmFromPiece(source: PieceRhythmSource): RhythmBuild {
  const bar = Math.round(source.time.beats * (4 / source.time.beatType) * TICKS)
  const measures = [...new Set(source.measures)].sort((a, b) => a - b)
  const written: WrittenNote[] = []
  measures.forEach((measure, index) => {
    const inMeasure = source.notes.filter((note) => note.measure === measure)
    if (inMeasure.length === 0) return
    const origin = Math.min(...inMeasure.map((note) => note.beat))
    const onsets = [...new Set(inMeasure.map((note) => Math.round((note.beat - origin) * TICKS)))].sort((a, b) => a - b)
    let cursor = 0
    onsets.forEach((start, onsetIndex) => {
      const next = onsets[onsetIndex + 1] ?? bar
      const sounding = inMeasure.filter((note) => Math.round((note.beat - origin) * TICKS) === start)
      const writtenTicks = Math.max(...sounding.map((note) => Math.round(note.duration * TICKS)))
      const ticks = Math.max(3, Math.min(writtenTicks, Math.max(3, next - start)))
      if (start > cursor) written.push({ pitch: null, ticks: start - cursor, hand: 'R', measure: index + 1 })
      written.push({ pitch: 71, ticks, hand: 'R', measure: index + 1 })
      cursor = start + ticks
    })
    if (cursor < bar) written.push({ pitch: null, ticks: bar - cursor, hand: 'R', measure: index + 1 })
  })
  if (written.length === 0) written.push({ pitch: 71, ticks: bar, hand: 'R', measure: 1 })
  return finish('曲目节奏', source.time, written)
}

export function worstMeasures(rows: readonly { measure: number; errors: number; expected: number }[], limit = 4): number[] {
  return [...rows]
    .filter((row) => row.expected > 0 && row.errors > 0)
    .sort((a, b) => b.errors / b.expected - a.errors / a.expected || b.errors - a.errors)
    .slice(0, limit)
    .map((row) => row.measure)
    .sort((a, b) => a - b)
}

export type RhythmMatch = 'any' | 'chosen' | 'hands'

export function rhythmHandPitches(notes: readonly ScoreNote[]): Partial<Record<'R' | 'L', number>> {
  const result: Partial<Record<'R' | 'L', number>> = {}
  for (const note of notes) {
    if (note.hand === 'R' && result.R == null) result.R = note.pitch
    if (note.hand === 'L' && result.L == null) result.L = note.pitch
  }
  return result
}

export function matchRhythmPitch(
  played: number,
  upcoming: readonly ScoreNote[],
  rule: RhythmMatch,
  chosen?: number,
  handPitches?: Partial<Record<'R' | 'L', number>>,
): number {
  if (upcoming.length === 0) return played
  if (rule === 'any') return upcoming[0]?.pitch ?? played
  if (rule === 'chosen') return chosen != null && played === chosen ? (upcoming[0]?.pitch ?? played) : played
  const hand = played >= 60 ? 'R' : 'L'
  return upcoming.find((note) => note.hand === hand)?.pitch ?? handPitches?.[hand] ?? played
}

export interface PlayedTap {
  pitch: number
  timeMs: number
}

export function scoreRhythm(notes: readonly ScoreNote[], played: readonly PlayedTap[], bpm: number, rule: RhythmMatch, chosen?: number): RunSummary {
  const timing = timingForExercise([...notes], bpm, 1)
  const judge = new Judge([...notes], { bpm, earlyMs: timing.earlyMs, lateMs: timing.lateMs })
  const handPitches = rule === 'hands' ? rhythmHandPitches(notes) : undefined
  for (const tap of [...played].sort((a, b) => a.timeMs - b.timeMs)) {
    const pitch = matchRhythmPitch(tap.pitch, judge.upcoming(), rule, chosen, handPitches)
    judge.push({ pitch, velocity: 90, timeMs: tap.timeMs, type: 'on' })
  }
  const end = played.reduce((max, tap) => Math.max(max, tap.timeMs), 0)
  judge.advanceTo(end + timing.lateMs + 1)
  return summarize([...notes], judge.judgements, timing.perfectMs)
}

export function onTimeRate(summary: RunSummary): number {
  if (summary.expected === 0) return 0
  return summary.perfects / summary.expected
}

export function pitchAccuracy(summary: RunSummary): number {
  if (summary.expected === 0) return 0
  return summary.hits / summary.expected
}

export interface MeasureTiming {
  measure: number
  /** Played minus written, in ms, one per note that was hit. */
  offsets: number[]
  missed: number
}

export interface TimingReadout {
  /** A few plain sentences that say what to fix first. */
  lines: string[]
  measures: MeasureTiming[]
  perfectMs: number
  /** On-beat vs off-beat timing split when the exercise contains off-beat notes. */
  breakdown?: BeatBreakdown
}

/** Turns a take into one row of offsets per bar and a short verdict, instead of one line per note. */
export function readTiming(notes: readonly ScoreNote[], judgements: readonly Judgement[], perfectMs: number): TimingReadout {
  const hitOffset = new Map<string, number>()
  for (const item of judgements) {
    if (item.result === 'hit' && item.noteId && item.offsetMs != null) hitOffset.set(item.noteId, item.offsetMs)
  }
  const rows = new Map<number, MeasureTiming>()
  for (const note of notes) {
    if (note.optional) continue
    const row = rows.get(note.measure) ?? { measure: note.measure, offsets: [], missed: 0 }
    rows.set(note.measure, row)
    const offset = hitOffset.get(note.id)
    if (offset == null) row.missed += 1
    else row.offsets.push(offset)
  }
  const measures = [...rows.values()].sort((a, b) => a.measure - b.measure)
  const all = measures.flatMap((row) => row.offsets)
  const missed = measures.reduce((sum, row) => sum + row.missed, 0)
  const breakdown = summarize([...notes], judgements, perfectMs).beatBreakdown
  if (all.length === 0) return { lines: ['一个音都没接上。等预备拍数完，跟着下一声“嗒”进。'], measures, perfectMs, breakdown }

  const mean = all.reduce((sum, value) => sum + value, 0) / all.length
  const spread = Math.sqrt(all.reduce((sum, value) => sum + (value - mean) ** 2, 0) / all.length)
  const lines: string[] = []
  if (Math.abs(mean) > perfectMs / 2) {
    lines.push(mean > 0 ? `整体偏晚 ${Math.round(mean)} ms，按早一点。` : `整体偏早 ${Math.round(-mean)} ms，等一下再按。`)
  }
  if (spread > perfectMs * 0.6) lines.push(`忽早忽晚（前后差约 ${Math.round(spread)} ms）。放慢速度，先求每一下都一样。`)
  if (breakdown && breakdown.onBeat.judged > 0 && breakdown.offBeat.judged > 0) {
    const onRate = breakdown.onBeat.perfects / breakdown.onBeat.judged
    const offRate = breakdown.offBeat.perfects / breakdown.offBeat.judged
    const offMean = breakdown.offBeat.meanOffsetMs
    if (onRate - offRate >= 0.15) {
      const bias =
        offMean != null && Math.abs(offMean) > perfectMs * 0.35
          ? `，反拍平均${offMean > 0 ? '偏晚' : '偏早'} ${Math.round(Math.abs(offMean))} ms`
          : ''
      lines.push(`反拍比正拍弱（正拍准时 ${Math.round(onRate * 100)}%，反拍 ${Math.round(offRate * 100)}%${bias}）。`)
    } else if (
      offMean != null &&
      Math.abs(offMean) > perfectMs * 0.5 &&
      (breakdown.onBeat.meanOffsetMs == null || Math.abs(offMean - breakdown.onBeat.meanOffsetMs) > 25)
    ) {
      lines.push(`反拍平均${offMean > 0 ? '偏晚' : '偏早'} ${Math.round(Math.abs(offMean))} ms，重点盯两拍正中间。`)
    }
  }
  // Praise only a take that was played. One lucky hit among misses is not steady playing.
  if (lines.length === 0 && missed === 0) lines.push('又准又稳。')
  else if (lines.length === 0 && all.length > missed) lines.push('打中的都准，差在漏掉的音。')
  if (missed > 0) lines.push(`漏了 ${missed} 个音。`)
  const off = (row: MeasureTiming) => row.missed + row.offsets.filter((value) => Math.abs(value) > perfectMs).length
  const worst = measures.reduce((best, row) => (off(row) > off(best) ? row : best), measures[0]!)
  if (measures.length > 1 && off(worst) >= 2) lines.push(`第 ${worst.measure} 小节最乱，可以单独练。`)
  return { lines, measures, perfectMs, breakdown }
}
