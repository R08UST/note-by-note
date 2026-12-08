import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { Judgement, ScoreNote } from '../judge/types'
import { diagnoseRun, type DrillAction } from '../report/diagnose'
import { summarize, type RunSummary } from '../report/summary'
import { SummaryPanel } from './SummaryPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function note(partial: Partial<ScoreNote> & Pick<ScoreNote, 'id' | 'pitch' | 'beat'>): ScoreNote {
  return {
    duration: 1,
    hand: 'R',
    measure: Math.floor(partial.beat / 4) + 1,
    localBeat: partial.beat % 4,
    ...partial,
  }
}

describe('SummaryPanel', () => {
  it('renders root-cause examples, bar-level audio controls, tailored drills, and pass delta', () => {
    const notes = [
      note({ id: 'n1', pitch: 60, beat: 0, measure: 1 }),
      note({ id: 'n2', pitch: 66, beat: 4, measure: 2 }), // F#4
      note({ id: 'n3', pitch: 67, beat: 5, measure: 2 }),
    ]
    const prev = summarize(notes, [
      { noteId: 'n1', pitch: 61, result: 'wrong' },
      { noteId: 'n2', pitch: 65, result: 'wrong' },
      { noteId: 'n3', pitch: 67, result: 'hit' },
    ])
    const judgements: Judgement[] = [
      { noteId: 'n1', pitch: 60, result: 'hit' },
      { noteId: 'n2', pitch: 65, result: 'wrong' },
      { noteId: 'n3', pitch: 67, result: 'hit' },
    ]
    const base = summarize(notes, judgements)
    const summary: RunSummary = {
      ...base,
      diagnosis: diagnoseRun({ notes, judgements, summary: base, mode: 'wait', bpm: 72 }),
    }

    const onApplyDrill = vi.fn<(drill: DrillAction) => void>()
    const onReplayMeasure = vi.fn()
    const onDemoMeasure = vi.fn()
    const host = document.createElement('div')
    const root = createRoot(host)

    act(() =>
      root.render(
        <SummaryPanel
          summary={summary}
          saved={true}
          passes={[prev, summary]}
          canReplay={true}
          onApplyDrill={onApplyDrill}
          onReplayMeasure={onReplayMeasure}
          onDemoMeasure={onDemoMeasure}
        />,
      ),
    )

    expect(host.textContent).toContain('比上一遍')
    expect(host.textContent).toContain('刚修好：第 1 小节')
    expect(host.textContent).toContain('漏了升降号/黑键')
    expect(host.textContent).toContain('F#4→F4')

    const buttons = [...host.querySelectorAll('button')]
    const replayBtn = buttons.find((b) => b.textContent === '听刚才')!
    const demoBtn = buttons.find((b) => b.textContent === '听示范')!
    const drillBtn = buttons.find((b) => b.textContent === '单练右手黑键')!

    act(() => {
      replayBtn.click()
      demoBtn.click()
      drillBtn.click()
    })

    expect(onReplayMeasure).toHaveBeenCalledWith(2, undefined)
    expect(onDemoMeasure).toHaveBeenCalledWith(2, undefined)
    expect(onApplyDrill).toHaveBeenCalledWith(expect.objectContaining({ hands: 'R', mode: 'wait' }))

    act(() => root.unmount())
  })
})
