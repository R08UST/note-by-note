import type { ReactNode } from 'react'
import { measureReach, type BeatBucketSummary, type RunSummary } from '../report/summary'
import {
  findWeakSpots,
  improvedMeasures,
  weakHistory,
  weakSpotAdvice,
  type WeakHistoryRun,
} from '../report/weakSpots'

interface SummaryPanelProps {
  summary: RunSummary
  saved: boolean
  passes?: RunSummary[]
  collapsed?: boolean
  onToggleCollapsed?: () => void
  onClose?: () => void
  onJump?: (measure: number) => void
  onPracticeAround?: (measure: number) => void
  onUseTempo?: (bpm: number) => void
  canReplay?: boolean
  replaying?: boolean
  onReplay?: () => void
  /** Wait mode sends a wrong key back to the start of its bar, which drops that bar's hits. */
  rewindsOnError?: boolean
  /** Recent saved runs of this piece, newest first, starting with this one once it is saved. */
  history?: readonly WeakHistoryRun[]
  /** The bar strip, shown under the weak bars. */
  children?: ReactNode
}

function formatDrift(driftBpm: number | null): string | null {
  if (driftBpm == null || Math.abs(driftBpm) < 5) return null
  return driftBpm > 0 ? `后半段偏快 +${driftBpm}` : `后半段偏慢 ${driftBpm}`
}

function formatBucketBias(bucket: BeatBucketSummary): string {
  const parts = [`命中 ${bucket.hits}/${bucket.judged}`]
  if (bucket.meanOffsetMs != null) {
    const ms = Math.round(bucket.meanOffsetMs)
    if (Math.abs(ms) < 5) parts.push('几乎不偏')
    else parts.push(ms > 0 ? `平均偏晚 +${ms} ms` : `平均偏早 ${ms} ms`)
  }
  if (bucket.misses > 0) parts.push(`漏 ${bucket.misses}`)
  return parts.join(' · ')
}

