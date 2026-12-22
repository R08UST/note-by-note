import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { Judgement, PlayedEvent, ScoreNote } from '../judge/types'
import { pitchForCode } from '../midi/keyboardMap'
import { selectHands, type HandSelection } from '../modes/hands'
import { FreeMode } from '../modes/freeMode'
import type { PracticeMode } from '../modes/practiceMode'
import { RhythmMode } from '../modes/rhythmMode'
import { markNotes } from '../modes/marks'
import { WaitMode } from '../modes/waitMode'
import { entryClock, firstFullBar, notesInBeats, onsets, shiftNotes, type BeatSpan } from '../modes/span'
import type { RecordedTake } from '../audio/replay'
import { diagnoseRun } from '../report/diagnose'
import { analyzeExpression } from '../report/expression'
import { analyzeFreeTempo, estimateRecentBpm } from '../report/freeTempo'
import { isCleanPass, summarize, type RunSummary } from '../report/summary'
import type { TimeSignature, TimeSignatureChange } from '../score/parseMusicXml'
import { quarterBeatsPerMeasureAt } from '../score/parseMusicXml'
import { recentRuns, saveRun, type RunRecord, type TakeContext, type TakeRecord } from '../storage/db'
import { sendTake } from '../storage/upload'
import { findWeakSpots, slipsOf } from '../report/weakSpots'

/**
 * Saved runs of the piece kept for the weak-spot history. Each measure looks back over
 * the runs that played it, so this must reach past many loop passes on one passage.
 * ponytail: a fixed cap, page by measure if a piece ever collects more runs than this.
 */
const HISTORY_RUNS = 300
import { timingForExercise } from '../train/timing'
import { MISS_CUSHION_MS, mapPerformanceToTransportMs, toScoreTimeMs } from '../transport/clock'
import { audioPrefs } from '../audio/prefs'
import { compilePerformance, type Expression } from '../audio/performance'
import { startMetronome, stopMetronome, transportSeconds, type MetronomeMode } from '../transport/metronome'
import { scoreColor } from './format'
import { practiceTransition } from './practiceMachine'
import type { ScoreHandle } from './ScoreView'

export type RunStatus = 'idle' | 'countin' | 'playing' | 'finished'

interface PracticeOptions {
  notes: ScoreNote[]
  pieceId: string
  pieceTitle: string
  bpm: number
  hands: HandSelection
  mode: PracticeMode
  latencyOffsetMs: number
  timeSignature: TimeSignature
  /** Every printed metre change, so the count-in and the click follow the piece. */
  timeSignatures?: readonly TimeSignatureChange[]
  scoreRef: RefObject<ScoreHandle | null>
  loop: boolean
  /** Inclusive onset span of the next run, from the start point. Both hands at one beat are one step. */
  span: BeatSpan
  /** The whole passage. A loop goes back to its beginning, wherever the first pass started. */
  loopSpan: BeatSpan
  /** A loop pass ended and the next one starts from the beginning of the passage. */
  onLoopPass?: () => void
  /** 0 keeps looping until Stop. */
  loopLimit: number
  ramp: boolean
  /** Asked after a clean loop pass when `ramp` is on: the tempo of the next pass. */
  onRamp: () => number
  /** Asked after a clean loop pass: the longer span to loop next, or null to keep this one. */
  onGrow?: () => BeatSpan | null
  keyboardEnabled: boolean
  listenKeyboard?: boolean
  /** Wait mode: a wrong pitch rewinds to the first note of the measure. */
  resetOnError?: boolean
  /** Count the strikes a printed mark implies (grace notes, ornaments, tremolo) as playable. */
  honorMarks?: boolean
  /** Metronome click pattern in rhythm mode (quarter, 8th/16th subdivisions, or off-beat only). */
  metroMode?: MetronomeMode
  /** Printed dynamics, hairpins and pedal, so the accompanying hand is expressive too. */
  expression?: Expression
  /** Asked when the first written note is played while idle. False keeps that key from starting a take. */
  allowAutoStart?: () => boolean
  /** Asked as each take is sent: what the app around the take was doing. */
  takeContext?: () => Pick<TakeContext, 'fromPlan' | 'demoAgoMs' | 'stallHints'>
}

