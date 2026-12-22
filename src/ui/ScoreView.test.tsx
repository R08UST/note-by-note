import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const tracker = vi.hoisted(() => ({ loads: 0, renders: 0 }))

vi.mock('opensheetmusicdisplay', () => {
  class OpenSheetMusicDisplay {
    FollowCursor = false
    Zoom = 1
    cursor = {
      CursorOptions: {} as { follow?: boolean },
      cursorElement: null,
      Iterator: { EndReached: true, currentTimeStamp: { RealValue: 0 } },
      reset() {},
      show() {},
      hide() {},
      next() {},
      GNotesUnderCursor() {
        return []
      },
    }
    GraphicSheet = { MeasureList: [] }
    load = vi.fn(async () => {
      tracker.loads += 1
    })
    render = vi.fn(() => {
      tracker.renders += 1
    })
    dispose = vi.fn()
  }
  return { OpenSheetMusicDisplay, CursorType: { ThinLeft: 'thin' } }
})

import { ScoreView } from './ScoreView'

describe('score view', () => {
  let root: Root
  let host: HTMLDivElement

  beforeEach(() => {
    tracker.loads = 0
    tracker.renders = 0
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 800 })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('does not rebuild the sheet when the cursor span or the click handler changes', async () => {
    const notes = [{ id: 'a', pitch: 60, beat: 0, duration: 1, hand: 'R' as const, measure: 1 }]
    const draw = (startBeat: number) => {
      act(() => {
        root.render(
          <ScoreView
            xml="<score/>"
            notes={notes}
            span={{ startBeat, endBeat: 4 }}
            onReady={() => {}}
            onError={() => {}}
            onNote={() => {}}
          />,
        )
      })
    }
    draw(0)
    await act(async () => {
      await Promise.resolve()
    })
    expect(tracker.loads).toBe(1)
    expect(tracker.renders).toBe(1)
    draw(2)
    await act(async () => {
      await Promise.resolve()
    })
    expect(tracker.loads).toBe(1)
    expect(tracker.renders).toBe(1)
    expect(host.querySelector('[data-osmd-loads]')?.getAttribute('data-osmd-loads')).toBe('1')
  })

  it('scrolls the sheet while a drag rests at the bottom edge, and selects the bars it reaches', async () => {
    // Twenty lines of one bar, 100 px each, in a frame 300 px high.
    host.style.overflowY = 'auto'
    let top = 0
    Object.defineProperty(host, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => (top = Math.max(0, Math.min(1700, value))) })
    Object.defineProperty(host, 'scrollHeight', { configurable: true, get: () => 2000 })
    Object.defineProperty(host, 'clientHeight', { configurable: true, get: () => 300 })
    host.getBoundingClientRect = () => new DOMRect(0, 0, 800, 300)
    const ranges: [number, number, boolean][] = []
    act(() => {
      root.render(<ScoreView xml="<score/>" notes={[]} onReady={() => {}} onError={() => {}} onMeasureRange={(start, end, done) => ranges.push([start, end, done])} />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    const sheet = host.querySelector('.score-host')!
    for (let bar = 1; bar <= 20; bar += 1) {
      const group = document.createElement('div')
      group.dataset.measure = String(bar)
      group.getBoundingClientRect = () => new DOMRect(0, (bar - 1) * 100 - top, 800, 60)
      sheet.appendChild(group)
    }
    const fire = (type: string, y: number) => sheet.dispatchEvent(new PointerEvent(type, { clientX: 100, clientY: y, pointerType: 'mouse', pointerId: 1, bubbles: true }))
    fire('pointerdown', 120)
    fire('pointermove', 295)
    expect(ranges.at(-1)).toEqual([2, 4, false])
    await vi.waitFor(() => expect(ranges.at(-1)![1]).toBeGreaterThanOrEqual(7), { timeout: 3000 })
    fire('pointerup', 295)
    const [start, end, done] = ranges.at(-1)!
    expect([start, done]).toEqual([2, true])
    expect(end).toBeGreaterThanOrEqual(7)
    // Letting go stops the scrolling.
    const rested = top
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(top).toBe(rested)
  })
})
