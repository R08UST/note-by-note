import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { beatToMs } from '../judge/judge'
import type { Judgement, PlayedEvent, ScoreNote } from '../judge/types'
import { RhythmMode } from '../modes/rhythmMode'
import { WaitMode } from '../modes/waitMode'
import { summarize, type RunSummary } from '../report/summary'
import type { TimeSignature } from '../score/parseMusicXml'
import { quarterBeatsPerMeasure } from '../score/parseMusicXml'
import { MISS_CUSHION_MS, mapPerformanceToTransportMs, toScoreTimeMs } from '../transport/clock'
import { startMetronome, stopMetronome, transportSeconds, type MetronomeMode } from '../transport/metronome'
import { acceptStrictTime, drillBeatState, sameBeatState, type DrillBeatState } from '../train/drillFeedback'
import { timingForExercise } from '../train/timing'
import { holdTip, shortHolds, type Touch } from '../train/touch'
import { scoreColor } from './format'
import type { ScoreHandle } from './ScoreView'

type Engine = WaitMode | RhythmMode
/** Keys within this long after a take ends are taken as the tail of that take, not a retry. */
const RESTART_QUIET_MS = 800
export type DrillTiming = 'wait' | 'strict'
export type DrillFlashes = Record<number, 'hit' | 'wrong' | 'miss' | 'extra'>

/** One finished drill take with what a replay needs: the notes, the raw keys, and the clock they were timed on. */
export interface DrillTake {
  notes: ScoreNote[]
  /** Keys as played, before `match` rewrote them: score time in strict takes, event time in wait takes. */
  events: PlayedEvent[]
  judgements: Judgement[]
  summary: RunSummary
  timing: DrillTiming
  bpm: number
  latencyOffsetMs: number
  countInBeats: number
  windows: { earlyMs: number; lateMs: number; perfectMs: number }
}

interface DrillOptions {
  /** The panel is on screen. Only then does the first key start a take. */
  active: boolean
  notes: ScoreNote[]
  bpm: number
  timing: DrillTiming
  metronome: boolean
  metroMode?: MetronomeMode
  latencyOffsetMs: number
  time: TimeSignature
  level?: number
  countInBars?: number
  scoreRef: RefObject<ScoreHandle | null>
  /** Rewrite a played pitch before the judge sees it. Rhythm drills use this so any key can count. */
  match: (played: number, upcoming: ScoreNote[]) => number
  /** `touches` holds one press per hit note: when, how hard, and when it came up. */
  onDone: (summary: RunSummary, judgements: Judgement[], touches: Touch[], take: DrillTake) => void
  /** Called once the clock is running for a strict take, so sound can be scheduled on it. */
  onStart?: () => void
  /**
   * A key pressed after a take has ended starts it again only when this returns true.
   * The panel says no while it is counting down to the next item, and clears its report when it says yes.
   */
  onKeyRestart?: () => boolean
}

