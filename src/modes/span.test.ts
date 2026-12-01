import { describe, expect, it } from 'vitest'
import type { ScoreNote } from '../judge/types'
import { summarize } from '../report/summary'
import { WaitMode } from './waitMode'
import { entryClock, firstFullBar, firstOnsetInMeasure, growPassage, neighborOnset, notesInBeats, notesInRange, onsets, phraseAround, phraseSpan, rangeOriginBeat, shiftNotes } from './span'

function note(partial: Partial<ScoreNote> & Pick<ScoreNote, 'id' | 'pitch' | 'beat' | 'measure'>): ScoreNote {
  return { duration: 1, hand: 'R', ...partial }
}

describe('practice range', () => {
  const notes = [
    note({ id: 'a', pitch: 60, beat: 0, measure: 1 }),
    note({ id: 'b', pitch: 62, beat: 4, measure: 2 }),
    note({ id: 'c', pitch: 64, beat: 8, measure: 3 }),
  ]

  it('keeps only the chosen measures and restarts their clock at beat 0', () => {
    const span = notesInRange(notes, { start: 2, end: 3 })
    expect(span.map((item) => item.id)).toEqual(['b', 'c'])
    const origin = rangeOriginBeat(notes, { start: 2, end: 3 }, 4)
    expect(origin).toBe(4)
    const shifted = shiftNotes(span, origin)
    expect(shifted.map((item) => item.beat)).toEqual([0, 4])
    const report = summarize(shifted, [])
    expect(report.expected).toBe(2)
    expect(report.errorsPerMeasure.map((row) => row.measure)).toEqual([2, 3])
  })

  it('steps back in wait mode and drops the hit that was undone', () => {
    const mode = new WaitMode(notes)
    mode.push({ pitch: 60, velocity: 90, timeMs: 0, type: 'on' })
    expect(mode.cursorBeat()).toBe(4)
    mode.retreat()
    expect(mode.cursorBeat()).toBe(0)
    expect(mode.judgements.filter((item) => item.result === 'hit')).toHaveLength(0)
    expect(mode.push({ pitch: 60, velocity: 90, timeMs: 0, type: 'on' })[0]?.result).toBe('hit')
    mode.advance()
    expect(mode.cursorBeat()).toBe(8)
    expect(mode.judgements.filter((item) => item.noteId === 'b')).toHaveLength(0)
  })

  it('seeks to one note and judges only the notes from that onset through the end note', () => {
    const line = [
      note({ id: 'a', pitch: 60, beat: 4, measure: 2 }),
      note({ id: 'b', pitch: 62, beat: 5, measure: 2 }),
      note({ id: 'chord-r', pitch: 64, beat: 6, measure: 2, hand: 'R' }),
      note({ id: 'chord-l', pitch: 48, beat: 6, measure: 2, hand: 'L' }),
      note({ id: 'c', pitch: 65, beat: 8, measure: 3 }),
      note({ id: 'd', pitch: 67, beat: 9, measure: 3 }),
    ]
    const steps = onsets(line)
    expect(steps.find((step) => step.beat === 6)?.ids.sort()).toEqual(['chord-l', 'chord-r'])
    expect(steps.map((step) => step.beat)).toEqual([4, 5, 6, 8, 9])
    expect(neighborOnset(steps, 6, 1)?.ids).toEqual(['c'])
    expect(neighborOnset(steps, 6, -1)?.ids).toEqual(['b'])
    expect(firstOnsetInMeasure(steps, 3)?.beat).toBe(8)
    const selected = notesInBeats(line.filter((item) => item.hand === 'R'), { startBeat: 6, endBeat: 8 })
    expect(selected.map((item) => item.id)).toEqual(['chord-r', 'c'])
    const clock = entryClock(6, 4)
    expect(clock).toEqual({ downbeat: 4, offset: 2 })
    const shifted = shiftNotes(selected, clock.downbeat)
    expect(shifted.map((item) => item.beat)).toEqual([2, 4])
    const report = summarize(shifted, [{ noteId: 'chord-r', pitch: 64, result: 'hit', offsetMs: 12 }])
    expect(report.expected).toBe(2)
    expect(report.hits).toBe(1)
    expect(report.errorsPerMeasure.map((row) => row.measure)).toEqual([2, 3])
  })
})

describe('passages that open on a grace note', () => {
  const line = [
    note({ id: 'grace', pitch: 58, beat: 3.9, measure: 2, optional: true, fromGrace: true, anchorBeat: 4 }),
    note({ id: 'main', pitch: 60, beat: 4, measure: 2 }),
    note({ id: 'later', pitch: 62, beat: 5, measure: 2 }),
  ]

  it('keeps the grace printed before the first written note of the passage', () => {
    expect(notesInBeats(line, { startBeat: 4, endBeat: 5 }).map((item) => item.id)).toEqual(['grace', 'main', 'later'])
  })

  it('moves the anchor with the passage clock', () => {
    const shifted = shiftNotes(line.slice(0, 2), 4)
    expect(shifted.map((item) => item.anchorBeat)).toEqual([0, undefined])
    expect(shifted[0]?.beat).toBeCloseTo(-0.1)
    expect(shifted[1]?.beat).toBeCloseTo(0)
  })
})

describe('phrases', () => {
  it('widens bars to whole four-bar phrases, with a pickup bar in the first', () => {
    expect(phraseSpan(6, 6, 1, 16)).toEqual({ start: 5, end: 8 })
    expect(phraseSpan(2, 3, 0, 16, 1)).toEqual({ start: 0, end: 4 })
    expect(phraseSpan(5, 5, 0, 16, 1)).toEqual({ start: 5, end: 8 })
    // A file that numbers a full first bar 0 counts its phrases from 0.
    expect(phraseSpan(4, 4, 0, 16)).toEqual({ start: 4, end: 7 })
    expect(phraseSpan(14, 14, 1, 14)).toEqual({ start: 13, end: 14 })
  })

  it('tells a pickup from a full first bar by where the next bar starts', () => {
    const at = (measure: number, beat: number) => ({ measure, beat, ids: [] })
    expect(firstFullBar([at(0, 0), at(1, 1), at(1, 2)], 4)).toBe(1)
    expect(firstFullBar([at(0, 0), at(1, 4)], 4)).toBe(0)
    expect(firstFullBar([at(1, 0), at(2, 4)], 4)).toBe(1)
  })

  it('takes the neighbouring phrase when trouble sits on a phrase edge', () => {
    expect(phraseAround(6, 6, 1, 16)).toEqual({ start: 5, end: 8 })
    expect(phraseAround(5, 5, 1, 16)).toEqual({ start: 1, end: 8 })
    expect(phraseAround(8, 8, 1, 16)).toEqual({ start: 5, end: 12 })
    expect(phraseAround(1, 1, 1, 16)).toEqual({ start: 1, end: 4 })
    expect(phraseAround(16, 16, 1, 16)).toEqual({ start: 13, end: 16 })
  })

  it('grows a clean loop by one phrase until the piece ends', () => {
    expect(growPassage(5, 8, 1, 14)).toEqual({ start: 5, end: 12 })
    expect(growPassage(5, 6, 1, 14)).toEqual({ start: 5, end: 8 })
    expect(growPassage(5, 12, 1, 14)).toEqual({ start: 5, end: 14 })
    expect(growPassage(5, 14, 1, 14)).toBeNull()
  })
})
