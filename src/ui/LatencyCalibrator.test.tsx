import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { audioPrefs } from '../audio/prefs'
import type { PlayedEvent } from '../judge/types'

const clock = vi.hoisted(() => ({ ms: 0, starts: 0, stops: 0 }))

vi.mock('../transport/metronome', () => ({
  startMetronome: vi.fn(async () => {
    clock.starts += 1
  }),
  stopMetronome: vi.fn(() => {
    clock.stops += 1
  }),
  transportSeconds: () => clock.ms / 1000,
}))

import { LatencyCalibrator } from './LatencyCalibrator'

// React only batches test updates through act when the environment says so.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The calibrator clicks at 75 BPM. */
const BEAT_MS = 800

describe('LatencyCalibrator', () => {
  let root: Root
  let host: HTMLDivElement
  let push: ((event: PlayedEvent) => void) | null
  let value: number
  let beat: number
  let active: boolean

  const render = () => {
    root.render(
      <LatencyCalibrator
        active={active}
        value={value}
        onChange={(next) => {
          value = next
          render()
        }}
        bind={(next) => {
          push = next
        }}
      />,
    )
  }
  const button = (text: string) => [...host.querySelectorAll('button')].find((item) => item.textContent?.includes(text))
  const click = async (text: string) => {
    await act(async () => {
      button(text)?.click()
    })
  }
  /** Tap one beat after the last one, this many ms off the click. */
  const tap = (offsetMs: number, onPiano = true) => {
    beat += 1
    clock.ms = beat * BEAT_MS + offsetMs
    act(() => {
      if (onPiano) push?.({ pitch: 60, velocity: 80, timeMs: performance.now(), type: 'on', source: 'midi' })
      else window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    })
  }

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    push = null
    value = 142
    active = true
    beat = 0
    Object.assign(clock, { ms: 0, starts: 0, stops: 0 })
    audioPrefs.muted = false
    act(render)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    audioPrefs.muted = false
  })

  it('applies a steady result, compares it with the old one, and can go back', async () => {
    await click('开始校准')
    for (const offset of [-200, 10, 70, 72, 68, 71, 69, 70, 73]) tap(offset)
    expect(value).toBe(142)
    tap(70)
    expect(Math.abs(value - 70)).toBeLessThanOrEqual(3)
    expect(host.textContent).toContain('+142 →')
    await click('换回 +142')
    expect(value).toBe(142)
  })

  it('leaves the offset alone when the taps never settle, and says so', async () => {
    await click('开始校准')
    for (let i = 0; i < 18; i += 1) tap(i % 2 ? 90 : -60)
    expect(value).toBe(142)
    expect(host.textContent).toContain('没有改动')
    expect(button('仍然用')).toBeDefined()
  })

  it('drops space bar taps once the piano is played', async () => {
    await click('开始校准')
    for (let i = 0; i < 6; i += 1) tap(-100, false)
    for (const offset of [150, 150, 150, 151, 149, 150, 152, 148, 150, 150]) tap(offset)
    expect(Math.abs(value - 150)).toBeLessThanOrEqual(3)
    expect(host.textContent).toContain('几乎一样')
    expect(host.textContent).not.toContain('不是琴键')
  })

  it('stops and hands the keys back when the player leaves the page', async () => {
    await click('开始校准')
    expect(push).not.toBeNull()
    active = false
    act(render)
    expect(push).toBeNull()
    expect(button('开始校准')).toBeDefined()
  })

  it('does not start while the click cannot be heard', async () => {
    audioPrefs.muted = true
    await click('开始校准')
    expect(clock.starts).toBe(0)
    expect(host.textContent).toContain('静音')
  })
})
