import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { Judgement, PlayedEvent } from '../judge/types'
import { noteName } from '../score/pitch'
import { listTrainRuns, type TrainRunRecord } from '../storage/db'
import { saveTrainRunAndTake } from '../storage/upload'
import { MASTERY_TAKES, PITCH_GATE, TIME_GATE, levelStars, qualifyingCount, unlockedThrough, type TakeScore } from '../train/mastery'
import { EMPTY_STREAK, LADDER_RUN, LADDER_STEP, bestCleanBpm, nextBpm, startBpm, type LadderStreak } from '../train/ladder'
import { DAILY_TRIES } from '../train/daily'
import { shouldAutoAdvance } from '../train/drillFeedback'
import { crossingSpot, fingerSpot, techLevels, type TechBuilt, type TechKind } from '../train/technique'
import { analyzeTouch, touchLine, unevenTrend, type TouchReport } from '../train/touch'
import { ContinueBar } from './ContinueBar'
import { DemoBar } from './DemoBar'
import type { ScoreHandle } from './ScoreView'
import { DrillHint, LevelInfo, LevelRail, StartStop } from './TrainBits'
import { useDrill, type DrillFlashes } from './useDrill'

const ScoreView = lazy(() => import('./ScoreView').then((mod) => ({ default: mod.ScoreView })))

interface TechniquePanelProps {
  kind: TechKind
  active: boolean
  latencyOffsetMs: number
  onBind: (push: (event: PlayedEvent) => void) => void
  onFlashes?: (flashes: DrillFlashes) => void
  onSaved: () => void
  onRange: (low: number, high: number) => void
  continuous: boolean
  onContinuous: (value: boolean) => void
  /** Set while the 今日基本功 warm-up runs: which item to open and how to move on. */
  routine?: { level: number; index: number; step: number; total: number; onFinish: () => void }
}

