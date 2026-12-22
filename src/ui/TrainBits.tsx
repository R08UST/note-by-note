import type { Judgement } from '../judge/types'
import type { PitchStatRecord } from '../storage/db'
import { noteName } from '../score/pitch'
import type { DrillBeatState } from '../train/drillFeedback'
import { describeJudgement, judgementTone } from './format'
import { audioUnlocked } from './useDrill'

export function HeatKeys({ stats }: { stats: readonly PitchStatRecord[] }) {
  const byPitch = new Map(stats.map((stat) => [stat.pitch, stat]))
  const low = 48
  const high = 84
  const keys: number[] = []
  for (let pitch = low; pitch <= high; pitch += 1) keys.push(pitch)
  const worst = [...stats].filter((stat) => stat.seen > 0).sort((a, b) => b.errors / b.seen - a.errors / a.seen).slice(0, 5)
  return (
    <div className="heat">
      <div className="heat-keys" aria-label="错误率">
        {keys.map((pitch) => {
          const stat = byPitch.get(pitch)
          const rate = stat && stat.seen > 0 ? stat.errors / stat.seen : 0
          const black = [1, 3, 6, 8, 10].includes(((pitch % 12) + 12) % 12)
          return (
            <span
              key={pitch}
              className={black ? 'heat-key is-black' : 'heat-key'}
              style={{ background: heatColor(rate, stat?.seen ?? 0) }}
              title={stat ? `${noteName(pitch)} 错 ${Math.round(rate * 100)}%` : noteName(pitch)}
            />
          )
        })}
      </div>
      {worst.length > 0 && (
        <p className="device-note">
          容易错的音：
          {worst.map((stat) => `${noteName(stat.pitch)} ${Math.round((stat.errors / stat.seen) * 100)}%`).join(' · ')}
        </p>
      )}
    </div>
  )
}

function heatColor(rate: number, seen: number): string {
  if (seen === 0) return '#2a231c'
  const mix = Math.min(1, rate)
  const red = Math.round(42 + mix * 170)
  const green = Math.round(80 - mix * 40)
  return `rgb(${red}, ${green}, 48)`
}

export function LevelRail({
  count,
  value,
  unlocked,
  stars,
  prefix = 'L',
  passesLeft,
  onChange,
}: {
  count: number
  value: number
  unlocked: number
  stars: (level: number) => 0 | 1 | 2 | 3
  onChange: (level: number) => void
  prefix?: string
  /** Items still to pass on the highest open level before the next one opens. */
  passesLeft: number
}) {
  return (
    <div className="level-rail" role="listbox" aria-label="级别">
      {Array.from({ length: count }, (_, index) => {
        const level = index + 1
        const open = level <= unlocked
        const mark = '★'.repeat(stars(level)) + '☆'.repeat(3 - stars(level))
        return (
          <button
            key={level}
            type="button"
            role="option"
            aria-selected={value === level}
            disabled={!open}
            className={value === level ? 'level-chip is-selected' : 'level-chip'}
            onClick={() => onChange(level)}
            title={open ? mark : level === unlocked + 1 ? `${prefix}${unlocked} 再过 ${passesLeft} 题就解锁，要第一次弹就过` : '先通过上一级'}
          >
            <strong>{prefix}{level}</strong>
            <span>{open ? mark : level === unlocked + 1 ? `差 ${passesLeft} 题` : '锁定'}</span>
          </button>
        )
      })}
    </div>
  )
}

type DrillStatus = 'idle' | 'countin' | 'playing' | 'finished'

/** One button that starts a take and stops it, so the main action never moves. */
export function StartStop({ status, disabled, onStart, onStop }: { status: DrillStatus; disabled?: boolean; onStart: () => void; onStop: () => void }) {
  const busy = status === 'playing' || status === 'countin'
  return (
    <button type="button" className={busy ? 'button stop' : 'button primary'} disabled={!busy && disabled} onClick={busy ? onStop : onStart}>
      {busy ? '停止' : status === 'finished' ? '再来一遍' : '开始'}
    </button>
  )
}

/** Live beat pulse and judgement readout in one compact bar under the toolbar. */
export function DrillHint({
  status,
  timing,
  countBeat,
  beatState,
  last,
  judgements = [],
  perfectMs,
}: {
  status: DrillStatus
  timing: 'wait' | 'strict'
  countBeat: number | null
  beatState?: DrillBeatState | null
  last?: Judgement | null
  judgements?: readonly Judgement[]
  perfectMs?: number
}) {
  if (status === 'countin') {
    const label = beatState
      ? beatState.countInBars > 1
        ? `预备 第 ${beatState.bar}/${beatState.countInBars} 小节 · ${beatState.countBeat}/${beatState.countTotal}`
        : `预备 ${beatState.beat}/${beatState.beatsPerBar}`
      : `预备 ${countBeat ?? ''}`
    return (
      <div className="drill-live is-count" role="status" aria-live="polite">
        <span className="train-hint is-count">{label}</span>
        {beatState && <BeatDots beatState={beatState} />}
      </div>
    )
  }
  if (status === 'playing') {
    const hits = judgements.filter((item) => item.result === 'hit').length
    const wrongs = judgements.filter((item) => item.result === 'wrong').length
    const misses = judgements.filter((item) => item.result === 'miss').length
    const extras = judgements.filter((item) => item.result === 'extra').length
    const tone = last ? judgementTone(last, perfectMs) : 'idle'
    return (
      <div className="drill-live" role="status" aria-live="polite">
        {timing === 'strict' && beatState && (
          <div className="drill-pulse">
            <span className="drill-bar-label">第 {beatState.bar} 小节</span>
            <BeatDots beatState={beatState} />
          </div>
        )}
        <span className={`drill-last tone-${tone}`}>
          {last ? describeJudgement(last, perfectMs) : timing === 'wait' ? '按谱弹，弹对了光标才往前走' : '跟着节拍器弹'}
        </span>
        {judgements.length > 0 && (
          <span className="drill-tally">
            中 {hits} · 错 {wrongs} · 漏 {misses}
            {extras > 0 ? ` · 多 ${extras}` : ''}
          </span>
        )}
      </div>
    )
  }
  if (status === 'idle' && timing === 'strict' && !audioUnlocked()) return <p className="train-hint">先点一次「开始」：浏览器要点过一下才放节拍器。之后弹任意键就能开始。</p>
  if (status === 'idle') return <p className="train-hint">{timing === 'wait' ? '弹第一个音就开始，不用点按钮' : '弹任意键开始，先跟节拍器数拍'}</p>
  return null
}

function BeatDots({ beatState }: { beatState: DrillBeatState }) {
  return (
    <span className="beat-dots" aria-label={`第 ${beatState.beat} 拍，共 ${beatState.beatsPerBar} 拍`}>
      {Array.from({ length: beatState.beatsPerBar }, (_, index) => {
        const number = index + 1
        const active = number === beatState.beat
        const classes = ['beat-dot']
        if (number === 1) classes.push('is-downbeat')
        if (active) classes.push('is-active')
        return (
          <span key={number} className={classes.join(' ')}>
            {number}
          </span>
        )
      })}
    </span>
  )
}

/** Level explanation and sources, folded away until asked for. */
export function LevelInfo({ title, detail, source, rule }: { title: string; detail: string; source?: string; rule?: string }) {
  return (
    <details className="level-info">
      <summary>{title}</summary>
      <p>{detail}</p>
      {rule && <p>{rule}</p>}
      {source && <p className="device-note">依据：{source}</p>}
    </details>
  )
}