export function useDrill({
  active,
  notes,
  bpm,
  timing,
  metronome,
  metroMode = 'quarter',
  latencyOffsetMs,
  time,
  level = 1,
  countInBars = 1,
  scoreRef,
  match,
  onDone,
  onStart,
  onKeyRestart,
}: DrillOptions) {
  const [status, setStatus] = useState<'idle' | 'countin' | 'playing' | 'finished'>('idle')
  const [judgements, setJudgements] = useState<Judgement[]>([])
  const [last, setLast] = useState<Judgement | null>(null)
  const [flashes, setFlashes] = useState<DrillFlashes>({})
  const [summary, setSummary] = useState<RunSummary | null>(null)
  const [countBeat, setCountBeat] = useState<number | null>(null)
  const [beatState, setBeatState] = useState<DrillBeatState | null>(null)
  const [current, setCurrent] = useState<ScoreNote[]>([])
  const [perfectMs, setPerfectMs] = useState(80)
  /** Report line for long notes let go too early in a strict take, or null. */
  const [holds, setHolds] = useState<string | null>(null)
  const statusRef = useRef(status)
  const engineRef = useRef<Engine | null>(null)
  const judgementsRef = useRef<Judgement[]>([])
  const eventsRef = useRef<PlayedEvent[]>([])
  const windowsRef = useRef({ earlyMs: 0, lateMs: 0, perfectMs: 80 })
  const touchesRef = useRef<Touch[]>([])
  const downRef = useRef<Map<number, Touch>>(new Map())
  const rafRef = useRef(0)
  const flashTimersRef = useRef<number[]>([])
  const beatStateRef = useRef<DrillBeatState | null>(null)
  /** Which timing a key press would start, or null when this drill is off screen. */
  const autoStartRef = useRef<DrillTiming | null>(null)
  autoStartRef.current = active ? timing : null
  const startingRef = useRef(false)
  /** When the last take ended, so a key still ringing out from it does not start the next one. */
  const finishedAtRef = useRef(0)
  const perfectRef = useRef(80)
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  const onStartRef = useRef(onStart)
  onStartRef.current = onStart
  const onKeyRestartRef = useRef(onKeyRestart)
  onKeyRestartRef.current = onKeyRestart
  const matchRef = useRef(match)
  matchRef.current = match
  const runRef = useRef({
    bpm,
    barBeats: 4,
    countInBars: 1,
    countIn: 4,
    timing,
    notes,
    earlyMs: 250,
    firstNoteMs: 0,
    latencyOffsetMs,
  })

  const clearFlashes = () => {
    for (const timer of flashTimersRef.current) window.clearTimeout(timer)
    flashTimersRef.current = []
    setFlashes({})
  }

  const updateBeatState = (next: DrillBeatState | null) => {
    if (sameBeatState(beatStateRef.current, next)) return
    beatStateRef.current = next
    setBeatState(next)
    setCountBeat(next?.phase === 'countin' ? next.countBeat : null)
  }

  const setRunStatus = (next: typeof status) => {
    statusRef.current = next
    setStatus(next)
  }

  const record = useCallback((produced: Judgement[]) => {
    if (produced.length === 0) return
    judgementsRef.current = [...judgementsRef.current, ...produced]
    setJudgements(judgementsRef.current)
    setLast(produced[produced.length - 1] ?? null)
    const livePerfect = perfectRef.current
    for (const item of produced) {
      if (item.noteId) scoreRef.current?.colorNote(item.noteId, scoreColor(item, livePerfect))
      setFlashes((prev) => ({ ...prev, [item.pitch]: item.result }))
      const timer = window.setTimeout(() => {
        setFlashes((prev) => {
          if (prev[item.pitch] !== item.result) return prev
          const next = { ...prev }
          delete next[item.pitch]
          return next
        })
      }, 700)
      flashTimersRef.current.push(timer)
    }
    const engine = engineRef.current
    if (engine) setCurrent(engine.currentNotes())
  }, [scoreRef])

  const recordRef = useRef(record)
  recordRef.current = record

  const finish = (reason: 'done' | 'stop') => {
    if (statusRef.current !== 'playing' && statusRef.current !== 'countin') return
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = 0
    const engine = engineRef.current
    if (engine && runRef.current.timing === 'strict') {
      const now = toScoreTimeMs(transportSeconds() * 1000, runRef.current.countIn, runRef.current.bpm)
      const flushed =
        reason === 'done'
          ? engine.advanceTo(Number.POSITIVE_INFINITY)
          : engine.advanceTo(Math.max(0, now))
      recordRef.current(flushed)
    }
    stopMetronome()
    const report = summarize(runRef.current.notes, judgementsRef.current, perfectRef.current)
    setSummary(report)
    // Strict takes also check that long notes were held. Wait mode has no beat length to hold against.
    const short = reason === 'done' && runRef.current.timing === 'strict' ? shortHolds(runRef.current.notes, touchesRef.current, runRef.current.bpm) : []
    for (const item of short) scoreRef.current?.colorNote(item.noteId, '#c9842a')
    setHolds(holdTip(short))
    setCurrent([])
    updateBeatState(null)
    engineRef.current = null
    finishedAtRef.current = performance.now()
    setRunStatus('finished')
    if (reason === 'done') {
      const run = runRef.current
      onDoneRef.current(report, judgementsRef.current, touchesRef.current, {
        notes: run.notes,
        events: eventsRef.current,
        judgements: judgementsRef.current,
        summary: report,
        timing: run.timing,
        bpm: run.bpm,
        latencyOffsetMs: run.latencyOffsetMs,
        countInBeats: run.timing === 'strict' ? run.countIn : 0,
        windows: windowsRef.current,
      })
    }
  }

  const finishRef = useRef(finish)
  finishRef.current = finish

  const push = useCallback((event: PlayedEvent) => {
    if (statusRef.current === 'playing' || statusRef.current === 'countin') {
      // Kept for analysis on the take's own clock, including releases and keys the judge skips.
      const strict = runRef.current.timing === 'strict'
      const clockMs = strict
        ? toScoreTimeMs(
            mapPerformanceToTransportMs({ eventPerformanceMs: event.timeMs, performanceNowMs: performance.now(), transportSeconds: transportSeconds() }),
            runRef.current.countIn,
            runRef.current.bpm,
          )
        : event.timeMs
      eventsRef.current.push({ ...event, timeMs: clockMs })
    }
    if (event.type === 'off') {
      const touch = downRef.current.get(event.pitch)
      if (touch && touch.offMs == null) touch.offMs = event.timeMs
      downRef.current.delete(event.pitch)
      return
    }
    // Strict mode runs on the audio clock, which the browser keeps frozen until the page has had a real
    // click. MIDI is not a user gesture, so before that click a key cannot start a strict take.
    const auto = autoStartRef.current
    const ended = statusRef.current === 'finished'
    if ((statusRef.current === 'idle' || ended) && (auto === 'wait' || (auto === 'strict' && audioUnlocked()))) {
      // The metronome may still be loading. Keys pressed meanwhile must not start a second take.
      if (startingRef.current) return
      // After a take, a key retries the same item, so the hands can stay on the piano after a miss too.
      if (ended && (performance.now() - finishedAtRef.current < RESTART_QUIET_MS || !onKeyRestartRef.current?.())) return
      startingRef.current = true
      // The first key starts the drill, so hands can stay on the piano. Wait mode also judges that key;
      // strict mode counts in first, so the key that started it is not part of the take.
      void startRef.current().then(() => {
        startingRef.current = false
        if (runRef.current.timing === 'wait' && statusRef.current === 'playing') pushRef.current(event)
      })
      return
    }
    const phase = statusRef.current
    if (phase !== 'playing' && !(phase === 'countin' && runRef.current.timing === 'strict')) return
    const engine = engineRef.current
    if (!engine) return
    let timeMs = 0
    if (runRef.current.timing === 'strict') {
      const transportMs = mapPerformanceToTransportMs({
        eventPerformanceMs: event.timeMs,
        performanceNowMs: performance.now(),
        transportSeconds: transportSeconds(),
      })
      timeMs = toScoreTimeMs(transportMs, runRef.current.countIn, runRef.current.bpm)
      // Accept an early entrance inside the first note's window even if the count-in frame has not flipped yet.
      if (!acceptStrictTime(timeMs, runRef.current.firstNoteMs, runRef.current.earlyMs, runRef.current.latencyOffsetMs)) return
    }
    const pitch = matchRef.current(event.pitch, engine.currentNotes())
    const produced = engine.push({ ...event, pitch, timeMs })
    if (produced.length === 0) return
    const hit = produced.find((item) => item.result === 'hit' && item.noteId)
    if (hit?.noteId) {
      const touch: Touch = { noteId: hit.noteId, onMs: event.timeMs, velocity: event.velocity }
      touchesRef.current = [...touchesRef.current, touch]
      downRef.current.set(event.pitch, touch)
    }
    recordRef.current(produced)
    if (runRef.current.timing === 'wait') scoreRef.current?.setBeat(engine.cursorBeat() ?? 0)
    if (engine.done()) finishRef.current('done')
  }, [scoreRef])
  const pushRef = useRef(push)
  pushRef.current = push

  useEffect(() => {
    statusRef.current = 'idle'
    engineRef.current = null
    judgementsRef.current = []
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = 0
    stopMetronome()
    clearFlashes()
    setStatus('idle')
    setJudgements([])
    setLast(null)
    setSummary(null)
    setHolds(null)
    beatStateRef.current = null
    setBeatState(null)
    setCountBeat(null)
    setCurrent([])
  }, [notes])

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      for (const timer of flashTimersRef.current) window.clearTimeout(timer)
      stopMetronome()
    }
  }, [])

  const start = async () => {
    if (notes.length === 0 || statusRef.current === 'playing' || statusRef.current === 'countin') return
    stopMetronome()
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = 0
    clearFlashes()
    judgementsRef.current = []
    eventsRef.current = []
    touchesRef.current = []
    downRef.current = new Map()
    setJudgements([])
    setLast(null)
    setSummary(null)
    setHolds(null)
    const windows = timingForExercise(notes, bpm, level)
    perfectRef.current = windows.perfectMs
    windowsRef.current = windows
    setPerfectMs(windows.perfectMs)
    const barBeats = quarterBeatsPerMeasure(time)
    const countIn = barBeats * countInBars
    const firstBeat = notes.reduce((min, note) => Math.min(min, note.beat), Number.POSITIVE_INFINITY)
    const firstNoteMs = Number.isFinite(firstBeat) ? beatToMs(firstBeat, bpm) : 0
    runRef.current = {
      bpm,
      barBeats,
      countInBars,
      countIn,
      timing,
      notes,
      earlyMs: windows.earlyMs,
      firstNoteMs,
      latencyOffsetMs,
    }
    const engine: Engine =
      timing === 'wait'
        ? new WaitMode(notes)
        : new RhythmMode(notes, { bpm, latencyOffsetMs, earlyMs: windows.earlyMs, lateMs: windows.lateMs })
    engineRef.current = engine
    scoreRef.current?.prepare('both', engine.cursorBeat() ?? 0)
    setCurrent(engine.currentNotes())
    if (timing === 'wait') {
      updateBeatState(null)
      if (metronome) await startMetronome(bpm, barBeats, true, undefined, metroMode, 0)
      if (engineRef.current !== engine) return
      setRunStatus('playing')
      return
    }
    setRunStatus('countin')
    updateBeatState(drillBeatState(-(countIn * (60_000 / bpm)), bpm, barBeats, countInBars))
    await startMetronome(bpm, barBeats, metronome, undefined, metroMode, countIn)
    const phase: string = statusRef.current
    if (phase !== 'countin' || engineRef.current !== engine) {
      // The take was reset while the click was loading. Don't leave the click running on its own.
      if (engineRef.current === null && phase === 'idle') stopMetronome()
      return
    }
    onStartRef.current?.()
    const loop = () => {
      if (statusRef.current !== 'countin' && statusRef.current !== 'playing') return
      const scoreMs = toScoreTimeMs(transportSeconds() * 1000, runRef.current.countIn, runRef.current.bpm)
      updateBeatState(drillBeatState(scoreMs, runRef.current.bpm, runRef.current.barBeats, runRef.current.countInBars))
      if (scoreMs >= 0) {
        if (statusRef.current === 'countin') setRunStatus('playing')
        const live = engineRef.current
        if (live) {
          recordRef.current(live.advanceTo(scoreMs - MISS_CUSHION_MS))
          scoreRef.current?.setBeat(scoreMs / (60_000 / runRef.current.bpm))
          const lastBeat = runRef.current.notes.reduce((max, note) => Math.max(max, note.beat + note.duration), 0)
          const endMs = (lastBeat * 60_000) / runRef.current.bpm + 400 + Math.max(0, runRef.current.latencyOffsetMs)
          if (scoreMs > endMs || live.done()) {
            finishRef.current('done')
            return
          }
        }
      }
      rafRef.current = requestAnimationFrame(loop)
    }
    rafRef.current = requestAnimationFrame(loop)
  }

  const startRef = useRef(start)
  startRef.current = start
  const stop = () => finishRef.current('stop')

  return { status, judgements, last, flashes, summary, holds, countBeat, beatState, perfectMs, current, push, start, stop }
}

/** False until the page has had a click or key press, so audio may still be blocked. */
export function audioUnlocked(): boolean {
  return typeof navigator === 'undefined' || !navigator.userActivation || navigator.userActivation.hasBeenActive
}
