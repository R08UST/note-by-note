import { describe, expect, it } from 'vitest'
import type { Judgement, ScoreNote } from '../judge/types'
import { measureReach, measureTone, summarize } from './summary'

const notes: ScoreNote[] = [
  { id: 'a', pitch: 60, beat: 0, duration: 1, hand: 'R', measure: 1 },
  { id: 'b', pitch: 62, beat: 1, duration: 1, hand: 'R', measure: 1 },
  { id: 'c', pitch: 64, beat: 4, duration: 1, hand: 'L', measure: 2 },
  { id: 'd', pitch: 65, beat: 5, duration: 1, hand: 'L', measure: 2 },
]

const judgements: Judgement[] = [
  { noteId: 'a', pitch: 60, result: 'hit', offsetMs: -20 },
  { noteId: 'b', pitch: 62, result: 'hit', offsetMs: 40 },
  { noteId: 'c', pitch: 64, result: 'miss' },
  { noteId: 'd', pitch: 61, result: 'wrong', offsetMs: 15 },
  { pitch: 72, result: 'extra' },
]

describe('summarize', () => {
  it('computes hit rate, mean offset, spread, and errors per measure', () => {
    const summary = summarize(notes, judgements)
    expect(summary.hits).toBe(2)
    expect(summary.wrongs).toBe(1)
    expect(summary.misses).toBe(1)
    expect(summary.extras).toBe(1)
    expect(summary.judged).toBe(4)
    expect(summary.unplayed).toBe(0)
    expect(summary.hitRate).toBeCloseTo(0.5)
    expect(summary.meanOffsetMs).toBeCloseTo(10)
    expect(summary.timingSpreadMs).toBeCloseTo(Math.sqrt(1800))
    expect(summary.perfects).toBe(2)
    expect(summary.errorsPerMeasure).toMatchObject([
      { measure: 1, expected: 2, errors: 0, played: 2 },
      { measure: 2, expected: 2, errors: 2, played: 2 },
    ])
  })

  it('leaves timing empty when hits have no offset, and ignores unplayed notes', () => {
    const summary = summarize(notes, [{ noteId: 'a', pitch: 60, result: 'hit' }, { pitch: 70, result: 'wrong' }])
    expect(summary.hitRate).toBeCloseTo(0.5)
    expect(summary.unplayed).toBe(3)
    expect(summary.meanOffsetMs).toBeNull()
    expect(summary.timingSpreadMs).toBeNull()
    expect(summary.untiedWrongs).toBe(1)
    expect(summary.perfects).toBe(0)
  })

  it('counts wait-mode wrong keys against the rate and in their bar', () => {
    // Wait mode: every note is eventually hit, but five wrong keys came first.
    const summary = summarize(notes.slice(0, 3), [
      { pitch: 61, result: 'wrong', measure: 1 },
      { pitch: 61, result: 'wrong', measure: 1 },
      { pitch: 61, result: 'wrong', measure: 1 },
      { noteId: 'a', pitch: 60, result: 'hit' },
      { pitch: 63, result: 'wrong', measure: 1 },
      { noteId: 'b', pitch: 62, result: 'hit' },
      { pitch: 65, result: 'wrong', measure: 2 },
      { noteId: 'c', pitch: 64, result: 'hit' },
    ])
    expect(summary.hitRate).toBeCloseTo(3 / 8)
    expect(summary.errorsPerMeasure).toMatchObject([
      { measure: 1, expected: 2, errors: 4, played: 2 },
      { measure: 2, expected: 1, errors: 1, played: 1 },
    ])
  })

  it('marks bars the run never reached as unplayed, not clean', () => {
    // Stopped in bar 1 after a wrong key rewound the bar: bar 2 was never played.
    const summary = summarize(notes, [{ pitch: 61, result: 'wrong', measure: 1 }])
    expect(summary.errorsPerMeasure.map((bar) => measureTone(bar))).toEqual(['many', 'unplayed'])
    expect(measureReach(summary.errorsPerMeasure)).toEqual({ reached: 1, total: 2, last: 1 })
  })

  it('treats a bar from a run saved before played existed as reached', () => {
    expect(measureTone({ measure: 1, expected: 2, errors: 0 })).toBe('clean')
    expect(measureTone({ measure: 1, expected: 2, errors: 0, played: 0 }, 1)).toBe('some')
  })

  it('returns a zero hit rate when nothing was judged', () => {
    expect(summarize(notes, []).hitRate).toBe(0)
  })
})