export function TechniquePanel({ kind, active, latencyOffsetMs, onBind, onFlashes, onSaved, onRange, continuous, onContinuous, routine }: TechniquePanelProps) {
  const levels = techLevels(kind)
  const [place] = useState(() => routine ?? loadPlace(kind))
  /** The warm-up step is done and the next Enter or countdown moves to the next kind. */
  const routineDone = useRef(false)
  const [level, setLevel] = useState(place.level)
  const [index, setIndex] = useState(place.index)
  const [spot, setSpot] = useState<TechBuilt | null>(null)
  useEffect(() => savePlace(kind, level, index), [kind, level, index])
  const [bpm, setBpm] = useState(66)
  const [timing, setTiming] = useState<'wait' | 'strict'>('strict')
  const [metronome, setMetronome] = useState(true)
  const [loop, setLoop] = useState(false)
  const [runs, setRuns] = useState<TrainRunRecord[]>([])
  const [report, setReport] = useState<string>('')
  const [lastClean, setLastClean] = useState<boolean | null>(null)
  const [hold, setHold] = useState<number | null>(null)
  const [offer, setOffer] = useState(false)
  const [session, setSession] = useState({ done: 0, clean: 0 })
  const [ladder, setLadder] = useState(true)
  const [touch, setTouch] = useState<TouchReport | null>(null)
  const [ladderNote, setLadderNote] = useState('')
  const streak = useRef<LadderStreak>(EMPTY_STREAK)
  const runsRef = useRef<TrainRunRecord[]>([])
  const loadedRef = useRef(false)
  const exerciseIdRef = useRef<string | undefined>(undefined)
  const ladderRef = useRef(ladder)
  ladderRef.current = ladder
  const scoreRef = useRef<ScoreHandle>(null)
  const attempted = useRef<Set<string>>(new Set())
  const retrying = useRef(false)
  const loopRef = useRef(loop)
  loopRef.current = loop
  const continuousRef = useRef(continuous)
  continuousRef.current = continuous
  const declined = useRef<Set<number>>(new Set())
  const goNextRef = useRef<() => void>(() => {})

  const reload = () => {
    void listTrainRuns().then((rows) => {
      const first = !loadedRef.current
      loadedRef.current = true
      runsRef.current = rows
      setRuns(rows)
      // The first item on screen was chosen before the history arrived.
      const id = exerciseIdRef.current
      if (first && ladderRef.current && id) {
        const known = bestCleanBpm(rows.filter((run) => run.mode === kind), id)
        if (known != null) setBpm(startBpm(known, 66))
      }
    })
  }
  useEffect(reload, [])

  const takes: TakeScore[] = runs
    .filter((run) => run.mode === kind)
    .map((run) => ({
      level: run.level,
      pitchAccuracy: run.pitchAccuracy,
      onTimeRate: run.onTimeRate,
      scoredTiming: run.scoredTiming,
      itemId: run.itemId,
      firstAttempt: run.firstAttempt,
    }))
  const unlocked = unlockedThrough(takes, levels.length)
  const spec = levels[Math.min(level, unlocked) - 1] ?? levels[0]
  const item = spec?.items[index] ?? spec?.items[0]
  const exercise = spot ?? item
  const kindRuns = runs.filter((run) => run.mode === kind)
  const best = bestCleanBpm(kindRuns, exercise?.id)

  exerciseIdRef.current = exercise?.id

  // Each item picks up a little under its own fastest clean tempo.
  useEffect(() => {
    streak.current = EMPTY_STREAK
    setLadderNote('')
    setTouch(null)
    if (!ladderRef.current || !exercise) return
    const known = bestCleanBpm(runsRef.current.filter((run) => run.mode === kind), exercise.id)
    if (known != null) setBpm(startBpm(known, 66))
  }, [exercise?.id, kind])

  useEffect(() => {
    if (!exercise) return
    onRange(Math.max(36, exercise.low - 3), Math.min(96, exercise.high + 3))
  }, [exercise, onRange])

  const drill = useDrill({
    active,
    notes: exercise?.notes ?? [],
    bpm,
    timing,
    metronome,
    latencyOffsetMs,
    time: exercise?.time ?? { beats: 4, beatType: 4 },
    level: spec?.id ?? 1,
    countInBars: 1,
    scoreRef,
    match: (played) => played,
    onKeyRestart: () => {
      if (hold != null) return false
      retrying.current = true
      setReport('')
      return true
    },
    onDone: (summary, judgements, touches, take) => {
      if (!exercise || !spec) return
      const feel = analyzeTouch(exercise.notes, touches)
      setTouch(feel)
      const onTime = summary.expected === 0 ? 0 : summary.perfects / summary.expected
      const accuracy = summary.expected === 0 ? 0 : summary.hits / summary.expected
      const retry = retrying.current
      retrying.current = false
      // A spot drill is a few notes cut from an item, so it never counts toward passing a level.
      const firstAttempt = !spot && !retry && !attempted.current.has(exercise.id)
      attempted.current.add(exercise.id)
      const clean = accuracy >= PITCH_GATE && (timing === 'wait' || onTime >= TIME_GATE)
      setLastClean(clean)
      void saveTrainRunAndTake(take, {
        mode: kind,
        level: spec.id,
        createdAt: Date.now(),
        pitchAccuracy: accuracy,
        onTimeRate: timing === 'wait' ? 1 : onTime,
        meanOffsetMs: summary.meanOffsetMs,
        spreadMs: summary.timingSpreadMs,
        bpm,
        scoredTiming: timing === 'strict',
        itemId: exercise.id,
        firstAttempt,
        curriculum: 2,
        unevenPct: feel.unevenPct,
        velocitySpread: feel.velocitySpread,
      }).then(() => {
        reload()
        onSaved()
      })
      setSession((value) => ({ done: value.done + 1, clean: value.clean + (clean ? 1 : 0) }))
      setReport(resultLine(summary, judgements, timing === 'strict'))
      if (ladderRef.current && timing === 'strict') {
        const step = nextBpm(bpm, streak.current, clean)
        streak.current = step.streak
        if (step.change > 0) setLadderNote(`连续 ${LADDER_RUN} 遍干净，速度升到 ${step.bpm}。`)
        else if (step.change < 0) setLadderNote(`连续 ${LADDER_RUN} 遍没过，速度降到 ${step.bpm}。`)
        else setLadderNote(clean ? `干净。再干净一遍就加 ${LADDER_STEP}。` : `没过。再没过一遍就减 ${LADDER_STEP}。`)
        if (step.change !== 0) setBpm(step.bpm)
      } else {
        setLadderNote('')
      }
      if (firstAttempt && clean && !declined.current.has(spec.id) && spec.id < levels.length) {
        const take: TakeScore = { level: spec.id, pitchAccuracy: accuracy, onTimeRate: timing === 'wait' ? 1 : onTime, scoredTiming: timing === 'strict', itemId: exercise.id, firstAttempt: true }
        if (qualifyingCount(takes, spec.id) < MASTERY_TAKES && qualifyingCount([...takes, take], spec.id) >= MASTERY_TAKES) setOffer(true)
      }
      if (routine && !spot) routineDone.current = clean || session.done + 1 >= DAILY_TRIES
      if (loopRef.current || spot || routine || shouldAutoAdvance(continuousRef.current, clean)) setHold(3)
    },
  })

  useEffect(() => {
    onBind(drill.push)
  }, [drill.push, onBind])

  useEffect(() => {
    onFlashes?.(drill.flashes)
  }, [drill.flashes, onFlashes])

  useEffect(() => {
    if (!continuous && !loop && !spot && !routine) setHold(null)
  }, [continuous, loop, spot, routine])

  const startRef = useRef(drill.start)
  startRef.current = drill.start
  const pendingStart = useRef(false)
  const goNext = (auto = false) => {
    setReport('')
    setHold(null)
    setOffer(false)
    if (routine && !spot && (routineDone.current || !auto)) {
      routine.onFinish()
      return
    }
    if (loopRef.current || spot || routine) {
      if (auto) void startRef.current()
      return
    }
    pendingStart.current = auto
    setIndex((value) => ((value + 1) % (spec?.items.length ?? 1)))
  }
  const retryItem = () => {
    retrying.current = true
    setReport('')
    setHold(null)
    void drill.start()
  }
  goNextRef.current = () => goNext(false)

  useEffect(() => {
    if (!pendingStart.current) return
    pendingStart.current = false
    void startRef.current()
  }, [exercise?.id])

  useEffect(() => {
    if (hold == null) return
    if (hold <= 0) {
      setHold(null)
      goNext(true)
      return
    }
    const id = window.setTimeout(() => setHold((value) => (value == null ? null : value - 1)), 1000)
    return () => window.clearTimeout(id)
  }, [hold])

  useEffect(() => {
    if (!active) return
    const down = (event: KeyboardEvent) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)) return
      if (drill.status === 'playing' || drill.status === 'countin') return
      if (!report && hold == null) return
      if (event.key === 'Enter') {
        event.preventDefault()
        goNextRef.current()
      }
    }
    window.addEventListener('keydown', down)
    return () => window.removeEventListener('keydown', down)
  }, [active, drill.status, report, hold])

  if (!spec || !exercise) return null
  const noun = NOUN[kind]
  const busy = drill.status === 'playing' || drill.status === 'countin'
  const lastBeat = Math.max(...exercise.notes.map((note) => note.beat + note.duration))
  const pickLevel = (next: number) => { setSpot(null); setLevel(next); setIndex(0); setReport(''); setHold(null) }
  const openSpot = (next: TechBuilt | null) => { if (next) { setSpot(next); setReport(''); setHold(null) } }
  const crossSpot = !spot && item && touch?.crossings?.worstIds ? crossingSpot(item, ...touch.crossings.worstIds) : null
  const weakSpot = !spot && item && touch?.weakFinger ? fingerSpot(item, touch.weakFinger.hand, touch.weakFinger.finger) : null
  const trend = unevenTrend(kindRuns, exercise.id)

  return (
    <div className="train-pane">
      <LevelRail passesLeft={MASTERY_TAKES - qualifyingCount(takes, unlocked)} count={levels.length} prefix={PREFIX[kind]} value={spec.id} unlocked={unlocked} stars={(id) => levelStars(takes, id)} onChange={pickLevel} />
      <div className="recent" aria-label="这一级的条目">
        {spec.items.map((entry, entryIndex) => (
          <button key={entry.id} type="button" aria-pressed={entry.id === item?.id} onClick={() => { setSpot(null); setIndex(entryIndex); setReport(''); setHold(null) }}>
            {entry.title}
          </button>
        ))}
      </div>
      <div className="train-bar">
        <StartStop status={drill.status} onStart={drill.status === 'finished' ? retryItem : () => void drill.start()} onStop={drill.stop} />
        <div className="segmented" role="group" aria-label="判定">
          <button type="button" aria-pressed={timing === 'wait'} onClick={() => setTiming('wait')} title="弹对了才往前走，不看节拍">等我</button>
          <button type="button" aria-pressed={timing === 'strict'} onClick={() => setTiming('strict')} title="跟节拍器，看准不准、匀不匀">跟拍</button>
        </div>
        <label className="field">速度 {bpm}
          <input type="range" min={40} max={160} value={bpm} onChange={(event) => setBpm(Number(event.target.value))} />
        </label>
        <details className="train-more">
          <summary>更多</summary>
          <label className="check"><input type="checkbox" checked={metronome} onChange={(event) => setMetronome(event.target.checked)} />节拍器</label>
          <label className="check"><input type="checkbox" checked={loop} onChange={(event) => setLoop(event.target.checked)} />同一条循环</label>
          <label className="check" title={`跟拍时连续 ${LADDER_RUN} 遍干净加 ${LADDER_STEP}，连续 ${LADDER_RUN} 遍没过减 ${LADDER_STEP}`}><input type="checkbox" checked={ladder} onChange={(event) => setLadder(event.target.checked)} />自动加速</label>
          <span className="device-note">{best == null ? '这一条还没有干净的跟拍记录' : `这一条最快干净 ${best}`}</span>
        </details>
      </div>
      {routine && (
        <p className="device-note">
          今日基本功 第 {routine.step}/{routine.total} 条：弹干净一遍，或弹满 {DAILY_TRIES} 遍，就自动换下一条。按「下一题」可以直接跳过。
        </p>
      )}
      {spot && (
        <p className="device-note">
          正在单练「{spot.title}」，弹完会自动再来一遍。{' '}
          <button type="button" onClick={() => { setSpot(null); setReport(''); setHold(null) }}>回到整条</button>
        </p>
      )}
      <DrillHint
        status={drill.status}
        timing={timing}
        countBeat={drill.countBeat}
        beatState={drill.beatState}
        last={drill.last}
        judgements={drill.judgements}
        perfectMs={drill.perfectMs}
      />
      <div className="score-frame train-score">
        <Suspense fallback={<div className="score-skeleton" aria-label="正在打开乐谱" />}>
          <ScoreView xml={exercise.xml} notes={exercise.notes} ref={scoreRef} onReady={() => {}} onError={() => {}} />
        </Suspense>
      </div>
      {report && <p className="train-result">{report}</p>}
      {report && drill.holds && <p className="device-note">{drill.holds}</p>}
      {report && touch && touchLine(touch) && <p className="device-note">{touchLine(touch)}</p>}
      {report && touch && touch.tips.length > 0 && (
        <ul className="device-note touch-tips">
          {touch.tips.map((tip) => <li key={tip}>{tip}</li>)}
        </ul>
      )}
      {report && (crossSpot || weakSpot) && (
        <div className="recent" aria-label="单练">
          {crossSpot && <button type="button" onClick={() => openSpot(crossSpot)}>单练这个穿指</button>}
          {weakSpot && <button type="button" onClick={() => openSpot(weakSpot)}>单练{weakSpot.title}</button>}
        </div>
      )}
      {report && trend.length >= 2 && <p className="device-note">这一条最近的间隔波动：{trend.map((value) => `${value}%`).join(' → ')}</p>}
      {report && ladderNote && <p className="device-note">{ladderNote}</p>}
      <ContinueBar
        continuous={continuous}
        onContinuous={onContinuous}
        onRetry={retryItem}
        onNext={() => goNext()}
        busy={busy}
        sessionDone={session.done}
        sessionClean={session.clean}
        itemId={exercise.id}
        hold={hold}
        stayed={continuous && !loop && !spot && !routine && Boolean(report) && lastClean === false}
        offer={offer}
        onAccept={() => {
          setOffer(false)
          setHold(null)
          setReport('')
          setLevel((value) => Math.min(levels.length, value + 1))
          setIndex(0)
        }}
        onStay={() => {
          declined.current.add(spec.id)
          setOffer(false)
        }}
      />
      {exercise.notes.length > 0 && (
        <DemoBar
          notes={exercise.notes}
          bpm={bpm}
          startBeat={exercise.notes[0]?.beat ?? 0}
          endBeat={lastBeat}
          practiceHands="both"
          loop={loop}
          disabled={busy}
          onBeat={(beat) => scoreRef.current?.setBeat(beat)}
        />
      )}
      <LevelInfo
        title={`${noun} ${spec.id} · ${spec.title}`}
        detail={spec.detail}
        source={spec.source}
        rule={`3 条不同的练习第一次就干净通过，才算过关。${RULE[kind]}`}
      />
    </div>
  )
}

