import Dexie, { type Table } from 'dexie'
import type { Judgement, PlayedEvent, ScoreNote } from '../judge/types'
import type { HandSelection } from '../modes/hands'
import type { PracticeMode } from '../modes/practiceMode'
import type { RunSummary } from '../report/summary'
import type { SavedSlip, SavedSpot, WeakSpot } from '../report/weakSpots'
import type { SheetAnnotations } from '../score/annotations'
import type { MetronomeMode } from '../transport/metronome'

export interface SettingsRecord {
  id: 'app'
  bpm: number
  hands: HandSelection
  mode: PracticeMode
  latencyOffsetMs: number
  lastLibraryId?: string
  /** Keep serving the next item in the same level after each exercise. Default on. */
  continuous?: boolean
  /** Piano sampler through the MIDI keyboard. Off when the keyboard has its own speaker. */
  monitor?: boolean
  /** Play the other hand during rhythm practice. */
  accompany?: boolean
  muted?: boolean
  pianoVolume?: number
  /** Piano recordings: 'light' loads fast, 'full' has more strikes and longer tails. Light when omitted. */
  pianoSet?: 'light' | 'full'
  /** A score that prints no pedal is played with a pedal changed every bar. Default on. */
  autoPedal?: boolean
  metroVolume?: number
  /** Metronome click pattern: quarter beats, 8th/16th subdivisions, or off-beat (&) only. */
  metroMode?: MetronomeMode
  /** On-screen keyboard stays open. Collapsed when omitted. */
  keyboardOpen?: boolean
  /** 1 fits the score to the width. */
  scoreZoom?: number
  /** A loaded piece opens score-first with the practice tools hidden. Default on. */
  focusMode?: boolean
  /** Wait mode: a wrong pitch rewinds to the first note of the measure. Default on. */
  resetOnError?: boolean
  /** Practice counts the strikes printed marks imply, not just the noteheads. Default off. */
  honorMarks?: boolean
  /** Wait mode: a long pause on one attack writes its note names on the sheet. Default on. */
  stallHints?: boolean
}

export interface RunRecord {
  id?: number
  pieceId: string
  title?: string
  createdAt: number
  hitRate: number
  meanOffsetMs: number | null
  mode: PracticeMode
  errorsPerMeasure?: { measure: number; errors: number; expected: number; played?: number; left?: number; right?: number }[]
  /** Tempo the run was played at. Missing on runs saved before it was recorded. */
  bpm?: number
  hands?: HandSelection
  /** First and last bar that had a judged note. */
  measures?: { start: number; end: number }
  /** Free-tempo continuity score in [0, 1]. */
  fluency?: number | null
  /** Free-tempo rhythm proportion stability score in [0, 1]. */
  stability?: number | null
  /** Measures the report flagged as weak spots, so later runs can tell which keep coming back. */
  weakMeasures?: number[]
  /** The same weak spots with what went wrong and in which hand. Missing on older runs. */
  spots?: SavedSpot[]
  /** Wrong keys with the notes they were meant for (wait mode). Missing on older runs. */
  slips?: SavedSlip[]
}

export type UserLevel = '' | 'L1' | 'L2' | 'L3' | 'L4' | 'L5'

export interface SavedScore {
  id?: number
  title: string
  xml: string
  createdAt: number
  /** Optional shelf grade. Empty means the user has not graded it. */
  level?: UserLevel
  /** Free label such as 流行 or 练习. */
  tag?: string
}

export type TrainMode = 'sight-flash' | 'sight-phrase' | 'rhythm' | 'rhythm-hands' | 'rhythm-offbeat' | 'rhythm-poly' | 'pulse' | 'rhythm-piece' | 'scale' | 'chord' | 'finger'

export interface TrainRunRecord {
  id?: number
  mode: TrainMode
  level: number
  createdAt: number
  pitchAccuracy: number
  onTimeRate: number
  meanOffsetMs: number | null
  spreadMs: number | null
  bpm: number
  scoredTiming: boolean
  /** Latency calibration the take was judged with. Missing on older runs. */
  latencyOffsetMs?: number
  hand?: 'R' | 'L' | 'both'
  seed?: number
  firstAttempt?: boolean
  curriculum?: number
  /** Stable 题库 id, so a redo is not a new piece. */
  itemId?: string
  /** Technique drills: spread of neighbour intervals around the player's pulse, in percent. */
  unevenPct?: number | null
  /** Technique drills: standard deviation of key velocity. Null without velocity data. */
  velocitySpread?: number | null
}

