import { describe, expect, it } from 'vitest'
import type { PlayedEvent, ScoreNote } from '../judge/types'
import { analyzeExpression } from './expression'

const notes: ScoreNote[] = [
  { id: 'r1', pitch: 72, beat: 0, duration: 1, hand: 'R', measure: 1 },
  { id: 'l1', pitch: 48, beat: 0, duration: 1, hand: 'L', measure: 1 },
  { id: 'r2', pitch: 74, beat: 3, duration: 1, hand: 'R', measure: 2 },
  { id: 'l2', pitch: 50, beat: 3, duration: 1, hand: 'L', measure: 2 },
]

describe('analyzeExpression', () => {
  it('flags when the left hand is nearly as loud as the right hand melody', () => {
    const events: PlayedEvent[] = [
      { pitch: 72, velocity: 76, timeMs: 0, type: 'on', source: 'midi' },
      { pitch: 74, velocity: 74, timeMs: 500, type: 'on', source: 'midi' },
      { pitch: 72, velocity: 78, timeMs: 1000, type: 'on', source: 'midi' },
      { pitch: 48, velocity: 73, timeMs: 0, type: 'on', source: 'midi' },
      { pitch: 50, velocity: 72, timeMs: 500, type: 'on', source: 'midi' },
      { pitch: 48, velocity: 75, timeMs: 1000, type: 'on', source: 'midi' },
    ]
    const report = analyzeExpression({ notes, events })
    expect(report?.rightVelocity).toBe(76)
    expect(report?.leftVelocity).toBe(73)
    expect(report?.balanceTip).toContain('左右手几乎一样响')
  })

  it('ignores constant computer-keyboard velocity when there is no MIDI source', () => {
    const events: PlayedEvent[] = [60, 62, 64, 48, 50, 52].map((pitch, i) => ({
      pitch,
      velocity: 96,
      timeMs: i * 300,
      type: 'on',
    }))
    expect(analyzeExpression({ notes, events })).toBeUndefined()
  })

  it('flags measures where sustain pedal stays down across the barline without lifting', () => {
    const measureTimes = new Map<number, number>([
      [1, 1000],
      [2, 3000],
      [3, 5000],
    ])
    const pedal = [
      { timeMs: 1100, down: true },
      // Bar 2 at 3000ms: NO lift around 3000ms -> blurry!
      // Bar 3 at 5000ms: clean syncopated lift at 5150ms -> clean!
      { timeMs: 5150, down: false },
      { timeMs: 5250, down: true },
      { timeMs: 6500, down: false },
    ]
    const report = analyzeExpression({ notes, events: [], pedal, measureTimes })
    expect(report?.pedal?.blurryMeasures).toEqual([2])
    expect(report?.pedal?.changes).toBe(2)
    expect(report?.pedal?.tip).toContain('第 2 小节')
  })

  it('praises clean pedal changes across barlines', () => {
    const measureTimes = new Map<number, number>([
      [1, 1000],
      [2, 3000],
    ])
    const pedal = [
      { timeMs: 1100, down: true },
      { timeMs: 3120, down: false },
      { timeMs: 3220, down: true },
    ]
    const report = analyzeExpression({ notes, events: [], pedal, measureTimes })
    expect(report?.pedal?.blurryMeasures).toEqual([])
    expect(report?.pedal?.tip).toContain('干净')
  })
})
