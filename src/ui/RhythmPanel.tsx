import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { PlayedEvent, ScoreNote } from '../judge/types'
import type { BeatBucketSummary, RunSummary } from '../report/summary'
import { noteName } from '../score/pitch'
import type { TimeSignature } from '../score/parseMusicXml'
import { latestRun, listTrainRuns, type TrainRunRecord } from '../storage/db'
import { saveTrainRunAndTake } from '../storage/upload'
import { METRONOME_MODES, type MetronomeMode } from '../transport/metronome'
import { MASTERY_TAKES, PITCH_GATE, TIME_GATE, levelStars, qualifyingCount, unlockedThrough, type TakeScore } from '../train/mastery'
import { afterExercise, bankFileName, exerciseFromBank } from '../train/bank'
import { shouldAutoAdvance } from '../train/drillFeedback'
import {
  OFFBEAT_PATTERNS,
  POLYRHYTHM_PATTERNS,
  generateHandsRhythm,
  generateOffbeat,
  generatePolyrhythm,
  generatePulse,
  generatePulseAndRhythm,
  generateRhythm,
  matchRhythmPitch,
  onTimeRate,
  pitchAccuracy,
  readTiming,
  rhythmFromPiece,
  rhythmHandPitches,
  RHYTHM_LEVELS,
  rhythmLevel,
  worstMeasures,
  type OffbeatPattern,
  type PolyrhythmPattern,
  type RhythmMatch,
  type TimingReadout,
} from '../train/rhythm'
import { DrillHint, LevelInfo, LevelRail, StartStop } from './TrainBits'
import { BankBar } from './BankBar'
import { ContinueBar } from './ContinueBar'
import { bankNumber, useQuestionBank } from './useQuestionBank'
import { DemoBar } from './DemoBar'
import type { ScoreHandle } from './ScoreView'
import { EaseOffer, useEaseTempo } from './useEaseTempo'
import { recall, remember, wholeNumber } from './remember'
import { useDrill, type DrillFlashes } from './useDrill'
import { timingForExercise } from '../train/timing'

const ScoreView = lazy(() => import('./ScoreView').then((mod) => ({ default: mod.ScoreView })))

interface RhythmPanelProps {
  active: boolean
  latencyOffsetMs: number
  piece: { id: string; title: string; notes: ScoreNote[]; time: TimeSignature } | null
  onBind: (push: (event: PlayedEvent) => void) => void
  onFlashes?: (flashes: DrillFlashes) => void
  onSaved: () => void
  continuous: boolean
  onContinuous: (value: boolean) => void
}

type RhythmKind = 'line' | 'offbeat' | 'poly' | 'hands' | 'beat' | 'pulse' | 'piece'

