import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { Judgement, PlayedEvent, ScoreNote } from '../judge/types'
import type { RunSummary } from '../report/summary'
import { noteName } from '../score/pitch'
import { listPitchStats, listTrainRuns, rememberPitches, saveTrainRun, type PitchStatRecord, type TrainRunRecord } from '../storage/db'
import { saveTrainRunAndTake } from '../storage/upload'
import { MASTERY_TAKES, PITCH_GATE, TIME_GATE, levelStars, migratedSightLevel, qualifyingCount, shouldStepBack, unlockedThrough, weaknessMap, type TakeScore } from '../train/mastery'
import { afterExercise, bankFileName, exerciseFromBank, nextHand } from '../train/bank'
import { describeSightFeedback, shouldAutoAdvance, sightCountInBars, type SightFeedbackSummary } from '../train/drillFeedback'
import { generateFlash, generateSightPhrase, SIGHT_LEVELS, sightLevel } from '../train/sight'
import { timingForExercise } from '../train/timing'
import { BankBar } from './BankBar'
import { ContinueBar } from './ContinueBar'
import { bankNumber, useQuestionBank } from './useQuestionBank'
import { DrillHint, HeatKeys, LevelInfo, LevelRail, StartStop } from './TrainBits'
import { DemoBar } from './DemoBar'
import { describeNotes } from './format'
import type { ScoreHandle } from './ScoreView'
import { EaseOffer, useEaseTempo } from './useEaseTempo'
import { recall, remember, wholeNumber } from './remember'
import { useDrill, type DrillFlashes } from './useDrill'

const ScoreView = lazy(() => import('./ScoreView').then((mod) => ({ default: mod.ScoreView })))

interface SightPanelProps {
  active: boolean
  latencyOffsetMs: number
  onBind: (push: (event: PlayedEvent) => void) => void
  onFlashes?: (flashes: DrillFlashes) => void
  onSaved: () => void
  onCheckpoint: (pieceId: string) => void
  continuous: boolean
  onContinuous: (value: boolean) => void
}

const CARDS = 8

