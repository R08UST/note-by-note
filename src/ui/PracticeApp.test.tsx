import { act, useEffect, useImperativeHandle } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScoreNote } from '../judge/types'
import type { ScoreHandle } from './ScoreView'

interface SheetProps {
  notes: ScoreNote[]
  span?: { startBeat: number; endBeat: number } | null
  onNote?: (id: string, shift: boolean) => void
  onMeasureRange?: (start: number, end: number, done: boolean) => void
  onReady?: (info: { matched: number; total: number; undrawnIds: string[] }) => void
  ref?: React.Ref<ScoreHandle>
}

/** What the sheet was last given, and where its line stands. The sheet itself is drawn by OSMD, which needs a real browser. */
const sheet = vi.hoisted(() => ({ props: null as unknown, beat: -1 }))
const demo = vi.hoisted(() => ({ options: null as null | { startBeat: number; endBeat: number; onBeat: (beat: number) => void; onEnded?: () => void } }))

vi.mock('./ScoreView', () => ({
  ScoreView: (props: SheetProps) => {
    sheet.props = props
    useImperativeHandle(props.ref, () => ({ prepare: () => {}, colorNote: () => {}, setBeat: (beat: number) => (sheet.beat = beat) }) as unknown as ScoreHandle)
    useEffect(() => {
      // The real sheet also reports only after it has been drawn.
      setTimeout(() => props.onReady?.({ matched: props.notes.length, total: props.notes.length, undrawnIds: [] }), 0)
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return null
  },
}))
vi.mock('../audio/engine', () => ({
  startDemo: vi.fn(async (options: typeof demo.options) => {
    demo.options = options
  }),
  stopDemo: vi.fn(),
  stopReplay: vi.fn(),
  monitorNote: vi.fn(),
  monitorPedal: vi.fn(),
}))

import { PracticeApp } from './PracticeApp'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const BARS = 12
/** Twelve bars of C D E F for the right hand, on the keys Q W E R. */
const KEYS = ['KeyQ', 'KeyW', 'KeyE', 'KeyR']
const note = (step: string) => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>`
const xml = `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">${Array.from(
  { length: BARS },
  (_, i) =>
    `<measure number="${i + 1}">${i === 0 ? '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>' : ''}${['C', 'D', 'E', 'F'].map(note).join('')}</measure>`,
).join('')}</part></score-partwise>`

describe('practice tab', () => {
  let root: Root
  let host: HTMLDivElement

  const settle = (ms = 20) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)))
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 100 && !ready(); i += 1) await settle()
    expect(ready(), host.textContent?.slice(0, 200)).toBe(true)
  }
  const button = (text: string) => [...host.querySelectorAll('button')].find((item) => item.textContent?.trim() === text)
  const click = async (target: HTMLElement | null | undefined) => {
    expect(target).toBeTruthy()
    act(() => target!.click())
    await settle()
  }
  const press = async (code: string) => {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code, key: code }))
      await Promise.resolve()
      window.dispatchEvent(new KeyboardEvent('keyup', { code, key: code }))
    })
  }
  /** Play whole bars. In `wrongIn` one wrong key comes first, which sends 等我 back to the start of that bar. */
  const playBars = async (from: number, to: number, wrongIn?: number) => {
    for (let bar = from; bar <= to; bar += 1) {
      if (bar === wrongIn) await press('KeyY')
      for (const key of KEYS) await press(key)
    }
  }
  const chip = () => host.querySelector('.toolbar .passage-chip')?.textContent
  const report = () => {
    const panel = host.querySelector('.summary')
    return panel ? (panel.classList.contains('is-collapsed') ? 'folded' : 'open') : 'none'
  }
  const props = () => sheet.props as SheetProps
  const noteAt = (beat: number) => props().notes.find((item) => item.beat === beat)!.id

  beforeEach(async () => {
    sheet.beat = -1
    demo.options = null
    window.location.hash = '#practice'
    const piece = { id: 'line', title: 'Line', title_zh: null, composer: 'Test', level: 'L1', hands: 'one', file: 'pieces/line.musicxml', license: '', attribution: '', source_url: '', measures: BARS, key: 'C', time: '4/4' }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => new Response(String(url).endsWith('manifest.json') ? JSON.stringify({ pieces: [piece] }) : xml)),
    )
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => root.render(<PracticeApp />))
    const pick = () => host.querySelector<HTMLElement>('.quick-picks button')
    await until(() => pick() != null)
    await click(pick())
    await until(() => sheet.beat === 0)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('opens on the whole piece, and folds the report when the next take starts', async () => {
    expect(chip()).toBe('练 整首')
    expect(props().span).toBeNull()
    await playBars(1, BARS, 6)
    await settle()
    expect(report()).toBe('open')
    await press('KeyQ')
    await settle()
    expect(report()).toBe('folded')
    expect(host.querySelector('.summary')?.textContent).toContain('上一遍')
  })

  it('goes to a weak bar with a bar on each side, says so, and goes back to the whole piece', async () => {
    await playBars(1, BARS, 6)
    await settle()
    await click(button('跳过去'))
    expect(chip()).toBe('练 第 5–7 小节 ✕')
    expect(report()).toBe('folded')
    expect(props().span).toMatchObject({ startBeat: 16, endBeat: 27 })
    expect(sheet.beat).toBe(16)
    await playBars(5, 7)
    await settle()
    expect(report()).toBe('open')
    await click(host.querySelector<HTMLElement>('.toolbar .passage-chip'))
    expect(chip()).toBe('练 整首')
    expect(sheet.beat).toBe(0)
  })

  it('keeps the report folded through loop passes and shows the last full pass when stopped', async () => {
    act(() => props().onMeasureRange?.(5, 6, true))
    await settle()
    expect(chip()).toBe('循环 第 5–6 小节 ✕')
    await playBars(5, 6, 5)
    await settle()
    expect(report()).toBe('folded')
    expect(button('停止')).toBeTruthy()
    const percent = host.querySelector('.summary-percent')?.textContent
    await press('KeyQ')
    await click(button('停止'))
    expect(report()).toBe('open')
    expect(host.querySelector('.summary-percent')?.textContent).toBe(percent)
  })

  it('stops after the chosen number of loop passes', async () => {
    const limit = [...host.querySelectorAll('.more-panel label')].find((item) => item.textContent?.includes('循环遍数'))!.querySelector('input')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(limit, '2')
      limit.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => props().onMeasureRange?.(11, 12, true))
    await settle()
    await playBars(11, 12)
    await settle()
    expect(button('停止')).toBeTruthy()
    await playBars(11, 12)
    await settle(500)
    expect(button('停止')).toBeFalsy()
  })

  it('starts from a clicked note without narrowing the passage, and a loop comes back to its beginning', async () => {
    act(() => props().onMeasureRange?.(9, 12, true))
    await settle()
    act(() => props().onNote?.(noteAt(44), false))
    await settle()
    expect(chip()).toBe('循环 第 9–12 小节，从第 12 小节起 ✕')
    await playBars(12, 12)
    await settle()
    expect(chip()).toBe('循环 第 9–12 小节 ✕')
    expect(host.querySelector('.feedback-headline')?.textContent).toContain('C4')
    // A click outside the loop leaves it.
    act(() => props().onNote?.(noteAt(4), false))
    await settle()
    expect(chip()).toBe('练 整首，从第 2 小节起 ✕')
  })

  it('does not move the practice start when the demo plays', async () => {
    await click(button('播放'))
    act(() => demo.options!.onBeat(20))
    expect(sheet.beat).toBe(20)
    await act(async () => demo.options!.onEnded?.())
    expect(chip()).toBe('练 整首')
    expect(sheet.beat).toBe(0)
  })

  it('shows no report for a take stopped before a note was played', async () => {
    await click(button('开始'))
    await click(button('停止'))
    expect(report()).toBe('none')
    expect(host.querySelector('.feedback-headline')?.textContent).toContain('开头')
  })
})
