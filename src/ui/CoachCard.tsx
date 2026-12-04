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
  /** First full bar, where phrases are counted from. */
  origin?: number
  /** The report of the run just played is open and already lists its weak bars, so show only the plan. */
  brief?: boolean
  onApply: (plan: Prescription) => void
  onPracticeAround: (measure: number) => void
}

/** The coach above the score: what happened last time and what to practise today. Each bar's stage is on the bar strip. */
export function CoachCard({ runs, measures, oneHanded, origin, brief = false, onApply, onPracticeAround }: CoachCardProps) {
  // ponytail: read once per mount; a page left open past 4 am keeps yesterday's view until reopened.
  const [now] = useState(Date.now)
  if (runs.length === 0) return null
  const recap = brief ? null : lastSession(runs, now)
  const plan = planToday(runs, measures, now, oneHanded, origin)
  const trouble = brief ? [] : troubleSpots(runs).filter((spot) => measures.includes(spot.measure))
  const progress = measureProgress(runs, measures, now, oneHanded)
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
      {!brief && (
        <details className="coach-legend">
          <summary title="点击查看进度和颜色说明">
            <span>{stageCounts.map(([stage, count]) => `${STAGE_ZH[stage]} ${count}`).join(' · ')} 小节</span>
            <span className="coach-legend-help" aria-hidden="true">?</span>
          </summary>
          <p className="coach-legend-body">
            认熟＝「等我」双手弹对，连贯＝「自由拍」弹对，合拍＝「跟拍」弹对。弹完一遍，成绩里的小节条按这个上色，红框是又出错，虚框是该复习。在谱上按住一个小节再拖，就循环拖过的小节。
          </p>
        </details>
      )}
      {trouble.length > 0 && (
        <div className="trouble-bar" aria-label="常错的地方">
          <span>常错的地方</span>
          {trouble.map((spot) => (
            <button
              key={spot.measure}
              type="button"
              className="button ghost"
              title={`近 ${spot.played} 次里有 ${spot.flagged} 次在这里出问题。点一下就循环这一句。`}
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