describe('summarize with printed marks', () => {
  const base = { duration: 1, hand: 'R' as const, measure: 1 }

  it('keeps the hit rate about the written notes, not the optional strikes', () => {
    const notes = [
      { ...base, id: 'a', pitch: 60, beat: 0 },
      { ...base, id: 'b', pitch: 62, beat: 1 },
      { ...base, id: 'a~m0', pitch: 64, beat: 0, optional: true },
    ]
    const report = summarize(notes, [
      { noteId: 'a', pitch: 60, result: 'hit', offsetMs: 0 },
      { noteId: 'b', pitch: 62, result: 'hit', offsetMs: 0 },
    ])
    expect(report.expected).toBe(2)
    expect(report.hitRate).toBe(1)
    expect(report.unplayed).toBe(0)
  })

  it('counts a played ornament strike as part of its written note, not as an extra hit', () => {
    const notes = [
      { ...base, id: 'a', pitch: 60, beat: 0 },
      { ...base, id: 'a~m0', pitch: 64, beat: 0, optional: true },
    ]
    const report = summarize(notes, [
      { noteId: 'a', pitch: 60, result: 'hit', offsetMs: 0 },
      { noteId: 'a~m0', pitch: 64, result: 'hit', offsetMs: 0 },
    ])
    expect(report.hits).toBe(1)
    expect(report.hitRate).toBe(1)
  })
})

describe('summarize beatBreakdown', () => {
  it('splits on-beat and off-beat accuracy and offsets on timed runs', () => {
    const mixed: ScoreNote[] = [
      { id: 'n1', pitch: 60, beat: 0, duration: 0.5, hand: 'R', measure: 1 },
      { id: 'n2', pitch: 62, beat: 0.5, duration: 0.5, hand: 'R', measure: 1 },
      { id: 'n3', pitch: 64, beat: 1, duration: 0.5, hand: 'R', measure: 1 },
      { id: 'n4', pitch: 65, beat: 1.5, duration: 0.5, hand: 'R', measure: 1 },
    ]
    const report = summarize(
      mixed,
      [
        { noteId: 'n1', pitch: 60, result: 'hit', offsetMs: -10 },
        { noteId: 'n2', pitch: 62, result: 'hit', offsetMs: 110 },
        { noteId: 'n3', pitch: 64, result: 'hit', offsetMs: 10 },
        { noteId: 'n4', pitch: 65, result: 'miss' },
      ],
      80,
    )
    expect(report.beatBreakdown).toBeDefined()
    expect(report.beatBreakdown?.onBeat).toMatchObject({
      expected: 2,
      judged: 2,
      hits: 2,
      misses: 0,
      perfects: 2,
      meanOffsetMs: 0,
    })
    expect(report.beatBreakdown?.offBeat).toMatchObject({
      expected: 2,
      judged: 2,
      hits: 1,
      misses: 1,
      perfects: 0,
      meanOffsetMs: 110,
    })
  })

  it('omits beatBreakdown on wait-mode runs and all-on-beat runs', () => {
    const mixed: ScoreNote[] = [
      { id: 'n1', pitch: 60, beat: 0, duration: 0.5, hand: 'R', measure: 1 },
      { id: 'n2', pitch: 62, beat: 0.5, duration: 0.5, hand: 'R', measure: 1 },
    ]
    const waitReport = summarize(mixed, [
      { noteId: 'n1', pitch: 60, result: 'hit' },
      { noteId: 'n2', pitch: 62, result: 'hit' },
    ])
    expect(waitReport.beatBreakdown).toBeUndefined()
    expect(summarize(notes, judgements).beatBreakdown).toBeUndefined()
  })
})