type Engine = WaitMode | FreeMode | RhythmMode

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

export function usePractice({
  notes,
  pieceId,
  pieceTitle,
  bpm,
  hands,
  mode,
  latencyOffsetMs,
  timeSignature,
  timeSignatures = [],
  scoreRef,
  loop,
  span,
  loopSpan,
  onLoopPass,
  loopLimit,
  ramp,
  onRamp,
  onGrow,
  keyboardEnabled,
  listenKeyboard = true,
  resetOnError = false,
  honorMarks = false,
  metroMode = 'quarter',
  expression,
  allowAutoStart = () => true,
  takeContext,
}: PracticeOptions) {
  const [status, setStatus] = useState<RunStatus>('idle')
  const [pressed, setPressed] = useState<Set<number>>(() => new Set())
  const [flashes, setFlashes] = useState<Record<number, 'hit' | 'wrong' | 'miss' | 'extra'>>({})
  const [current, setCurrent] = useState<ScoreNote[]>([])
  const [last, setLast] = useState<Judgement | null>(null)
  const [judgements, setJudgements] = useState<Judgement[]>([])
  const [summary, setSummary] = useState<RunSummary | null>(null)
  const [lastTake, setLastTake] = useState<RecordedTake | null>(null)
  const [countBeat, setCountBeat] = useState<number | null>(null)
  const [liveBpm, setLiveBpm] = useState<number | null>(null)
  /** Recent saved runs of this piece, newest first. */
  const [history, setHistory] = useState<RunRecord[]>([])

  const statusRef = useRef<RunStatus>('idle')
  const engineRef = useRef<Engine | null>(null)
  const judgementsRef = useRef<Judgement[]>([])
  /** Raw key events of the running take, on the engine's clock. */
  const eventsRef = useRef<PlayedEvent[]>([])
  const pedalRef = useRef<{ timeMs: number; down: boolean }[]>([])
  const hintsRef = useRef(0)
  /** Settings of the running take, fixed when it launched. */
  const takeRef = useRef<Omit<TakeRecord, 'v' | 'id' | 'device' | 'name' | 'build' | 'createdAt' | 'end' | 'pass' | 'events' | 'judgements' | 'summary' | 'weakSpots'> | null>(null)
  const finishingRef = useRef(false)
  const rafRef = useRef(0)
  const accompanyStop = useRef<(() => void) | null>(null)
  const flashTimers = useRef<number[]>([])
  const heldKeys = useRef<Set<string>>(new Set())
  const savedAtRef = useRef(0)
  const savedPieceRef = useRef('')
  const runRef = useRef({
    bpm,
    mode,
    countInBeats: 4,
    notes: [] as ScoreNote[],
    pieceId,
    perfectMs: 80,
    originBeat: 0,
    entryBeat: 0,
  })
  const passesRef = useRef<RunSummary[]>([])
  const [passes, setPasses] = useState<RunSummary[]>([])

  const optionsRef = useRef({
    notes,
    pieceId,
    pieceTitle,
    bpm,
    hands,
    mode,
    latencyOffsetMs,
    timeSignature,
    timeSignatures,
    loop,
    span,
    loopSpan,
    onLoopPass,
    loopLimit,
    ramp,
    onRamp,
    onGrow,
    resetOnError,
    honorMarks,
    metroMode,
    takeContext,
  })
  optionsRef.current = { notes, pieceId, pieceTitle, bpm, hands, mode, latencyOffsetMs, timeSignature, timeSignatures, loop, span, loopSpan, onLoopPass, loopLimit, ramp, onRamp, onGrow, resetOnError, honorMarks, metroMode, takeContext }
  const startRef = useRef<(keepPasses?: boolean) => Promise<void>>(async () => {})
  const launchRef = useRef<(keepPasses: boolean, seamless: boolean) => Promise<void>>(async () => {})
  const runIdRef = useRef(0)

  const setRunStatus = (next: RunStatus) => {
    statusRef.current = next
    setStatus(next)
  }

  const remember = (items: Judgement[]) => {
    if (items.length === 0) return
    const engine = engineRef.current
    // Free-tempo mode may turn an earlier wrong key into a hit once it resyncs, so its own list is the record.
    judgementsRef.current =
      engine instanceof FreeMode ? [...engine.judgements] : [...judgementsRef.current, ...items]
    setJudgements(judgementsRef.current)
    setLast(items[items.length - 1] ?? null)
    // A wait-mode error may have rewound the current measure: drop the colored
    // hits inside it so the player sees them as unplayed again.
    if (engine instanceof WaitMode) {
      const resetIds = engine.consumeReset()
      // Prune the hook's own record so the report matches what the player replays.
      if (resetIds.length > 0) {
        const dropped = new Set(resetIds)
        judgementsRef.current = judgementsRef.current.filter((item) => !(item.noteId && dropped.has(item.noteId)))
        setJudgements(judgementsRef.current)
      }
      const active = runRef.current.notes
      for (const id of resetIds) {
        scoreRef.current?.colorNote(id, '#241c16')
        const note = active.find((item) => item.id === id)
        if (note) {
          // Drop the hit flash from the replayed notes, but keep a wrong flash.
          setFlashes((prev) => {
            if (prev[note.pitch] === 'wrong') return prev
            const next = { ...prev }
            delete next[note.pitch]
            return next
          })
        }
      }
    }
    for (const item of items) {
      if (item.noteId) scoreRef.current?.colorNote(item.noteId, scoreColor(item))
      // Before the line moves on, so the ghost lands on the attack the key was meant for.
      if (item.result === 'wrong') scoreRef.current?.ghost?.(item.pitch)
      setFlashes((prev) => ({ ...prev, [item.pitch]: item.result }))
      const timer = window.setTimeout(() => {
        setFlashes((prev) => {
          if (prev[item.pitch] !== item.result) return prev
          const next = { ...prev }
          delete next[item.pitch]
          return next
        })
      }, 700)
      flashTimers.current.push(timer)
    }
    if ((runRef.current.mode === 'wait' || runRef.current.mode === 'free') && engine) {
      const beat = engine.cursorBeat()
      if (beat != null) {
        // A grace strike is waited for, so the line stands on its own small note.
        const target = engine.currentNotes().find((note) => note.fromGrace)
        scoreRef.current?.setBeat(
          runRef.current.originBeat + beat,
          target
            ? {
                pitch: target.pitch,
                measure: target.measure,
                ...(target.localBeat != null && { localBeat: target.localBeat }),
                fromGrace: true,
              }
            : undefined,
        )
      }
      if (engine instanceof FreeMode) {
        setLiveBpm(estimateRecentBpm(runRef.current.notes, engine.hitTimes))
      }
    }
    setCurrent(engine?.currentNotes() ?? [])
  }

  const finish = (reason: 'done' | 'stop') => {
    if (finishingRef.current) return
    if (statusRef.current === 'idle' || statusRef.current === 'finished') return
    finishingRef.current = true
    const engine = engineRef.current
    const accompanied = accompanyStop.current != null
    if (engine && runRef.current.mode === 'rhythm') {
      const now = toScoreTimeMs(transportSeconds() * 1000, runRef.current.countInBeats, runRef.current.bpm)
      const flushed =
        reason === 'done' ? engine.advanceTo(Number.POSITIVE_INFINITY) : engine.advanceTo(Math.max(0, now))
      remember(flushed)
    }
    accompanyStop.current?.()
    accompanyStop.current = null
    stopMetronome()
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = 0
    if (judgementsRef.current.length === 0 || !eventsRef.current.some((event) => event.type === 'on')) {
      // No key was played. An empty 0% report would only hide the last real one, so nothing is recorded.
      finishingRef.current = false
      if (reason === 'done' && optionsRef.current.loop) {
        optionsRef.current = { ...optionsRef.current, span: optionsRef.current.loopSpan }
        optionsRef.current.onLoopPass?.()
        void launchRef.current(true, true)
        return
      }
      setCurrent([])
      setCountBeat(null)
      setLiveBpm(null)
      engineRef.current = null
      setRunStatus(practiceTransition(statusRef.current, { type: passesRef.current.length > 0 ? 'finish' : 'cancel' }))
      return
    }
    const baseReport = summarize(runRef.current.notes, judgementsRef.current, runRef.current.perfectMs)
    const measureTimes = new Map<number, number>()
    const beatAnchors: { timeMs: number; beat: number }[] = []
    if (engine instanceof FreeMode || engine instanceof WaitMode) {
      for (const note of runRef.current.notes) {
        const hitMs = engine.hitTimes.get(note.id)
        if (hitMs == null) continue
        beatAnchors.push({ timeMs: hitMs, beat: runRef.current.originBeat + note.beat })
        const prev = measureTimes.get(note.measure)
        if (prev == null || hitMs < prev) measureTimes.set(note.measure, hitMs)
      }
    } else {
      const judgedIds = new Set(judgementsRef.current.map((item) => item.noteId).filter((id): id is string => Boolean(id)))
      for (const note of runRef.current.notes) {
        if (note.optional) continue
        const timeMs = (note.beat * 60_000) / runRef.current.bpm
        beatAnchors.push({ timeMs, beat: runRef.current.originBeat + note.beat })
        if (!judgedIds.has(note.id)) continue
        const prev = measureTimes.get(note.measure)
        if (prev == null || timeMs < prev) measureTimes.set(note.measure, timeMs)
      }
    }
    const expressionReport = analyzeExpression({
      notes: runRef.current.notes,
      events: eventsRef.current,
      pedal: pedalRef.current,
      measureTimes,
    })
    const baseWithMetrics: RunSummary = {
      ...(engine instanceof FreeMode
        ? { ...baseReport, freeTempo: analyzeFreeTempo(runRef.current.notes, engine.hitTimes) }
        : engine instanceof WaitMode
          ? { ...baseReport, flow: analyzeFreeTempo(runRef.current.notes, engine.hitTimes, engine.restarted) }
          : baseReport),
      ...(expressionReport && { expression: expressionReport }),
    }
    const pieceNotes = optionsRef.current.notes
    const pieceFirstBar = pieceNotes.length > 0 ? Math.min(...pieceNotes.map((note) => note.measure)) : 1
    const pieceLastBar = pieceNotes.length > 0 ? Math.max(...pieceNotes.map((note) => note.measure)) : pieceFirstBar
    const beatsPerBar = quarterBeatsPerMeasureAt(optionsRef.current.timeSignatures, 0, optionsRef.current.timeSignature)
    const originBar = pieceNotes.length > 0 ? firstFullBar(onsets(pieceNotes), beatsPerBar) : pieceFirstBar
    const diagnosis = diagnoseRun({
      notes: runRef.current.notes,
      judgements: judgementsRef.current,
      hitTimes: engine instanceof FreeMode || engine instanceof WaitMode ? engine.hitTimes : undefined,
      summary: baseWithMetrics,
      mode: runRef.current.mode,
      bpm: runRef.current.bpm,
      firstMeasure: pieceFirstBar,
      lastMeasure: pieceLastBar,
      phraseOrigin: originBar,
    })
    const report: RunSummary = { ...baseWithMetrics, diagnosis }
    // Stopping a loop soon after a new pass began should show the last full pass, not the few notes after it.
    const barelyBegun = reason === 'stop' && passesRef.current.length > 0 && (report.hits + report.misses) * 2 < report.expected
    if (!barelyBegun) {
      setLastTake({
        events: [...eventsRef.current],
        pedal: [...pedalRef.current],
        beats: beatAnchors,
        startBeat: runRef.current.entryBeat,
      })
    }
    const options = optionsRef.current
    const continuing =
      reason === 'done' &&
      options.loop &&
      (options.loopLimit === 0 || passesRef.current.length + 1 < options.loopLimit)
    const weak = findWeakSpots(report, 8)
    if (takeRef.current) {
      void sendTake({
        ...takeRef.current,
        createdAt: Date.now(),
        end: continuing ? 'loop' : reason,
        pass: passesRef.current.length,
        events: eventsRef.current,
        judgements: judgementsRef.current,
        summary: report,
        weakSpots: weak,
        ...(pedalRef.current.length > 0 && { pedal: pedalRef.current }),
        context: {
          fromPlan: false,
          demoAgoMs: null,
          stallHints: false,
          ...options.takeContext?.(),
          hintsShown: hintsRef.current,
          accompany: accompanied,
        },
      })
    }
    // Every pass is a run of its own in the history, so a long loop counts for the bars it covered.
    const bars = runRef.current.notes.map((note) => note.measure)
    const record: RunRecord = {
      pieceId: runRef.current.pieceId,
      title: options.pieceTitle,
      createdAt: Date.now(),
      hitRate: report.hitRate,
      meanOffsetMs: report.meanOffsetMs,
      mode: runRef.current.mode,
      errorsPerMeasure: report.errorsPerMeasure,
      bpm: report.freeTempo ? (report.freeTempo.bpm ?? undefined) : runRef.current.bpm,
      hands: takeRef.current?.hands ?? options.hands,
      ...(bars.length > 0 && { measures: { start: Math.min(...bars), end: Math.max(...bars) } }),
      ...(report.freeTempo && {
        fluency: report.freeTempo.fluency,
        stability: report.freeTempo.stability,
      }),
      weakMeasures: weak.map((spot) => spot.measure),
      spots: weak.map(({ measure, kind, hand }) => ({ measure, kind, hand })),
      ...(engine instanceof WaitMode && { slips: slipsOf(runRef.current.notes, judgementsRef.current) }),
    }
    savedAtRef.current = record.createdAt
    savedPieceRef.current = record.pieceId
    void saveRun(record)
    setHistory((prev) => [record, ...prev].slice(0, HISTORY_RUNS))
    if (continuing) {
      const nextPasses = [...passesRef.current, report]
      passesRef.current = nextPasses
      setPasses(nextPasses)
      setSummary(report)
      const clean = isCleanPass(report)
      // The next pass launches before React renders these, so hand them over here.
      optionsRef.current = {
        ...optionsRef.current,
        span: (clean ? options.onGrow?.() : null) ?? options.loopSpan,
        ...(clean && options.ramp && { bpm: options.onRamp() }),
      }
      options.onLoopPass?.()
      finishingRef.current = false
      void launchRef.current(true, true)
      return
    }
    if (!barelyBegun && (passesRef.current.length > 0 || reason === 'done')) {
      const nextPasses = [...passesRef.current, report]
      passesRef.current = nextPasses
      setPasses(nextPasses)
    }
    if (!barelyBegun) setSummary(report)
    setCurrent([])
    setCountBeat(null)
    setLiveBpm(null)
    engineRef.current = null
    setRunStatus(practiceTransition(statusRef.current, { type: 'finish' }))
    finishingRef.current = false
  }

  const finishRef = useRef(finish)
  finishRef.current = finish
  const rememberRef = useRef(remember)
  rememberRef.current = remember

  const scoreNow = (eventPerformanceMs: number) => {
    const transportMs = mapPerformanceToTransportMs({
      eventPerformanceMs,
      performanceNowMs: performance.now(),
      transportSeconds: transportSeconds(),
    })
    return toScoreTimeMs(transportMs, runRef.current.countInBeats, runRef.current.bpm)
  }

  const onInputRef = useRef<(event: PlayedEvent) => void>(() => {})
  const autoStarting = useRef(false)
  const allowAutoStartRef = useRef(allowAutoStart)
  allowAutoStartRef.current = allowAutoStart
  onInputRef.current = (event: PlayedEvent) => {
    setPressed((prev) => {
      const down = event.type === 'on'
      if (down === prev.has(event.pitch)) return prev
      const next = new Set(prev)
      if (down) next.add(event.pitch)
      else next.delete(event.pitch)
      return next
    })
    if (
      event.type === 'on' &&
      (statusRef.current === 'idle' || statusRef.current === 'finished') &&
      (optionsRef.current.mode === 'wait' || optionsRef.current.mode === 'free')
    ) {
      // Playing the first written note starts wait or free-tempo mode, so hands can stay on the keys.
      // Any other key is ignored, so noodling between takes does not start or log a run.
      const options = optionsRef.current
      const selected = notesInBeats(markNotes(selectHands(options.notes, options.hands), options.honorMarks), options.span)
      // A grace strike is printed just before the note it decorates, but the note the
      // player reads is the written one they share a column with. Start on that beat,
      // so choosing a passage that opens on a graced note does not demand the grace first.
      const onsetBeat = (note: ScoreNote) => note.anchorBeat ?? note.beat
      const first = Math.min(...selected.map(onsetBeat))
      if (autoStarting.current || !allowAutoStartRef.current() || !selected.some((note) => onsetBeat(note) === first && note.pitch === event.pitch)) return
      autoStarting.current = true
      void startRef.current().then(() => {
        autoStarting.current = false
        if (statusRef.current === 'playing') onInputRef.current(event)
      })
      return
    }
    if (statusRef.current !== 'playing' && statusRef.current !== 'countin') return
    const timeMs =
      runRef.current.mode === 'rhythm'
        ? scoreNow(event.timeMs)
        : event.timeMs
    // Releases and count-in keys are kept for analysis even though the judge ignores them.
    eventsRef.current.push({ ...event, timeMs })
    if (event.type !== 'on' || statusRef.current !== 'playing') return
    const engine = engineRef.current
    if (!engine) return
    if (runRef.current.mode === 'rhythm' && timeMs < 0) return
    const produced = engine.push({ ...event, timeMs })
    rememberRef.current(produced)
    if (engine.done()) finishRef.current('done')
  }

  const handleInput = useCallback((event: PlayedEvent) => {
    onInputRef.current(event)
  }, [])

  /** Sustain pedal from a MIDI keyboard, kept on the same clock as the keys for later analysis. */
  const handlePedal = useCallback((down: boolean, timeMs: number) => {
    if (statusRef.current !== 'playing' && statusRef.current !== 'countin') return
    const run = runRef.current
    // The same clock the keys are recorded on: score time in rhythm mode, event time otherwise.
    const scoreMs =
      run.mode === 'rhythm'
        ? toScoreTimeMs(
            mapPerformanceToTransportMs({ eventPerformanceMs: timeMs, performanceNowMs: performance.now(), transportSeconds: transportSeconds() }),
            run.countInBeats,
            run.bpm,
          )
        : timeMs
    pedalRef.current.push({ timeMs: scoreMs, down })
  }, [])

  /** The sheet showed note names after a long pause. */
  const countHint = useCallback(() => {
    hintsRef.current += 1
  }, [])

  useEffect(() => {
    if (!listenKeyboard || !keyboardEnabled) return
    const down = (event: KeyboardEvent) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return
      if (isTypingTarget(event.target)) return
      const pitch = pitchForCode(event.code)
      if (pitch == null) return
      event.preventDefault()
      if (heldKeys.current.has(event.code)) return
      heldKeys.current.add(event.code)
      handleInput({ pitch, velocity: 96, timeMs: performance.now(), type: 'on', source: 'keys' })
    }
    const up = (event: KeyboardEvent) => {
      if (!heldKeys.current.has(event.code)) return
      heldKeys.current.delete(event.code)
      const pitch = pitchForCode(event.code)
      if (pitch == null) return
      handleInput({ pitch, velocity: 0, timeMs: performance.now(), type: 'off', source: 'keys' })
    }
    const blur = () => {
      for (const code of heldKeys.current) {
        const pitch = pitchForCode(code)
        if (pitch != null) handleInput({ pitch, velocity: 0, timeMs: performance.now(), type: 'off', source: 'keys' })
      }
      heldKeys.current.clear()
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [handleInput, keyboardEnabled, listenKeyboard])

  useEffect(() => {
    let cancel = false
    const requestedAt = Date.now()
    setHistory([])
    void recentRuns(pieceId, HISTORY_RUNS).then((runs) => {
      if (cancel) return
      if (savedPieceRef.current === pieceId && savedAtRef.current >= requestedAt) return
      setHistory(runs)
    })
    statusRef.current = 'idle'
    engineRef.current = null
    judgementsRef.current = []
    finishingRef.current = false
    accompanyStop.current?.()
    accompanyStop.current = null
    stopMetronome()
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    setStatus('idle')
    setJudgements([])
    setSummary(null)
    passesRef.current = []
    setPasses([])
    setLastTake(null)
    setLast(null)
    setCurrent([])
    setCountBeat(null)
    setLiveBpm(null)
    return () => {
      cancel = true
    }
  }, [pieceId])

  useEffect(() => {
    return () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    accompanyStop.current?.()
    accompanyStop.current = null
    stopMetronome()
      for (const timer of flashTimers.current) window.clearTimeout(timer)
    }
  }, [])

  const launch = async (keepPasses = false, seamless = false) => {
    if (!keepPasses) {
      passesRef.current = []
      setPasses([])
    }
    const startingFrom = statusRef.current
    if (!seamless && (startingFrom === 'playing' || startingFrom === 'countin')) return
    const nextStatus = practiceTransition(startingFrom, {
      type: seamless ? 'seek' : 'start',
      mode: optionsRef.current.mode,
    })
    if (seamless && nextStatus !== 'playing' && nextStatus !== 'countin') return
    const options = optionsRef.current
    const selected = notesInBeats(markNotes(selectHands(options.notes, options.hands), options.honorMarks), options.span)
    if (selected.length === 0) return
    const entry = Math.min(options.span.startBeat, options.span.endBeat)
    const perBar = quarterBeatsPerMeasureAt(options.timeSignatures, entry, options.timeSignature)
    const clock = entryClock(entry, perBar)
    const active = shiftNotes(selected, clock.downbeat)
    stopMetronome()
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    for (const timer of flashTimers.current) window.clearTimeout(timer)
    flashTimers.current = []
    setFlashes({})
    judgementsRef.current = []
    eventsRef.current = []
    pedalRef.current = []
    hintsRef.current = 0
    setJudgements([])
    setLast(null)
    setLiveBpm(null)
    finishingRef.current = false
    const runId = (runIdRef.current += 1)
    const countInBeats = quarterBeatsPerMeasureAt(options.timeSignatures, clock.downbeat, options.timeSignature)
    const windows = timingForExercise(active, options.bpm, 1)
    runRef.current = {
      bpm: options.bpm,
      mode: options.mode,
      countInBeats,
      notes: active,
      pieceId: options.pieceId,
      perfectMs: windows.perfectMs,
      originBeat: clock.downbeat,
      entryBeat: Math.min(options.span.startBeat, options.span.endBeat),
    }
    const engine: Engine =
      options.mode === 'wait'
        ? new WaitMode(active, { resetOnError: options.resetOnError })
        : options.mode === 'free'
          ? new FreeMode(active)
          : new RhythmMode(active, {
              bpm: options.bpm,
              latencyOffsetMs: options.latencyOffsetMs,
              earlyMs: windows.earlyMs,
              lateMs: windows.lateMs,
            })
    engineRef.current = engine
    takeRef.current = {
      pieceId: options.pieceId,
      title: options.pieceTitle,
      mode: options.mode,
      bpm: options.bpm,
      hands: options.hands,
      latencyOffsetMs: options.latencyOffsetMs,
      resetOnError: Boolean(options.resetOnError),
      honorMarks: Boolean(options.honorMarks),
      span: { startBeat: options.span.startBeat, endBeat: options.span.endBeat },
      originBeat: clock.downbeat,
      countInBeats,
      windows,
      notes: active,
    }
    scoreRef.current?.prepare(options.hands, runRef.current.entryBeat)
    setCurrent(engine.currentNotes())

    if (options.mode === 'rhythm') {
      setRunStatus(nextStatus === 'countin' ? 'countin' : nextStatus)
      setCountBeat(1)
      await startMetronome(
        options.bpm,
        countInBeats,
        true,
        {
          changes: (options.timeSignatures ?? []).map((change) => ({
            beat: change.beat,
            quarterBeats: quarterBeatsPerMeasureAt(options.timeSignatures ?? [], change.beat, change),
          })),
          originBeat: clock.downbeat,
          countInBeats,
        },
        options.metroMode,
        countInBeats,
      )
      accompanyStop.current?.()
      accompanyStop.current = null
      if (audioPrefs.accompany && options.hands !== 'both') {
        const other = options.hands === 'R' ? 'L' : 'R'
        const backing = notesInBeats(options.notes, options.span).filter((note) => note.hand === other)
        const engine = await import('../audio/engine')
        accompanyStop.current = await engine.scheduleAccompaniment(
          compilePerformance(backing, expression),
          options.bpm,
          countInBeats,
          runRef.current.originBeat,
          expression?.pedals,
        )
      }
      if (runIdRef.current !== runId || statusRef.current !== 'countin') return
      const loop = () => {
        if (runIdRef.current !== runId) return
        if (statusRef.current !== 'countin' && statusRef.current !== 'playing') return
        const scoreMs = toScoreTimeMs(transportSeconds() * 1000, runRef.current.countInBeats, runRef.current.bpm)
        if (scoreMs < 0) {
          const beatMs = 60_000 / runRef.current.bpm
          const elapsed = scoreMs + runRef.current.countInBeats * beatMs
          setCountBeat(Math.min(runRef.current.countInBeats, Math.floor(elapsed / beatMs) + 1))
          scoreRef.current?.setBeat(runRef.current.entryBeat)
        } else {
          if (statusRef.current === 'countin') {
            setRunStatus(practiceTransition('countin', { type: 'countin-done' }))
            setCountBeat(null)
          }
          const live = engineRef.current
          if (live) {
            rememberRef.current(live.advanceTo(scoreMs - MISS_CUSHION_MS))
            const absolute = runRef.current.originBeat + scoreMs / (60_000 / runRef.current.bpm)
            scoreRef.current?.setBeat(Math.max(runRef.current.entryBeat, absolute))
            const lastBeat = runRef.current.notes.reduce((max, note) => Math.max(max, note.beat), 0)
            const endMs = (lastBeat * 60_000) / runRef.current.bpm + 250 + MISS_CUSHION_MS + 120 + Math.max(0, options.latencyOffsetMs)
            if (scoreMs > endMs || live.done()) {
              finishRef.current('done')
              return
            }
          }
        }
        if (runIdRef.current === runId && (statusRef.current === 'countin' || statusRef.current === 'playing')) {
          rafRef.current = requestAnimationFrame(loop)
        }
      }
      rafRef.current = requestAnimationFrame(loop)
      return
    }

    setRunStatus(nextStatus === 'playing' ? 'playing' : nextStatus)
  }

  const start = (keepPasses = false) => launch(keepPasses, false)

  /** Restart the running take on `span`, with any settings that changed in the same click and are not rendered yet. */
  const seek = (span?: BeatSpan, setup?: Partial<{ hands: HandSelection; mode: PracticeMode; bpm: number; metroMode: MetronomeMode }>) => {
    optionsRef.current = { ...optionsRef.current, ...setup, ...(span && { span }) }
    if (statusRef.current !== 'playing' && statusRef.current !== 'countin') return
    void launch(true, true)
  }

  startRef.current = start
  launchRef.current = launch

  const stop = () => {
    if (statusRef.current === 'playing' || statusRef.current === 'countin') finishRef.current('stop')
  }

  const stepBack = () => {
    stepOnset(-1)
  }

  const stepOnset = (direction: -1 | 1): boolean => {
    const engine = engineRef.current
    if (!(engine instanceof WaitMode || engine instanceof FreeMode) || statusRef.current !== 'playing') return false
    if (direction < 0) engine.retreat()
    else engine.advance()
    judgementsRef.current = [...engine.judgements]
    setJudgements(judgementsRef.current)
    const beat = engine.cursorBeat()
    if (beat != null) scoreRef.current?.setBeat(runRef.current.originBeat + beat)
    const showing = engine.currentNotes()
    for (const note of showing) scoreRef.current?.colorNote(note.id, '#241c16')
    setCurrent(showing)
    if (engine instanceof FreeMode) {
      setLiveBpm(estimateRecentBpm(runRef.current.notes, engine.hitTimes))
    }
    return true
  }

  return {
    status,
    pressed,
    flashes,
    current,
    last,
    judgements,
    summary,
    lastTake,
    passes,
    countBeat,
    liveBpm,
    previous: history[0] ?? null,
    history,
    handleInput,
    handlePedal,
    countHint,
    start,
    seek,
    stop,
    stepBack,
    stepOnset,
  }
}