export function SightPanel({ active, latencyOffsetMs, onBind, onFlashes, onSaved, onCheckpoint, continuous, onContinuous }: SightPanelProps) {
  // Null until the history says how far the player has got, unless a level was picked before.
  const [level, setLevel] = useState(() => recall('sight-level', wholeNumber(1, SIGHT_LEVELS.length)))
  const [kind, setKind] = useState<'flash' | 'phrase' | 'weak'>('phrase')
  const [hand, setHand] = useState<'R' | 'L' | 'both'>('R')
  const [bpm, setBpm] = useState(() => recall('sight-bpm', wholeNumber(40, 132)) ?? SIGHT_LEVELS[0]?.startBpm ?? 60)
  const [metronome, setMetronome] = useState(true)
  const [extraCountIn, setExtraCountIn] = useState(false)
  const [hints, setHints] = useState(false)
  const [timing, setTiming] = useState<'wait' | 'strict'>('strict')
  const [octave, setOctave] = useState<'any' | 'exact'>('any')
  const [timerSeconds, setTimerSeconds] = useState(0)
  const [seed, setSeed] = useState(1)
  const [runs, setRuns] = useState<TrainRunRecord[]>([])
  const [stats, setStats] = useState<PitchStatRecord[]>([])
  const [cardIndex, setCardIndex] = useState(0)
  const [cardResults, setCardResults] = useState<{ hit: boolean; ms: number }[]>([])
  const [flashing, setFlashing] = useState(false)
  const [flashNote, setFlashNote] = useState('')
  const [report, setReport] = useState<{ summary: RunSummary; feedback: SightFeedbackSummary; clean: boolean } | null>(null)
  const [hold, setHold] = useState<number | null>(null)
  const [session, setSession] = useState({ done: 0, clean: 0 })
  const [offer, setOffer] = useState<'up' | 'down' | null>(null)
  const scoreRef = useRef<ScoreHandle>(null)
  const declined = useRef<Set<number>>(new Set())
  /** Scores of this session's takes at one level, for the three-strikes step-back offer. */
  const strikes = useRef<{ level: number; scores: number[] }>({ level: 0, scores: [] })
  const attempted = useRef<Set<string>>(new Set())
  const retrying = useRef(false)
  const continuousRef = useRef(continuous)
  continuousRef.current = continuous
  const goNextRef = useRef<() => void>(() => {})
  const holdFired = useRef(false)
  const shownAt = useRef(0)
  const lock = useRef(false)
  const weaknessRef = useRef(weaknessMap([]))

  const reload = () => {
    void listTrainRuns().then(setRuns)
    void listPitchStats().then(setStats)
  }
  useEffect(reload, [])

  const takes: TakeScore[] = runs
    .filter((run) => run.mode === 'sight-flash' || run.mode === 'sight-phrase')
    .map((run) => ({
      level: migratedSightLevel(run.level, run.curriculum),
      pitchAccuracy: run.pitchAccuracy,
      onTimeRate: run.onTimeRate,
      scoredTiming: run.scoredTiming,
      hand: run.hand,
      seed: run.seed,
      itemId: run.itemId,
      firstAttempt: run.firstAttempt,
    }))
  const unlocked = unlockedThrough(takes, SIGHT_LEVELS.length)
  const spec = sightLevel(Math.min(level ?? 1, unlocked))
  useEffect(() => {
    if (level != null) remember('sight-level', level)
    else if (takes.length > 0) setLevel(unlocked)
  }, [level, takes.length, unlocked])
  const phraseLike = kind !== 'flash'
  // Only standard phrase drills come from the fixed bank; weak-point mode generates targeted phrases live.
  const useBank = kind === 'phrase'
  const weakness = useMemo(
    () => weaknessMap(stats.map((stat) => ({ pitch: stat.pitch, seen: stat.seen, errors: stat.errors, reactionMs: stat.reactionMs }))),
    [stats],
  )
  weaknessRef.current = weakness
  const bank = useQuestionBank(bankFileName('s', spec.id, hand), useBank, weakness)

  const phrase = useMemo(() => {
    if (useBank && bank.current) {
      const number = bankNumber(bank.current.id)
      const built = exerciseFromBank(bank.current, `视奏 S${spec.id} · 第 ${number} 题`, hand)
      return { ...built, itemId: bank.current.id, seed: number }
    }
    const built = generateSightPhrase({ level: spec.id, seed, hand, weakness: weaknessRef.current, focusWeak: kind === 'weak' })
    return { ...built, itemId: '', seed }
  }, [useBank, bank.current, spec.id, hand, seed, kind])
  const cards = useMemo(() => {
    if (phraseLike) return []
    return Array.from({ length: CARDS }, (_, index) =>
      generateFlash({ level: spec.id, seed: seed + index + 1, hand: hand === 'both' ? 'R' : hand, weakness: weaknessRef.current, focusWeak: false }),
    )
  }, [phraseLike, spec.id, seed, hand])
  const card = cards[cardIndex] ?? null
  const shown = phraseLike ? phrase : card

  const drill = useDrill({
    active: active && phraseLike,
    notes: phrase.notes,
    bpm,
    timing,
    metronome,
    latencyOffsetMs,
    time: phrase.time,
    level: spec.id,
    countInBars: sightCountInBars(phrase.time, extraCountIn),
    scoreRef,
    match: (played) => played,
    onKeyRestart: () => {
      if (hold != null) return false
      retrying.current = true
      setReport(null)
      return true
    },
    onDone: (summary, judgements, _touches, take) => {
      const perfect = timingForExercise(phrase.notes, bpm, spec.id).perfectMs
      const onTime = summary.expected === 0 ? 0 : summary.perfects / summary.expected
      const accuracy = summary.expected === 0 ? 0 : summary.hits / summary.expected
      const itemId = phrase.itemId
      const retry = retrying.current
      retrying.current = false
      const firstAttempt = Boolean(itemId) && !retry && !attempted.current.has(itemId) && !bank.marks[itemId]
      if (itemId) attempted.current.add(itemId)
      const clean = accuracy >= PITCH_GATE && (timing === 'wait' || onTime >= TIME_GATE)
      setReport({ summary, feedback: describeSightFeedback(phrase.notes, judgements, perfect, timing === 'strict'), clean })
      void saveTrainRunAndTake(take, {
        mode: 'sight-phrase',
        level: spec.id,
        createdAt: Date.now(),
        pitchAccuracy: accuracy,
        onTimeRate: timing === 'wait' ? 1 : onTime,
        meanOffsetMs: summary.meanOffsetMs,
        spreadMs: summary.timingSpreadMs,
        bpm,
        scoredTiming: timing === 'strict',
        hand,
        seed: phrase.seed,
        itemId: itemId || undefined,
        firstAttempt,
        curriculum: 2,
      }).then(() => {
        reload()
        onSaved()
      })
      if (itemId) bank.finish(clean)
      setSession((value) => ({ done: value.done + 1, clean: value.clean + (clean ? 1 : 0) }))
      if (strikes.current.level !== spec.id) strikes.current = { level: spec.id, scores: [] }
      strikes.current.scores.push(timing === 'strict' ? Math.min(accuracy, onTime) : accuracy)
      // Slowing down comes first when one item keeps failing. An easier level is offered once that has not helped.
      const eased = ease.easing()
      const slower = timing === 'strict' && take.events.length > 0 && ease.note({ item: easeItem, bpm, clean }).offered
      if (!ease.easing()) remember('sight-bpm', bpm)
      if (spec.id > 1 && shouldStepBack(strikes.current.scores) && (eased || !slower)) {
        strikes.current.scores = []
        ease.dismiss()
        setOffer('down')
      }
      if (firstAttempt && clean && !declined.current.has(spec.id) && spec.id < SIGHT_LEVELS.length) {
        const take: TakeScore = { level: spec.id, pitchAccuracy: accuracy, onTimeRate: timing === 'wait' ? 1 : onTime, scoredTiming: timing === 'strict', hand, itemId, firstAttempt: true }
        const before = qualifyingCount(takes, spec.id)
        const after = qualifyingCount([...takes, take], spec.id)
        if (before < MASTERY_TAKES && after >= MASTERY_TAKES) setOffer('up')
      }
      if (shouldAutoAdvance(continuousRef.current, clean)) setHold(3)
      void rememberPitches(phrase.notes.map((note) => ({ pitch: note.pitch, hit: hitNote(note, judgements) }))).then(reload)
    },
  })

  useEffect(() => {
    onFlashes?.(phraseLike ? drill.flashes : {})
  }, [drill.flashes, onFlashes, phraseLike])

  useEffect(() => {
    if (!continuous) setHold(null)
  }, [continuous])

  const answerRef = useRef<(pitch: number, at: number) => void>(() => {})
  answerRef.current = (pitch: number, at: number) => {
    if (!flashing || lock.current || !card) return
    const expected = card.notes[0]?.pitch
    if (expected == null) return
    lock.current = true
    const hit = pitch >= 0 && (octave === 'exact' ? pitch === expected : pitchMod(pitch) === pitchMod(expected))
    const ms = Math.max(0, at - shownAt.current)
    const nextResults = [...cardResults, { hit, ms }]
    setCardResults(nextResults)
    setFlashNote(hit ? `${noteName(expected)} · ${ms} ms` : `是 ${noteName(expected)}`)
    void rememberPitches([{ pitch: expected, hit, reactionMs: ms }]).then(reload)
    window.setTimeout(() => {
      lock.current = false
      if (nextResults.length >= CARDS) {
        setFlashing(false)
        const accuracy = nextResults.filter((item) => item.hit).length / nextResults.length
        const timed = nextResults.filter((item) => item.hit && item.ms <= timerSeconds * 1000).length / nextResults.length
        void saveTrainRun({
          mode: 'sight-flash',
          level: spec.id,
          createdAt: Date.now(),
          pitchAccuracy: accuracy,
          onTimeRate: timerSeconds === 0 ? 1 : timed,
          meanOffsetMs: average(nextResults.map((item) => item.ms)),
          spreadMs: null,
          bpm,
          scoredTiming: timerSeconds > 0,
        }).then(() => {
          reload()
          onSaved()
        })
      } else {
        setCardIndex((index) => index + 1)
        setFlashNote('')
        shownAt.current = performance.now()
      }
    }, 650)
  }

  useEffect(() => {
    onBind((event) => {
      if (phraseLike) drill.push(event)
      else if (event.type !== 'on') return
      // Flash cards: the first key deals the cards instead of answering one.
      else if (!flashing) startFlash()
      else answerRef.current(event.pitch, event.timeMs)
    })
  })

  const goNext = () => {
    setHold(null)
    setReport(null)
    if (!useBank) {
      setSeed((value) => value + 1)
      return
    }
    if (!bank.current) {
      bank.advance()
      return
    }
    const plan = afterExercise({
      items: bank.items,
      seen: new Set(Object.keys(bank.marks)),
      recent: bank.recentIds(),
      currentId: bank.current.id,
      retry: false,
      level: spec.id,
      hand,
      cycleHands: true,
      weakness: weaknessRef.current,
    })
    bank.commitRecent(plan.recent)
    if (plan.hand !== hand) setHand(plan.hand)
    else if (plan.itemId) bank.select(plan.itemId)
  }
  const retryItem = () => {
    retrying.current = true
    setHold(null)
    setReport(null)
    void drill.start()
  }
  goNextRef.current = goNext
  const easeItem = `${hand}:${phrase.itemId || phrase.seed}`
  const ease = useEaseTempo(bpm, setBpm, retryItem)

  useEffect(() => {
    setSession({ done: 0, clean: 0 })
    setOffer(null)
  }, [spec.id])

  useEffect(() => {
    if (hold == null) return
    if (hold <= 0) {
      if (holdFired.current) return
      holdFired.current = true
      setHold(null)
      goNextRef.current()
      return
    }
    holdFired.current = false
    const id = window.setTimeout(() => setHold((value) => (value == null ? null : value - 1)), 1000)
    return () => window.clearTimeout(id)
  }, [hold])

  useEffect(() => {
    if (!active || !phraseLike) return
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
  }, [active, phraseLike, drill.status, report, hold])

  useEffect(() => {
    if (!flashing || timerSeconds <= 0) return
    const id = window.setTimeout(() => answerRef.current(-1, shownAt.current + timerSeconds * 1000), timerSeconds * 1000)
    return () => window.clearTimeout(id)
  }, [flashing, cardIndex, timerSeconds])

  const startFlash = () => {
    setCardIndex(0)
    setCardResults([])
    setFlashNote('')
    setFlashing(true)
    lock.current = false
    shownAt.current = performance.now()
  }

  const hintList = phraseLike ? drill.current : shown?.notes ?? []
  const busy = drill.status === 'playing' || drill.status === 'countin'

  return (
    <div className="train-pane">
      <LevelRail passesLeft={MASTERY_TAKES - qualifyingCount(takes, unlocked)} count={SIGHT_LEVELS.length} prefix="S" value={spec.id} unlocked={unlocked} stars={(id) => levelStars(takes, id)} onChange={setLevel} />
      <div className="train-bar">
        <div className="segmented" role="group" aria-label="视奏题型">
          <button type="button" aria-pressed={kind === 'phrase'} onClick={() => { setReport(null); setHold(null); setKind('phrase') }}>短句</button>
          <button type="button" aria-pressed={kind === 'flash'} onClick={() => { setReport(null); setHold(null); setKind('flash') }}>单音卡片</button>
          <button type="button" aria-pressed={kind === 'weak'} onClick={() => { setReport(null); setHold(null); setKind('weak') }} title="多出你常错的音">弱点</button>
        </div>
        <div className="segmented" role="group" aria-label="哪只手">
          <button type="button" aria-pressed={hand === 'R'} onClick={() => setHand('R')}>右手</button>
          <button type="button" aria-pressed={hand === 'L'} onClick={() => setHand('L')}>左手</button>
          <button type="button" aria-pressed={hand === 'both'} onClick={() => setHand('both')}>{spec.together ? '双手' : '交替'}</button>
        </div>
      </div>
      <div className="train-bar">
        {phraseLike ? (
          <StartStop status={drill.status} onStart={drill.status === 'finished' ? retryItem : () => void drill.start()} onStop={drill.stop} />
        ) : (
          <button type="button" className="button primary" onClick={startFlash} disabled={flashing}>
            {flashing ? `第 ${cardIndex + 1} / ${CARDS} 张` : `开始 ${CARDS} 张`}
          </button>
        )}
        {phraseLike ? (
          <>
            <div className="segmented" role="group" aria-label="判定">
              <button type="button" aria-pressed={timing === 'wait'} onClick={() => setTiming('wait')} title="弹对了才往前走">等我</button>
              <button type="button" aria-pressed={timing === 'strict'} onClick={() => setTiming('strict')} title="跟节拍器">跟拍</button>
            </div>
            <label className="field">速度 {bpm}
              <input type="range" min={40} max={132} value={bpm} onChange={(event) => setBpm(Number(event.target.value))} />
            </label>
          </>
        ) : (
          <div className="segmented" role="group" aria-label="八度">
            <button type="button" aria-pressed={octave === 'any'} onClick={() => setOctave('any')}>任意八度</button>
            <button type="button" aria-pressed={octave === 'exact'} onClick={() => setOctave('exact')}>原位</button>
          </div>
        )}
        <details className="train-more">
          <summary>更多</summary>
          <label className="check"><input type="checkbox" checked={hints} onChange={(event) => setHints(event.target.checked)} />显示音名</label>
          {phraseLike && <label className="check"><input type="checkbox" checked={metronome} onChange={(event) => setMetronome(event.target.checked)} />节拍器</label>}
          {phraseLike && timing === 'strict' && (
            <label className="check" title="数两小节预备拍再进入">
              <input type="checkbox" checked={extraCountIn} onChange={(event) => setExtraCountIn(event.target.checked)} />预备两小节
            </label>
          )}
          {!phraseLike && (
            <label className="field">限时
              <select value={timerSeconds} onChange={(event) => setTimerSeconds(Number(event.target.value))}>
                <option value={0}>不限时</option>
                <option value={3}>3 秒</option>
                <option value={5}>5 秒</option>
                <option value={8}>8 秒</option>
              </select>
            </label>
          )}
          {!phraseLike && <button type="button" className="button ghost" onClick={() => setSeed((value) => value + 17)}>换一组</button>}
        </details>
      </div>
      {phraseLike ? (
        <DrillHint
          status={drill.status}
          timing={timing}
          countBeat={drill.countBeat}
          beatState={drill.beatState}
          last={drill.last}
          judgements={drill.judgements}
          perfectMs={drill.perfectMs}
        />
      ) : (
        <p className="train-hint">{flashNote || (flashing ? '弹出这个音' : '弹任意键发牌')}</p>
      )}
      {hints && hintList.length > 0 && <span className="note-hint">{describeNotes(hintList)}</span>}
      {phraseLike && timing === 'strict' && report && !busy && <EaseOffer bpm={ease.offerFor(easeItem)} onAccept={ease.accept} />}
      {shown && (
        <div className="score-frame train-score">
          <Suspense fallback={<div className="score-skeleton" aria-label="正在打开乐谱" />}>
            <ScoreView xml={shown.xml} notes={shown.notes} ref={phraseLike ? scoreRef : undefined} onReady={() => {}} onError={() => {}} />
          </Suspense>
        </div>
      )}
      {phraseLike && (drill.status === 'playing' || report) && (
        <p className="score-legend">
          <span><i className="legend-dot is-good" />绿：准时</span>
          {timing === 'strict' && <span><i className="legend-dot is-warn" />黄：偏早/偏晚/长音松早</span>}
          <span><i className="legend-dot is-bad" />红：错音/漏弹</span>
        </p>
      )}
      {phraseLike && report && <ResultLine summary={report.summary} feedback={report.feedback} timing={timing === 'strict'} />}
      {phraseLike && report && drill.holds && <p className="device-note">{drill.holds}</p>}
      {!phraseLike && cardResults.length > 0 && (
        <p className="train-result">
          这组 {cardResults.filter((item) => item.hit).length}/{cardResults.length} 正确
          {`，平均 ${Math.round(average(cardResults.map((item) => item.ms)) ?? 0)} ms`}
        </p>
      )}
      {phraseLike && (
        <ContinueBar
          continuous={continuous}
          onContinuous={onContinuous}
          onRetry={retryItem}
          onNext={goNext}
          busy={busy}
          sessionDone={session.done}
          sessionClean={session.clean}
          itemId={useBank ? bank.current?.id : undefined}
          hold={hold}
          stayed={continuous && report != null && !report.clean}
          nextHandLabel={useBank ? handName(nextHand(hand), spec.together) : undefined}
          offer={offer != null}
          down={offer === 'down'}
          onAccept={() => {
            const step = offer === 'down' ? -1 : 1
            setOffer(null)
            setHold(null)
            setReport(null)
            if (bank.current) bank.commitRecent([...bank.recentIds(), bank.current.id].slice(-8))
            setLevel(Math.max(1, Math.min(SIGHT_LEVELS.length, spec.id + step)))
          }}
          onStay={() => {
            if (offer === 'up') declined.current.add(spec.id)
            setOffer(null)
          }}
        />
      )}
      {phraseLike && phrase.notes.length > 0 && (
        <DemoBar
          notes={phrase.notes}
          bpm={bpm}
          startBeat={0}
          endBeat={Math.max(...phrase.notes.map((note) => note.beat + note.duration))}
          practiceHands={hand}
          loop={false}
          disabled={busy}
          onBeat={(beat) => scoreRef.current?.setBeat(beat)}
        />
      )}
      {useBank && (
        <BankBar
          items={bank.items}
          currentId={bank.current?.id}
          marks={bank.marks}
          open={bank.open}
          onToggle={() => bank.setOpen((value) => !value)}
          onPick={(id) => { setReport(null); bank.pick(id) }}
        />
      )}
      {useBank && bank.current && <p className="device-note">第 {bankNumber(bank.current.id)} 题 · {bank.current.source}</p>}
      {kind === 'weak' && (
        <p className="device-note">
          {stats.some((row) => row.errors > 0)
            ? '按你最近常错的音实时生成短句。'
            : '还没有错音记录，先按当前级别随机出题；弹几遍后会自动偏向薄弱音。'}
        </p>
      )}
      {spec.id === 3 || spec.id === 6 || spec.id === 10 ? (
        <div className="omr-actions">
          <span className="device-note">过关试奏，只读一遍：</span>
          {spec.id >= 3 && <button type="button" className="button ghost" onClick={() => onCheckpoint('os-twinkle-twinkle-little-star')}>小星星</button>}
          {spec.id >= 6 && <button type="button" className="button ghost" onClick={() => onCheckpoint('os-ode-to-joy')}>欢乐颂</button>}
          {spec.id >= 10 && <button type="button" className="button ghost" onClick={() => onCheckpoint('noc-bach-menuet-bwv-anh-113')}>小步舞曲</button>}
        </div>
      ) : null}
      <HeatKeys stats={stats} />
      <LevelInfo
        title={`S${spec.id} · ${spec.title}`}
        detail={spec.detail}
        source={spec.source}
        rule="同一级先右手、再左手、再双手。连续练习按这个顺序换题，不自动升级。3 条不同的曲子第一次就干净通过，才算过关。"
      />
    </div>
  )
}