/** Loop settings of a piece. The passage itself is not kept, so a piece always opens whole. */
export interface PracticeRangeRecord {
  pieceId: string
  loops: number
  ramp: boolean
  /** A clean loop pass adds the next phrase to the passage. Missing means on. */
  grow?: boolean
}

export interface BankMarkRecord {
  id: string
  clean: boolean
  at: number
}

export interface PitchStatRecord {
  pitch: number
  seen: number
  errors: number
  reactionMs: number
  reactionCount: number
}

/**
 * One judged pass with everything needed to replay it through a newer judge: the notes it
 * was judged against, the raw key events on the engine's clock, and the settings. Takes wait
 * here until the server has them; the server, not this table, is where they are kept.
 */
export interface TakeRecord {
  /** Shape of this record. Bump it when fields change meaning. */
  v: 1
  id: string
  /** Random per browser, so one player's takes can be told from a friend's. */
  device: string
  name?: string
  /** Git commit the page was built from, so results can be tied to an algorithm version. */
  build: string
  createdAt: number
  pieceId: string
  title?: string
  mode: PracticeMode
  bpm: number
  hands: HandSelection
  latencyOffsetMs: number
  resetOnError: boolean
  honorMarks: boolean
  span: { startBeat: number; endBeat: number }
  /** Score beat the shifted notes count from. */
  originBeat: number
  countInBeats: number
  windows: { earlyMs: number; lateMs: number; perfectMs: number }
  /** 'loop' is one pass of a loop that went on to the next pass. */
  end: 'done' | 'stop' | 'loop'
  /** Pass number within a loop session, from 0. */
  pass: number
  notes: ScoreNote[]
  /** Key presses and releases while the take ran, including the count-in. */
  events: PlayedEvent[]
  judgements: Judgement[]
  /** What the player was shown, so advice can later be checked against what came next. */
  summary: RunSummary
  weakSpots: WeakSpot[]
  /** Sustain pedal changes on the same clock as `events`. Only a MIDI keyboard sends them. */
  pedal?: { timeMs: number; down: boolean }[]
  /** What else was going on, so its effect on the result can be checked later. */
  context?: TakeContext
  /** A 训练 drill rather than a library piece: which drill, level and 题库 item it was. */
  train?: Pick<TrainRunRecord, 'mode' | 'level' | 'itemId' | 'seed' | 'firstAttempt' | 'curriculum'>
}

export interface TakeContext {
  /** The passage, hands and mode were the coach's plan, unchanged. */
  fromPlan: boolean
  /** Milliseconds since this piece's demo last played, or null when it has not played since the piece was opened. */
  demoAgoMs: number | null
  /** Wait mode: whether note names show after a long pause, and how often they showed in this take. */
  stallHints: boolean
  hintsShown: number
  /** The other hand played along. */
  accompany: boolean
}

export interface AnnotationRecord extends SheetAnnotations {
  pieceId: string
  updatedAt: number
}

class PracticeDB extends Dexie {
  settings!: Table<SettingsRecord, string>
  runs!: Table<RunRecord, number>
  savedScores!: Table<SavedScore, number>
  trainRuns!: Table<TrainRunRecord, number>
  pitchStats!: Table<PitchStatRecord, number>
  ranges!: Table<PracticeRangeRecord, string>
  bankMarks!: Table<BankMarkRecord, string>
  outbox!: Table<TakeRecord, string>
  annotations!: Table<AnnotationRecord, string>

  constructor() {
    super('note-by-note')
    this.version(1).stores({
      settings: 'id',
      runs: '++id, pieceId, createdAt',
    })
    this.version(2).stores({
      savedScores: '++id, createdAt',
    })
    this.version(3).stores({
      trainRuns: '++id, mode, createdAt, level',
      pitchStats: 'pitch',
    })
    this.version(4).stores({
      ranges: 'pieceId',
    })
    this.version(5).stores({
      bankMarks: 'id',
    })
    this.version(6).stores({
      outbox: 'id',
    })
    this.version(7).stores({
      annotations: 'pieceId',
    })
  }
}

export const db = new PracticeDB()

export async function loadSettings(): Promise<SettingsRecord | undefined> {
  try {
    return await db.settings.get('app')
  } catch {
    return undefined
  }
}

export async function saveSettings(settings: Omit<SettingsRecord, 'id'>): Promise<void> {
  try {
    await db.settings.put({ id: 'app', ...settings })
  } catch {
    // Storage is optional in v1. Practice still runs if IndexedDB is blocked.
  }
}

export async function saveRun(run: Omit<RunRecord, 'id'>): Promise<void> {
  try {
    await db.runs.add(run)
  } catch {
    // Ignore storage failures.
  }
}