export function SummaryPanel({
  summary,
  saved,
  passes = [],
  collapsed = false,
  onToggleCollapsed,
  onClose,
  onJump,
  onPracticeAround,
  onUseTempo,
  canReplay = false,
  replaying = false,
  onReplay,
  rewindsOnError = false,
  history = [],
  children,
}: SummaryPanelProps) {
  const percent = Math.round(summary.hitRate * 100)
  const mean =
    summary.meanOffsetMs == null
      ? '—'
      : `${summary.meanOffsetMs > 0 ? '+' : ''}${Math.round(summary.meanOffsetMs)} ms`
  const free = summary.freeTempo
  const weakSpots = findWeakSpots(summary)
  const advice = weakSpotAdvice(summary, weakSpots)
  // Until this run is saved, the history does not include it yet.
  const runs = saved ? history : []
  const recurring = weakHistory(runs)
  const improved = improvedMeasures(runs)
  const played = summary.hits + summary.wrongs + summary.misses > 0
  const driftText = formatDrift(free?.driftBpm ?? null)
  const clampedBpm = free?.bpm != null ? Math.min(160, Math.max(40, free.bpm)) : null
  const reach = measureReach(summary.errorsPerMeasure)
  const stoppedEarly = reach.total > 0 && reach.reached < reach.total
  return (
    <section className={collapsed ? 'summary is-collapsed' : 'summary'} aria-label="这次成绩">
      <div className="summary-head">
        <p className="summary-kicker">{stoppedEarly && reach.last != null ? `停在第 ${reach.last} 小节 · 命中率` : '命中率'}</p>
        <p className="summary-percent">{percent}%</p>
        {!collapsed && (
          <p className="summary-sub">
            {stoppedEarly ? `弹了 ${reach.reached}/${reach.total} 小节 · ` : ''}
            {summary.hits}/{summary.hits + summary.wrongs + summary.misses} 命中
            {summary.timedHits > 0 ? ` · 平均 ${mean}` : ''}
            {free?.bpm != null ? ` · 约 ${free.bpm} BPM` : ''}
            {` · 错 ${summary.wrongs} · 错过 ${summary.misses}`}
            {saved ? ' · 已保存' : ''}
          </p>
        )}
        <div className="summary-actions">
          {!collapsed && canReplay && onReplay && (
            <button type="button" className={replaying ? 'button stop' : 'button ghost'} onClick={onReplay}>
              {replaying ? '停止回放' : '听刚才'}
            </button>
          )}
          {!collapsed && clampedBpm != null && onUseTempo && (
            <button type="button" className="button ghost summary-tempo-btn" onClick={() => onUseTempo(clampedBpm)}>
              按 {clampedBpm} BPM 跟拍
            </button>
          )}
          <button type="button" className="button ghost" onClick={onToggleCollapsed}>
            {collapsed ? '展开' : '收起'}
          </button>
          <button type="button" className="button ghost" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
      {!collapsed && free && (
        <div className="free-summary" aria-label="自由拍评估">
          {free.bpm == null ? (
            <p className="free-empty">再多弹几个音（至少 4 个起音点），就会自动算出自发拍速、连贯度与节奏稳定性。</p>
          ) : (
            <div className="free-metrics">
              <p>
                <span>自发拍速</span>
                <strong>约 {free.bpm} BPM</strong>
                <small>
                  {free.bpmRange && free.bpmRange.high - free.bpmRange.low >= 4
                    ? `常用区间 ${free.bpmRange.low}–${free.bpmRange.high}`
                    : '整体速度一致'}
                  {driftText ? ` · ${driftText}` : ''}
                </small>
              </p>
              <p>
                <span>连贯度</span>
                <strong>{free.fluency == null ? '—' : `${Math.round(free.fluency * 100)}%`}</strong>
                <small>
                  {free.stalls === 0
                    ? `全程流畅 · 最长 ${free.longestFlowBeats} 拍`
                    : `卡顿 ${free.stalls} 处 · 最长流畅 ${free.longestFlowBeats} 拍`}
                </small>
              </p>
              <p>
                <span>节奏稳定</span>
                <strong>{free.stability == null ? '—' : `${Math.round(free.stability * 100)}%`}</strong>
                <small>
                  {free.unevenPct == null ? '流畅段落不足' : `时值波动 ${Math.round(free.unevenPct)}%`}
                </small>
              </p>
            </div>
          )}
        </div>
      )}
      {!collapsed && !free && summary.beatBreakdown && (
        <div className="free-summary" aria-label="正拍与反拍">
          <div className="free-metrics beat-split">
            <p>
              <span>正拍</span>
              <strong>
                {summary.beatBreakdown.onBeat.judged === 0
                  ? '—'
                  : `准时 ${Math.round((summary.beatBreakdown.onBeat.perfects / summary.beatBreakdown.onBeat.judged) * 100)}%`}
              </strong>
              <small>{formatBucketBias(summary.beatBreakdown.onBeat)}</small>
            </p>
            <p>
              <span>反拍 / 子拍</span>
              <strong>
                {summary.beatBreakdown.offBeat.judged === 0
                  ? '—'
                  : `准时 ${Math.round((summary.beatBreakdown.offBeat.perfects / summary.beatBreakdown.offBeat.judged) * 100)}%`}
              </strong>
              <small>{formatBucketBias(summary.beatBreakdown.offBeat)}</small>
            </p>
          </div>
        </div>
      )}
      {!collapsed && summary.expression && (
        <div className="free-summary" aria-label="演奏表达">
          <div className="free-metrics beat-split">
            {(summary.expression.rightVelocity != null || summary.expression.leftVelocity != null) && (
              <p>
                <span>触键力度</span>
                <strong>
                  {summary.expression.rightVelocity != null && summary.expression.leftVelocity != null
                    ? `右 ${summary.expression.rightVelocity} · 左 ${summary.expression.leftVelocity}`
                    : summary.expression.rightVelocity != null
                      ? `右手 ${summary.expression.rightVelocity}`
                      : `左手 ${summary.expression.leftVelocity}`}
                </strong>
                <small>
                  {summary.expression.balanceTip ??
                    (summary.expression.dynamicRange != null ? `强弱跨度 ${summary.expression.dynamicRange}` : 'MIDI 均力度')}
                  {summary.expression.balanceTip && summary.expression.dynamicRange != null
                    ? ` · 跨度 ${summary.expression.dynamicRange}`
                    : ''}
                </small>
              </p>
            )}
            {summary.expression.pedal && (
              <p>
                <span>延音踏板</span>
                <strong>
                  {summary.expression.pedal.blurryMeasures.length === 0
                    ? `干净 · 换 ${summary.expression.pedal.changes} 次`
                    : `${summary.expression.pedal.blurryMeasures.length} 处易糊`}
                </strong>
                <small>{summary.expression.pedal.tip}</small>
              </p>
            )}
          </div>
        </div>
      )}
      {!collapsed && played && (
        <div className="weak-spots" aria-label="最该练的小节">
          {weakSpots.length === 0 ? (
            <p className="free-empty">没发现明显的薄弱小节，可以试着加快一点速度。</p>
          ) : (
            <>
              <p className="weak-title">最该练的小节</p>
              <ol>
                {weakSpots.map((spot) => {
                  const past = recurring.get(spot.measure)
                  return (
                    <li key={spot.measure}>
                      <strong>第 {spot.measure} 小节</strong>
                      <span>
                        {spot.reasons.join(' · ')}
                        {past && past.flagged >= 2 && (
                          <em className="weak-repeat">
                            {' '}近 {past.played} 次有 {past.flagged} 次
                          </em>
                        )}
                      </span>
                      <button type="button" className="button ghost" onClick={() => onJump?.(spot.measure)}>
                        跳过去
                      </button>
                      <button type="button" className="button ghost" onClick={() => onPracticeAround?.(spot.measure)}>
                        循环练
                      </button>
                    </li>
                  )
                })}
              </ol>
              {advice.map((tip) => (
                <p key={tip} className="weak-advice">
                  {tip}
                </p>
              ))}
            </>
          )}
          {improved.length > 0 && (
            <p className="weak-advice">练好了：第 {improved.join('、')} 小节之前常出问题，这次弹顺了。</p>
          )}
        </div>
      )}
      {!collapsed && children}
      {!collapsed && (
        <p className="summary-note">
          {free
            ? '小节条的下沿是这一遍：绿是干净流畅，黄是有少量错音、卡顿、放慢或节奏不均，红是错得多。点一下循环那一句，划过几个小节就循环那几小节。'
            : '小节条的下沿是这一遍：绿是干净，黄是有少量错或停顿、没踩准拍，红是错得多。点一下循环那一句，划过几个小节就循环那几小节。'}
          {rewindsOnError && summary.wrongs > 0 ? '弹错会回到这一小节开头，那一小节已弹对的音重新计。' : ''}
          {free && free.stallMeasures.length > 0 ? ` 卡顿小节：第 ${free.stallMeasures.join('、')} 小节。` : ''}
          {passes.length > 1 ? ` 共 ${passes.length} 遍：${passes.map((pass) => `${Math.round(pass.hitRate * 100)}%`).join('、')}。` : ''}
        </p>
      )}
    </section>
  )
}