function handName(hand: 'R' | 'L' | 'both', together: boolean): string {
  if (hand === 'R') return '右手'
  if (hand === 'L') return '左手'
  return together ? '双手' : '交替'
}

function ResultLine({ summary, feedback, timing }: { summary: RunSummary; feedback: SightFeedbackSummary; timing: boolean }) {
  const accuracy = summary.expected === 0 ? 0 : Math.round((summary.hits / summary.expected) * 100)
  const onTime = summary.expected === 0 ? 0 : Math.round((summary.perfects / summary.expected) * 100)
  return (
    <div className="sight-report">
      <p className="train-result">
        音高 {accuracy}%（中 {feedback.hits}/{feedback.expected} · 错 {feedback.wrongs} · 漏 {feedback.misses}
        {feedback.extras > 0 ? ` · 多 ${feedback.extras}` : ''}）
        {timing ? ` · 准时 ${onTime}%` : ''}
      </p>
      {feedback.timingTip && <p className="device-note">{feedback.timingTip}</p>}
      {feedback.mistakes.length > 0 && (
        <ul className="device-note sight-mistakes">
          {feedback.mistakes.map((item, index) => (
            <li key={`${item}-${index}`}>{item}</li>
          ))}
        </ul>
      )}
      {feedback.paceTip && <p className="device-note">{feedback.paceTip}</p>}
    </div>
  )
}

function hitNote(note: ScoreNote, judgements: readonly Judgement[]): boolean {
  return judgements.some((item) => item.noteId === note.id && item.result === 'hit')
}

function pitchMod(pitch: number): number {
  return ((pitch % 12) + 12) % 12
}

function average(values: number[]): number | null {
  if (values.length === 0) return null
  return values.reduce((sum, value) => sum + value, 0) / values.length
}