export function RhythmPanel({ active, latencyOffsetMs, piece, onBind, onFlashes, onSaved, continuous, onContinuous }: RhythmPanelProps) {
  // Null until the history says how far the player has got, unless a level was picked before.
  const [level, setLevel] = useState(() => recall('rhythm-level', wholeNumber(1, RHYTHM_LEVELS.length)))
  const [kind, setKind] = useState<RhythmKind>('line')
  const [offbeatPattern, setOffbeatPattern] = useState<OffbeatPattern>('pure')
  const [polyPattern, setPolyPattern] = useState<PolyrhythmPattern>('3v2-slow')
  const [bpm, setBpm] = useState(() => recall('rhythm-bpm', wholeNumber(40, 144)) ?? 72)
  const [autoTempo, setAutoTempo] = useState(true)
  const [metronome, setMetronome] = useState(true)
  const [metroMode, setMetroMode] = useState<MetronomeMode>('quarter')
  const [rule, setRule] = useState<RhythmMatch>('any')
  const [chosen, setChosen] = useState(60)
  const [subdivision, setSubdivision] = useState<'quarter' | 'eighth'>('quarter')
  const [seed, setSeed] = useState(4)
  const [fromMeasure, setFromMeasure] = useState(1)
  const [toMeasure, setToMeasure] = useState(4)
  const [useWorst, setUseWorst] = useState(false)
  const [worst, setWorst] = useState<number[]>([])
  const [runs, setRuns] = useState<TrainRunRecord[]>([])
  const [report, setReport] = useState<RunSummary | null>(null)
  const [lastClean, setLastClean] = useState<boolean | null>(null)
  const [readout, setReadout] = useState<TimingReadout | null>(null)
  const [hold, setHold] = useState<number | null>(null)
  const [session, setSession] = useState({ done: 0, clean: 0 })
  const [offer, setOffer] = useState(false)
  const scoreRef = useRef<ScoreHandle>(null)
  const declined = useRef<Set<number>>(new Set())
  const attempted = useRef<Set<string>>(new Set())
  const retrying = useRef(false)
  const continuousRef = useRef(continuous)
  continuousRef.current = continuous
  const goNextRef = useRef<() => void>(() => {})
  const holdFired = useRef(false)

  const reload = () => {
    void listTrainRuns().then(setRuns)
  }
  useEffect(reload, [])
  useEffect(() => {
    if (!piece) return
    void latestRun(piece.id).then((run) => setWorst(worstMeasures(run?.errorsPerMeasure ?? [])))
  }, [piece])

  const takes: TakeScore[] = runs
    .filter((run) => run.mode === 'rhythm' || run.mode === 'rhythm-hands')
    .map((run) => ({
      level: run.level,
      pitchAccuracy: run.pitchAccuracy,
      onTimeRate: run.onTimeRate,
      scoredTiming: true,
      seed: run.seed,
      itemId: run.itemId,
      firstAttempt: run.firstAttempt,
    }))
  const unlocked = unlockedThrough(takes, RHYTHM_LEVELS.length)
  const spec = rhythmLevel(Math.min(level ?? 1, unlocked))
  useEffect(() => {
    if (level != null) remember('rhythm-level', level)
    else if (runs.length > 0) setLevel(unlocked)
  }, [level, runs, unlocked])
  const bank = useQuestionBank(bankFileName('r', spec.id), kind === 'line')

  const offbeatSpec = OFFBEAT_PATTERNS.find((item) => item.id === offbeatPattern) ?? OFFBEAT_PATTERNS[0]!
  const polySpec = POLYRHYTHM_PATTERNS.find((item) => item.id === polyPattern) ?? POLYRHYTHM_PATTERNS[0]!
  const twoHands = kind === 'hands' || kind === 'beat' || kind === 'poly' || (kind === 'offbeat' && offbeatSpec.twoHands)

  const exercise = useMemo(() => {
    if (kind === 'offbeat') return generateOffbeat(offbeatPattern, seed)
    if (kind === 'poly') return generatePolyrhythm(polyPattern)
    if (kind === 'hands') return generateHandsRhythm(seed)
    if (kind === 'beat') return generatePulseAndRhythm(spec.id, seed)
    if (kind === 'pulse') return generatePulse(subdivision)
    if (kind === 'piece') {
      const measures = useWorst && worst.length > 0 ? worst : rangeMeasures(fromMeasure, toMeasure)
      return rhythmFromPiece({ notes: piece?.notes ?? [], measures, time: piece?.time ?? { beats: 4, beatType: 4 } })
    }
    if (bank.current) {
      const number = bankNumber(bank.current.id)
      return exerciseFromBank(bank.current, `节奏 R${spec.id} · 第 ${number} 题`, 'R')
    }
    return generateRhythm(spec.id, seed)
  }, [kind, offbeatPattern, polyPattern, seed, spec.id, subdivision, useWorst, worst, fromMeasure, toMeasure, piece, bank.current])

  const handPitches = useMemo(() => rhythmHandPitches(exercise.notes), [exercise.notes])
  const matchRule: RhythmMatch = twoHands ? 'hands' : rule
  const drill = useDrill({
    active,
    notes: exercise.notes,
    bpm,
    timing: 'strict',
    metronome,
    metroMode,
    latencyOffsetMs,
    time: exercise.time,
    level: spec.id,
    countInBars: 2,
    scoreRef,
    match: (played, upcoming) => matchRhythmPitch(played, upcoming, matchRule, chosen, handPitches),
    onKeyRestart: () => {
      if (hold != null) return false
      retrying.current = kind === 'line'
      setReport(null)
      return true
    },
    onDone: (summary, judgements, _touches, take) => {
      setReport(summary)
      setReadout(readTiming(exercise.notes, judgements, timingForExercise(exercise.notes, bpm, spec.id).perfectMs))
      const accuracy = pitchAccuracy(summary)
      const timing = onTimeRate(summary)
      const mode =
        kind === 'offbeat'
          ? 'rhythm-offbeat'
          : kind === 'poly'
            ? 'rhythm-poly'
            : kind === 'hands'
              ? 'rhythm-hands'
              : kind === 'pulse'
                ? 'pulse'
                : kind === 'piece'
                  ? 'rhythm-piece'
                  : 'rhythm'
      const itemId =
        kind === 'line'
          ? bank.current?.id ?? ''
          : kind === 'offbeat'
            ? `offbeat-${offbeatPattern}`
            : kind === 'poly'
              ? `poly-${polyPattern}`
              : ''
      const retry = retrying.current
      retrying.current = false
      const firstAttempt = Boolean(itemId) && !retry && !attempted.current.has(itemId) && !bank.marks[itemId]
      if (itemId) attempted.current.add(itemId)
      const clean = accuracy >= PITCH_GATE && timing >= TIME_GATE
      setLastClean(clean)
      // A take nobody played says nothing about the tempo.
      const climbed = take.events.length > 0 && ease.note({ item: easeItem, bpm, clean }).climbed
      if (kind === 'line' && !ease.easing()) remember('rhythm-bpm', bpm)
      void saveTrainRunAndTake(take, {
        mode,
        level: kind === 'line' ? spec.id : 0,
        createdAt: Date.now(),
        pitchAccuracy: accuracy,
        onTimeRate: timing,
        meanOffsetMs: summary.meanOffsetMs,
        spreadMs: summary.timingSpreadMs,
        bpm,
        scoredTiming: true,
        seed: kind === 'line' ? bankNumber(itemId) : seed,
        itemId: itemId || undefined,
        firstAttempt: kind === 'line' ? firstAttempt : undefined,
      }).then(() => {
        reload()
        onSaved()
      })
      if (kind === 'line' && itemId) {
        bank.finish(clean)
        setSession((value) => ({ done: value.done + 1, clean: value.clean + (clean ? 1 : 0) }))
        if (firstAttempt && clean && !declined.current.has(spec.id) && spec.id < RHYTHM_LEVELS.length) {
          const take: TakeScore = { level: spec.id, pitchAccuracy: accuracy, onTimeRate: timing, scoredTiming: true, itemId, firstAttempt: true }
          const before = qualifyingCount(takes, spec.id)
          const after = qualifyingCount([...takes, take], spec.id)
          if (before < MASTERY_TAKES && after >= MASTERY_TAKES) setOffer(true)
        }
        if (shouldAutoAdvance(continuousRef.current, clean)) setHold(3)
      }
      if (autoTempo && clean && !climbed) setBpm((value) => Math.min(Math.round(spec.startBpm * 1.5), value + 5))
    },
  })

  useEffect(() => {
    onBind((event) => drill.push(event))
  })

  useEffect(() => {
    onFlashes?.(drill.flashes)
  }, [drill.flashes, onFlashes])

  useEffect(() => {
    if (!continuous) setHold(null)
  }, [continuous])

  const goNext = () => {
    setHold(null)
    setReport(null)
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
      hand: 'R',
      cycleHands: false,
    })
    bank.commitRecent(plan.recent)
    if (plan.itemId) bank.select(plan.itemId)
  }
  const retryItem = () => {
    retrying.current = true
    setHold(null)
    setReport(null)
    void drill.start()
  }
  goNextRef.current = goNext
  const easeItem = `${kind}:${kind === 'offbeat' ? offbeatPattern : kind === 'poly' ? polyPattern : bank.current?.id ?? ''}:${seed}`
  const ease = useEaseTempo(bpm, setBpm, retryItem)

  useEffect(() => {
    setSession({ done: 0, clean: 0 })
    setOffer(false)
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
    if (!active || kind !== 'line') return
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
  }, [active, kind, drill.status, report, hold])

  const busy = drill.status === 'playing' || drill.status === 'countin'

  return (
    <div className="train-pane">
      <LevelRail passesLeft={MASTERY_TAKES - qualifyingCount(takes, unlocked)} count={RHYTHM_LEVELS.length} prefix="R" value={spec.id} unlocked={unlocked} stars={(id) => levelStars(takes, id)} onChange={setLevel} />
      <div className="train-bar">
        <div className="segmented" role="group" aria-label="节奏题型">
          <button type="button" aria-pressed={kind === 'line'} onClick={() => { setReport(null); setKind('line') }}>单行</button>
          <button type="button" aria-pressed={kind === 'offbeat'} onClick={() => { setReport(null); setKind('offbeat') }}>反拍</button>
          <button type="button" aria-pressed={kind === 'poly'} onClick={() => { setReport(null); setKind('poly'); setBpm(polySpec.recommendedBpm) }}>复合</button>
          <button type="button" aria-pressed={kind === 'hands'} onClick={() => { setReport(null); setKind('hands') }}>双手</button>
          <button type="button" aria-pressed={kind === 'beat'} onClick={() => { setReport(null); setKind('beat') }}>拍加节奏</button>
          <button type="button" aria-pressed={kind === 'pulse'} onClick={() => { setReport(null); setKind('pulse') }}>跟拍</button>
          <button type="button" aria-pressed={kind === 'piece'} onClick={() => { setReport(null); setKind('piece') }}>从曲目</button>
        </div>
      </div>
      {kind === 'offbeat' && (
        <div className="train-bar">
          <div className="segmented" role="group" aria-label="反拍专项">
            {OFFBEAT_PATTERNS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={offbeatPattern === item.id}
                disabled={busy}
                onClick={() => { setReport(null); setOffbeatPattern(item.id) }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {kind === 'poly' && (
        <div className="train-bar">
          <div className="segmented" role="group" aria-label="复合节奏">
            {POLYRHYTHM_PATTERNS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={polyPattern === item.id}
                disabled={busy}
                onClick={() => { setReport(null); setPolyPattern(item.id); setBpm(item.recommendedBpm) }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="train-bar">
        <StartStop status={drill.status} disabled={exercise.notes.length === 0} onStart={drill.status === 'finished' && kind === 'line' ? retryItem : () => void drill.start()} onStop={drill.stop} />
        {(kind === 'hands' || kind === 'beat' || (kind === 'offbeat' && (offbeatPattern === 'pure' || offbeatPattern === 'sixteenth'))) && (
          <button type="button" className="button ghost" disabled={busy} onClick={() => { setReport(null); setSeed((value) => value + 9) }}>换一题</button>
        )}
        <label className="field">速度 {bpm}
          <input type="range" min={40} max={144} value={bpm} onChange={(event) => setBpm(Number(event.target.value))} />
        </label>
        {metronome && (
          <div className="segmented" role="group" aria-label="节拍器细分">
            {METRONOME_MODES.map((item) => (
              <button key={item.id} type="button" aria-pressed={metroMode === item.id} disabled={busy} onClick={() => setMetroMode(item.id)}>
                {item.label}
              </button>
            ))}
          </div>
        )}
        {kind === 'pulse' && (
          <div className="segmented" role="group" aria-label="跟拍密度">
            <button type="button" aria-pressed={subdivision === 'quarter'} onClick={() => setSubdivision('quarter')}>四分</button>
            <button type="button" aria-pressed={subdivision === 'eighth'} onClick={() => setSubdivision('eighth')}>八分</button>
          </div>
        )}
        <details className="train-more">
          <summary>更多</summary>
          <label className="check"><input type="checkbox" checked={autoTempo} onChange={(event) => setAutoTempo(event.target.checked)} />通过后加速</label>
          <label className="check"><input type="checkbox" checked={metronome} onChange={(event) => setMetronome(event.target.checked)} />节拍器</label>
          {!twoHands && (
            <div className="segmented" role="group" aria-label="哪一个键算对">
              <button type="button" aria-pressed={rule === 'any'} onClick={() => setRule('any')}>任意键</button>
              <button type="button" aria-pressed={rule === 'chosen'} onClick={() => setRule('chosen')}>指定音</button>
            </div>
          )}
          {!twoHands && rule === 'chosen' && (
            <label className="field">音
              <select value={chosen} onChange={(event) => setChosen(Number(event.target.value))}>
                {[48, 50, 52, 53, 55, 57, 59, 60, 62, 64, 65, 67, 69, 71, 72].map((pitch) => (
                  <option key={pitch} value={pitch}>{noteName(pitch)}</option>
                ))}
              </select>
            </label>
          )}
        </details>
      </div>
      {kind === 'piece' && (
        <div className="train-bar">
          <label className="field">从
            <input type="number" min={1} value={fromMeasure} onChange={(event) => setFromMeasure(Number(event.target.value) || 1)} />
          </label>
          <label className="field">到
            <input type="number" min={1} value={toMeasure} onChange={(event) => setToMeasure(Number(event.target.value) || 1)} />
          </label>
          <label className="check">
            <input type="checkbox" checked={useWorst} onChange={(event) => setUseWorst(event.target.checked)} />
            上次最弱的小节{worst.length > 0 ? `（${worst.join('、')}）` : ''}
          </label>
        </div>
      )}
      {kind === 'piece' && !piece && <p className="score-status">先在练习里打开一首曲子，再抽它的节奏。</p>}
      {kind === 'offbeat' && <p className="device-note">{offbeatSpec.hint}</p>}
      {kind === 'poly' && <p className="device-note">{polySpec.hint}</p>}
      {(kind === 'hands' || kind === 'beat') && <p className="device-note">中央 C 以上算右手，以下算左手。</p>}
      {metronome && metroMode === 'offbeat' && <p className="device-note">反拍节拍器：预备拍按正拍数，进入乐谱后只在反拍（&）响。</p>}
      <DrillHint
        status={drill.status}
        timing="strict"
        countBeat={drill.countBeat}
        beatState={drill.beatState}
        last={drill.last}
        judgements={drill.judgements}
        perfectMs={drill.perfectMs}
      />
      {report && !busy && <EaseOffer bpm={ease.offerFor(easeItem)} onAccept={ease.accept} />}
      <div className="score-frame train-score">
        <Suspense fallback={<div className="score-skeleton" aria-label="正在打开乐谱" />}>
          <ScoreView xml={exercise.xml} notes={exercise.notes} ref={scoreRef} onReady={() => {}} onError={() => {}} />
        </Suspense>
      </div>
      {report && (
        <div className="rhythm-report">
          <p className="train-result">
            打中 {Math.round(pitchAccuracy(report) * 100)}% · 准时 {Math.round(onTimeRate(report) * 100)}%
          </p>
          {report.beatBreakdown && (
            <div className="beat-split-inline" aria-label="正拍与反拍统计">
              <span>正拍：{formatBucketSummary(report.beatBreakdown.onBeat)}</span>
              <span>反拍 / 子拍：{formatBucketSummary(report.beatBreakdown.offBeat)}</span>
            </div>
          )}
          {drill.holds && <p className="rhythm-verdict">{drill.holds}</p>}
          {readout && (
            <>
              {readout.lines.map((line) => <p key={line} className="rhythm-verdict">{line}</p>)}
              <div className="timing-rows" role="list" aria-label="每小节的早晚，中线是拍点，阴影是准时范围">
                <div className="timing-row timing-axis" aria-hidden="true"><span /><div><span>早</span><span>拍点</span><span>晚</span></div><span /></div>
                {readout.measures.map((row) => (
                  <div key={row.measure} className="timing-row" role="listitem">
                    <span>第 {row.measure} 小节</span>
                    <div className="timing-track">
                      <b style={{ left: `${trackPos(-readout.perfectMs)}%`, right: `${100 - trackPos(readout.perfectMs)}%` }} />
                      {row.offsets.map((offset, index) => (
                        <i
                          key={index}
                          className={Math.abs(offset) <= readout.perfectMs ? 'tone-good' : 'tone-warn'}
                          style={{ left: `${trackPos(offset)}%` }}
                          title={`${offset > 0 ? '晚' : '早'} ${Math.abs(Math.round(offset))} ms`}
                        />
                      ))}
                    </div>
                    <span className="tone-bad">{row.missed > 0 ? `漏 ${row.missed}` : ''}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
      {kind === 'line' && (
        <ContinueBar
          continuous={continuous}
          onContinuous={onContinuous}
          onRetry={retryItem}
          onNext={goNext}
          busy={busy}
          sessionDone={session.done}
          sessionClean={session.clean}
          itemId={bank.current?.id}
          hold={hold}
          stayed={continuous && report != null && lastClean === false}
          offer={offer}
          onAccept={() => {
            setOffer(false)
            setHold(null)
            setReport(null)
            if (bank.current) bank.commitRecent([...bank.recentIds(), bank.current.id].slice(-8))
            setLevel(Math.min(RHYTHM_LEVELS.length, spec.id + 1))
          }}
          onStay={() => {
            declined.current.add(spec.id)
            setOffer(false)
          }}
        />
      )}
      {exercise.notes.length > 0 && (
        <DemoBar
          notes={exercise.notes}
          bpm={bpm}
          startBeat={0}
          endBeat={Math.max(...exercise.notes.map((note) => note.beat + note.duration))}
          practiceHands={twoHands ? 'both' : 'R'}
          loop={false}
          disabled={busy}
          onBeat={(beat) => scoreRef.current?.setBeat(beat)}
        />
      )}
      {kind === 'line' && (
        <BankBar
          items={bank.items}
          currentId={bank.current?.id}
          marks={bank.marks}
          open={bank.open}
          onToggle={() => bank.setOpen((value) => !value)}
          onPick={(id) => { setReport(null); bank.pick(id) }}
        />
      )}
      {kind === 'line' && bank.current && <p className="device-note">第 {bankNumber(bank.current.id)} 题 · {bank.current.source}</p>}
      <LevelInfo title={`R${spec.id} · ${spec.title}`} detail={spec.detail} source={spec.source} rule="先跟稳拍子，再打节奏。干净通过后速度加 5。预备是两小节。" />
    </div>
  )
}

function rangeMeasures(from: number, to: number): number[] {
  const low = Math.max(1, Math.min(from, to))
  const high = Math.max(from, to)
  const measures: number[] = []
  for (let measure = low; measure <= high && measures.length < 8; measure += 1) measures.push(measure)
  return measures
}

/** Where an offset sits on a ±250 ms track (the widest hit window), as a percent from the left. */
function trackPos(offsetMs: number): number {
  return clamp(((offsetMs + 250) / 500) * 100, 2, 98)
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

function formatBucketSummary(bucket: BeatBucketSummary): string {
  if (bucket.judged === 0) return '—'
  const rate = Math.round((bucket.perfects / bucket.judged) * 100)
  const parts = [`准时 ${rate}% (${bucket.hits}/${bucket.judged})`]
  if (bucket.meanOffsetMs != null) {
    const ms = Math.round(bucket.meanOffsetMs)
    if (Math.abs(ms) >= 5) parts.push(ms > 0 ? `偏晚 +${ms} ms` : `偏早 ${ms} ms`)
  }
  if (bucket.misses > 0) parts.push(`漏 ${bucket.misses}`)
  return parts.join(' · ')
}
