import { useState } from 'react'
import { barsText, STAGE_ZH, type MeasureProgress } from '../report/coach'
import type { MeasureTone } from '../report/summary'
import { phraseStart } from '../modes/span'

const TONE_ZH: Record<MeasureTone, string> = { clean: '这一遍干净', some: '这一遍有少量错', many: '这一遍错得多', unplayed: '这一遍没弹到' }

interface BarStripProps {
  /** Every measure number of the piece, in order. */
  measures: readonly number[]
  /** How far each bar has come across sessions. Missing before the first saved run. */
  progress?: ReadonlyMap<number, MeasureProgress>
  /** How each bar went in the run just played. */
  tones?: ReadonlyMap<number, MeasureTone>
  /** First full bar, where phrases are counted from. */
  origin: number
  /** The bars the loop covers now. */
  range: { start: number; end: number }
  /** A tap gives one bar (start === end); a swipe gives the bars it crossed. */
  onPick: (start: number, end: number) => void
}

function barAt(x: number, y: number): number | null {
  const cell = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-bar]')
  return cell ? Number(cell.dataset.bar) : null
}

function cellTitle(measure: number, item: MeasureProgress | undefined, tone: MeasureTone | undefined): string {
  const parts = [`第 ${measure} 小节`]
  if (item) parts.push(STAGE_ZH[item.stage])
  if (item?.slipped) parts.push('最近又出错')
  if (item?.due) parts.push(`${item.idleDays} 天没弹，该复习了`)
  if (tone) parts.push(TONE_ZH[tone])
  return parts.join('，')
}

/**
 * One cell per bar, pinned above the score. Fill is how far the bar has come, the bottom
 * edge is how it went this time, the top edge marks the loop. Tap a bar to loop its phrase;
 * swipe across bars to loop exactly those.
 */
export function BarStrip({ measures, progress, tones, origin, range, onPick }: BarStripProps) {
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null)
  const low = drag ? Math.min(drag.from, drag.to) : range.start
  const high = drag ? Math.max(drag.from, drag.to) : range.end
  return (
    <div
      className="bar-strip"
      role="group"
      aria-label="小节条：点一下循环这一句，划过几个小节就循环那几小节"
      onPointerDown={(event) => {
        const bar = barAt(event.clientX, event.clientY)
        if (bar == null || event.button > 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        setDrag({ from: bar, to: bar })
      }}
      onPointerMove={(event) => {
        if (!drag) return
        const bar = barAt(event.clientX, event.clientY)
        if (bar != null && bar !== drag.to) setDrag({ ...drag, to: bar })
      }}
      onPointerUp={() => {
        if (!drag) return
        setDrag(null)
        onPick(Math.min(drag.from, drag.to), Math.max(drag.from, drag.to))
      }}
      onPointerCancel={() => setDrag(null)}
    >
      {measures.map((measure) => {
        const item = progress?.get(measure)
        const tone = tones?.get(measure)
        const classes = [
          'bar-cell',
          item ? `is-stage-${item.stage}` : '',
          item?.slipped ? 'is-slipped' : '',
          item?.due ? 'is-due' : '',
          tone ? `is-${tone}` : '',
          measure >= low && measure <= high ? 'in-range' : '',
          phraseStart(measure, origin) === measure ? 'is-phrase' : '',
        ]
        return (
          <button
            key={measure}
            type="button"
            data-bar={measure}
            className={classes.filter(Boolean).join(' ')}
            title={cellTitle(measure, item, tone)}
            aria-label={cellTitle(measure, item, tone)}
            // Pointer taps are handled by the strip; this is for the keyboard.
            onClick={(event) => {
              if (event.detail === 0) onPick(measure, measure)
            }}
          >
            {phraseStart(measure, origin) === measure ? measure : ''}
          </button>
        )
      })}
      {drag && <span className="bar-strip-label">{barsText(low, high)}</span>}
    </div>
  )
}
