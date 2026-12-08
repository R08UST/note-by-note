import { describe, expect, it } from 'vitest'
import { beatAtReplayMs, compileReplay, pitchesAtReplayMs, sliceReplay } from './replay'

describe('compileReplay', () => {
  it('normalizes events to zero, pairs releases, and preserves pedal and beat anchors', () => {
    const compiled = compileReplay({
      startBeat: 4,
      events: [
        { pitch: 60, velocity: 72, timeMs: 1000, type: 'on' },
        { pitch: 64, velocity: 88, timeMs: 1300, type: 'on' },
        { pitch: 60, velocity: 0, timeMs: 1500, type: 'off' },
        { pitch: 64, velocity: 0, timeMs: 1900, type: 'off' },
      ],
      pedal: [
        { timeMs: 900, down: true },
        { timeMs: 1600, down: false },
      ],
      beats: [
        { timeMs: 1000, beat: 4 },
        { timeMs: 1300, beat: 4.5 },
      ],
    })

    expect(compiled.notes).toEqual([
      { pitch: 60, startMs: 0, endMs: 500, velocity: 72 },
      { pitch: 64, startMs: 300, endMs: 900, velocity: 88 },
    ])
    expect(compiled.pedals).toEqual([
      { timeMs: 0, down: true },
      { timeMs: 600, down: false },
    ])
    expect(beatAtReplayMs(compiled, 100)).toBe(4)
    expect(beatAtReplayMs(compiled, 400)).toBe(4.5)
    expect(pitchesAtReplayMs(compiled, 350)).toEqual([60, 64])
    expect(pitchesAtReplayMs(compiled, 700)).toEqual([64])
  })

  it('closes an unreleased note cleanly and handles an empty take', () => {
    expect(compileReplay({ events: [], pedal: [], beats: [], startBeat: 0 }).durationMs).toBe(0)
    const compiled = compileReplay({
      startBeat: 0,
      events: [
        { pitch: 60, velocity: 70, timeMs: 500, type: 'on' },
        { pitch: 60, velocity: 75, timeMs: 700, type: 'on' },
      ],
      pedal: [{ timeMs: 550, down: true }],
      beats: [],
    })
    expect(compiled.notes[0]?.endMs).toBe(200)
    expect(compiled.notes[1]?.endMs).toBe(550)
    expect(compiled.pedals.at(-1)?.down).toBe(false)
  })
})

describe('sliceReplay', () => {
  it('extracts one measure of notes, carries pedal state, and rebases timestamps to zero', () => {
    const compiled = compileReplay({
      startBeat: 0,
      events: [
        { pitch: 60, velocity: 80, timeMs: 0, type: 'on' },
        { pitch: 60, velocity: 0, timeMs: 400, type: 'off' },
        { pitch: 64, velocity: 82, timeMs: 1000, type: 'on' },
        { pitch: 67, velocity: 85, timeMs: 1500, type: 'on' },
        { pitch: 64, velocity: 0, timeMs: 1600, type: 'off' },
        { pitch: 67, velocity: 0, timeMs: 1900, type: 'off' },
        { pitch: 72, velocity: 80, timeMs: 2500, type: 'on' },
      ],
      pedal: [
        { timeMs: 800, down: true },
        { timeMs: 1800, down: false },
      ],
      beats: [
        { timeMs: 0, beat: 0 },
        { timeMs: 1000, beat: 4 },
        { timeMs: 1500, beat: 5 },
        { timeMs: 2500, beat: 8 },
      ],
    })

    const bar2 = sliceReplay(compiled, 4, 7)
    expect(bar2.notes.map((n) => [n.pitch, n.startMs])).toEqual([
      [64, 0],
      [67, 500],
    ])
    expect(bar2.startBeat).toBe(4)
    expect(bar2.pedals[0]).toEqual({ timeMs: 0, down: true })
    expect(bar2.pedals.at(-1)?.down).toBe(false)
    expect(sliceReplay(compiled, 12, 15).notes).toEqual([])
  })
})