/** Last level and item per kind, so the panel reopens where the player left off. Lost storage just starts at level 1. */
function loadPlace(kind: TechKind): { level: number; index: number } {
  try {
    const saved = JSON.parse(localStorage.getItem(`technique-place-${kind}`) ?? 'null') as { level?: unknown; index?: unknown } | null
    const level = typeof saved?.level === 'number' ? saved.level : 1
    const index = typeof saved?.index === 'number' ? saved.index : 0
    return { level, index }
  } catch {
    return { level: 1, index: 0 }
  }
}

function savePlace(kind: TechKind, level: number, index: number): void {
  try {
    localStorage.setItem(`technique-place-${kind}`, JSON.stringify({ level, index }))
  } catch {
    // Private windows can refuse storage; the panel still works.
  }
}

const NOUN: Record<TechKind, string> ={ scale: '音阶', chord: '和弦', finger: '指法' }
const PREFIX: Record<TechKind, string> = { scale: '音', chord: '和', finger: '指' }
const RULE: Record<TechKind, string> = {
  scale: '跟拍模式按拍子看每个音准不准、匀不匀。',
  chord: '和弦要一起下键。缺的音和多出来的音会单独写出来。',
  finger: '先慢，求匀。用力度键盘弹时，结果里会指出最弱的手指。',
}