export async function saveUserScore(title: string, xml: string): Promise<number | undefined> {
  try {
    return await db.savedScores.add({ title, xml, createdAt: Date.now() })
  } catch {
    return undefined
  }
}

export async function listUserScores(): Promise<SavedScore[]> {
  try {
    const rows = await db.savedScores.toArray()
    rows.sort((a, b) => b.createdAt - a.createdAt)
    return rows
  } catch {
    return []
  }
}

export async function getUserScore(id: number): Promise<SavedScore | undefined> {
  try {
    return await db.savedScores.get(id)
  } catch {
    return undefined
  }
}

export async function updateUserScore(id: number, patch: Partial<Pick<SavedScore, 'title' | 'level' | 'tag'>>): Promise<void> {
  try {
    await db.savedScores.update(id, patch)
  } catch {
    // The list stays as it was if storage is blocked.
  }
}

export async function deleteUserScore(id: number): Promise<void> {
  try {
    await db.savedScores.delete(id)
  } catch {
    // Ignore storage failures.
  }
}

export async function listRuns(): Promise<RunRecord[]> {
  try {
    const rows = await db.runs.toArray()
    rows.sort((a, b) => b.createdAt - a.createdAt)
    return rows
  } catch {
    return []
  }
}

export async function latestRun(pieceId: string): Promise<RunRecord | undefined> {
  return (await recentRuns(pieceId, 1))[0]
}

/** The newest runs of one piece, newest first. */
export async function recentRuns(pieceId: string, limit: number): Promise<RunRecord[]> {
  try {
    const rows = await db.runs.where('pieceId').equals(pieceId).toArray()
    rows.sort((a, b) => b.createdAt - a.createdAt)
    return rows.slice(0, limit)
  } catch {
    return []
  }
}

export async function saveTrainRun(run: Omit<TrainRunRecord, 'id'>): Promise<void> {
  try {
    await db.trainRuns.add(run)
  } catch {
    // Practice still finishes if storage is blocked.
  }
}

export async function listTrainRuns(): Promise<TrainRunRecord[]> {
  try {
    const rows = await db.trainRuns.toArray()
    rows.sort((a, b) => a.createdAt - b.createdAt)
    return rows
  } catch {
    return []
  }
}

export async function listPitchStats(): Promise<PitchStatRecord[]> {
  try {
    return await db.pitchStats.toArray()
  } catch {
    return []
  }
}

export async function loadPracticeRange(pieceId: string): Promise<PracticeRangeRecord | undefined> {
  try {
    return await db.ranges.get(pieceId)
  } catch {
    return undefined
  }
}

export async function savePracticeRange(range: PracticeRangeRecord): Promise<void> {
  try {
    await db.ranges.put(range)
  } catch {
    // The passage can still be practiced if storage is blocked.
  }
}

export async function loadAnnotations(pieceId: string): Promise<SheetAnnotations | undefined> {
  try {
    const record = await db.annotations.get(pieceId)
    return record ? { fingerings: record.fingerings ?? {}, measureNotes: record.measureNotes ?? {} } : undefined
  } catch {
    return undefined
  }
}

export async function saveAnnotations(pieceId: string, annotations: SheetAnnotations): Promise<void> {
  try {
    await db.annotations.put({
      pieceId,
      fingerings: annotations.fingerings,
      measureNotes: annotations.measureNotes,
      updatedAt: Date.now(),
    })
  } catch {
    // Sheet markings stay in memory if storage is blocked.
  }
}

export async function listBankMarks(): Promise<BankMarkRecord[]> {
  try {
    return await db.bankMarks.toArray()
  } catch {
    return []
  }
}

export async function markBankItem(id: string, clean: boolean): Promise<void> {
  try {
    const current = await db.bankMarks.get(id)
    await db.bankMarks.put({ id, clean: Boolean(clean || current?.clean), at: Date.now() })
  } catch {
    // The drill result is still on screen if storage is blocked.
  }
}

export async function rememberPitches(results: readonly { pitch: number; hit: boolean; reactionMs?: number }[]): Promise<void> {
  try {
    await db.transaction('rw', db.pitchStats, async () => {
      for (const result of results) {
        const current = await db.pitchStats.get(result.pitch)
        const next: PitchStatRecord = current ?? { pitch: result.pitch, seen: 0, errors: 0, reactionMs: 0, reactionCount: 0 }
        next.seen += 1
        if (!result.hit) next.errors += 1
        if (result.reactionMs != null) {
          next.reactionMs += result.reactionMs
          next.reactionCount += 1
        }
        await db.pitchStats.put(next)
      }
    })
  } catch {
    // The drill result is still on screen.
  }
}
