import { useState } from 'react'
import type { Hand } from '../judge/types'
import {
  barsText,
  daysAgoText,
  KIND_ZH,
  lastSession,
  measureProgress,
  MODE_ZH,
  planToday,
  STAGE_ZH,
  type CoachRun,
  type MeasureProgress,
  type Prescription,
} from '../report/coach'
import { troubleSpots } from '../report/weakSpots'

const HAND_ZH: Record<Hand, string> = { L: '左手', R: '右手' }
const HANDS_ZH = { both: '双手', L: '左手', R: '右手' } as const

interface CoachCardProps {
  /** Saved runs of this piece, newest first. */
  runs: readonly CoachRun[]
  /** Every measure number of the piece, in order. */
  measures: readonly number[]
  oneHanded: boolean
  onApply: (plan: Prescription) => void
  onPracticeAround: (measure: number) => void
}

function cellTitle(item: MeasureProgress): string {
  const parts = [`第 ${item.measure} 小节：${STAGE_ZH[item.stage]}`]
  if (item.slipped) parts.push('最近又出错')
  if (item.due) parts.push(`${item.idleDays} 天没弹，该复习了`)
  return `${parts.join('，')}。点一下循环这一段。`
}

/** The coach above the score: what happened last time, what to practise today, and how far each bar has come. */
export function CoachCard({ runs, measures, oneHanded, onApply, onPracticeAround }: CoachCardProps) {
  // ponytail: read once per mount; a page left open past 4 am keeps yesterday's view until reopened.
  const [now] = useState(Date.now)
  if (runs.length === 0) return null
  const recap = lastSession(runs, now)
  const plan = planToday(runs, measures, now, oneHanded)
  const progress = measureProgress(runs, measures, now, oneHanded)
  const trouble = troubleSpots(runs).filter((spot) => measures.includes(spot.measure))
  const stageCounts = [4, 3, 2, 1, 0]
    .map((stage) => [stage, progress.filter((item) => item.stage === stage).length] as const)
    .filter(([, count]) => count > 0)
  return (
    <section className="coach" aria-label="助教">
      {recap && (
        <p>
          <strong>上次练习 · {daysAgoText(recap.daysAgo)}</strong> 弹了 {recap.takes} 遍，最好 {Math.round(recap.best * 100)}%。
          {recap.troubles.length > 0
            ? `问题集中在${recap.troubles
                .map((item) => `第 ${item.measure} 小节（${item.hand ? HAND_ZH[item.hand] : ''}${item.kind ? KIND_ZH[item.kind] : '出错'}）`)
                .join('、')}。`
            : '没有明显的问题。'}
          {recap.fixed.length > 0 && <em className="coach-good"> 今天已经练好：第 {recap.fixed.join('、')} 小节。</em>}
        </p>
      )}
      {plan && (
        <p className="coach-plan">
          <strong>今天先练</strong> {plan.why}
          <span className="coach-setup">
            {barsText(plan.start, plan.end)} · {MODE_ZH[plan.mode]} · {HANDS_ZH[plan.hands]}
            {plan.bpm != null ? ` · ${plan.bpm} BPM` : ''}
          </span>
          <button type="button" className="button ghost" onClick={() => onApply(plan)} title="设好小节范围、模式、手和速度，并打开循环">
            一键设好
          </button>
        </p>
      )}
      <div className="coach-progress" aria-label="每小节进度">
        {progress.map((item) => (
          <button
            key={item.measure}
            type="button"
            className={`stage-cell is-stage-${item.stage}${item.slipped ? ' is-slipped' : ''}${item.due ? ' is-due' : ''}`}
            title={cellTitle(item)}
            aria-label={cellTitle(item)}
            onClick={() => onPracticeAround(item.measure)}
          />
        ))}
      </div>
      <p className="coach-legend">
        {stageCounts.map(([stage, count]) => `${STAGE_ZH[stage]} ${count}`).join(' · ')}
        {' 小节。认熟＝「等我」双手弹对，连贯＝「自由拍」弹对，合拍＝「跟拍」弹对。红框是又出错，虚框是该复习。'}
      </p>
      {trouble.length > 0 && (
        <div className="trouble-bar" aria-label="常错的地方">
          <span>常错的地方</span>
          {trouble.map((spot) => (
            <button
              key={spot.measure}
              type="button"
              className="button ghost"
              title={`近 ${spot.played} 次里有 ${spot.flagged} 次在这里出问题。点一下就循环这一小节和前后各一小节。`}
              onClick={() => onPracticeAround(spot.measure)}
            >
              第 {spot.measure} 小节{spot.flagged > 1 ? ` ×${spot.flagged}` : ''}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