function resultLine(summary: { hits: number; expected: number; perfects: number; misses: number; extras: number; wrongs: number; timingSpreadMs: number | null }, judgements: readonly Judgement[], timing: boolean): string {
  const accuracy = summary.expected === 0 ? 0 : Math.round((summary.hits / summary.expected) * 100)
  const onTime = summary.expected === 0 ? 0 : Math.round((summary.perfects / summary.expected) * 100)
  const missing = judgements.filter((item) => item.result === 'miss').map((item) => noteName(item.pitch))
  const extra = judgements.filter((item) => item.result === 'extra' || item.result === 'wrong').map((item) => noteName(item.pitch))
  const parts = [`音高 ${accuracy}%`]
  if (timing) parts.push(`准时 ${onTime}%`)
  if (summary.timingSpreadMs != null) parts.push(`与节拍的偏差分散 ${Math.round(summary.timingSpreadMs)} ms`)
  if (missing.length > 0) parts.push(`缺音 ${missing.join('、')}`)
  if (extra.length > 0) parts.push(`多音或错音 ${extra.join('、')}`)
  if (summary.misses === 0 && summary.extras === 0 && summary.wrongs === 0 && missing.length === 0) parts.push('没有缺音，也没有多出来的音')
  return parts.join(' · ')
}
