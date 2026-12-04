import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { CoachRun, Prescription } from '../report/coach'
import { CoachCard } from './CoachCard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('CoachCard', () => {
  it('recaps yesterday, prescribes the left hand alone, and hands the plan over', () => {
    const yesterday = Date.now() - 86_400_000
    const runs: CoachRun[] = [0, 1].map((i) => ({
      createdAt: yesterday - i * 60_000,
      mode: 'wait',
      hitRate: 0.8,
      hands: 'both',
      errorsPerMeasure: [1, 2, 3].map((measure) => ({ measure, errors: measure === 2 ? 2 : 0, played: 4 })),
      spots: [{ measure: 2, kind: 'wrong', hand: 'L' }],
    }))
    const onApply = vi.fn<(plan: Prescription) => void>()
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(<CoachCard runs={runs} measures={[1, 2, 3]} oneHanded={false} onApply={onApply} onPracticeAround={() => {}} />))
    expect(host.textContent).toContain('上次练习 · 昨天')
    expect(host.textContent).toContain('第 2 小节（左手错音）')
    const legend = host.querySelector('details.coach-legend') as HTMLDetailsElement | null
    expect(legend).not.toBeNull()
    expect(legend?.open).toBe(false)
    expect(legend?.querySelector('summary')?.textContent).toContain('认熟 2 · 在练 1 小节')
    const apply = [...host.querySelectorAll('button')].find((button) => button.textContent === '一键设好')!
    act(() => apply.click())
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ start: 1, end: 3, hands: 'L', mode: 'wait' }))
    act(() => root.unmount())
  })
})
