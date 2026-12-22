import { describe, expect, it } from 'vitest'
import type { Judgement, ScoreNote } from '../judge/types'
import { compareRuns, diagnoseRun } from './diagnose'
import { analyzeFreeTempo } from './freeTempo'
import { cleanBars, isCleanPass, loopAdvice, summarize, type RunSummary } from './summary'

/** Four bars of quarters. */
const notes: ScoreNote[] = Array.from({ length: 16 }, (_, i) => ({
  id: `n${i}`,
  pitch: 60 + (i % 8),
  beat: i,
  localBeat: i % 4,
  duration: 1,
  hand: 'R',
  measure: Math.floor(i / 4) + 1,
}))

/** A wait-mode pass with a wrong key in each of `wrongBars` and a two-second stop before each of `stopBeats`. */
function pass(wrongBars: number[] = [], stopBeats: number[] = []): RunSummary {
  const judgements: Judgement[] = [
    ...notes.map((note): Judgement => ({ noteId: note.id, pitch: note.pitch, result: 'hit' })),
    ...wrongBars.map((measure): Judgement => ({ pitch: 90, result: 'wrong', measure })),
  ]
  let t = 0
  const hits = new Map(notes.map((note) => [note.id, (t += stopBeats.includes(note.beat) ? 2600 : 600)]))
  return { ...summarize(notes, judgements), flow: analyzeFreeTempo(notes, hits) }
}

describe('isCleanPass', () => {
  it('counts stops as well as slips while waiting, where the hit rate alone always looks good', () => {
    expect(pass([], [3, 7, 11]).hitRate).toBe(1)
    expect(isCleanPass(pass([], [3, 7, 11]))).toBe(false)
    expect(isCleanPass(pass([1, 2]))).toBe(false)
    expect(isCleanPass(pass([1]))).toBe(true)
  })
})

describe('loopAdvice', () => {
  it('sends the player on after three clean passes in a row, not after a lucky one', () => {
    expect(loopAdvice([pass(), pass()])).toBeNull()
    expect(loopAdvice([pass([1, 2]), pass(), pass(), pass()])).toContain('连着 3 遍都干净')
    expect(loopAdvice([pass(), pass([1, 2]), pass(), pass([1, 2])])).toContain('4 遍里 2 遍干净')
  })
})

describe('bars without a wrong key', () => {
  it('counts them over the bars that were reached, and compares two runs', () => {
    expect(cleanBars(pass([1, 1, 3]).errorsPerMeasure)).toEqual({ clean: 2, reached: 4 })
    const comparison = compareRuns({ currentSummary: pass([1]), currentWeak: [1], previousSummary: pass([1, 2, 3]) })
    expect(comparison?.cleanBarsDelta).toBe(2)
  })

  it('does not call a bar fixed because it is missing from the short list on screen', () => {
    const comparison = compareRuns({ currentSummary: pass([1, 2]), currentWeak: [1], previousSummary: pass([1, 2, 3]) })
    expect(comparison?.fixedMeasures).toEqual([3])
  })
})

describe('diagnoseRun with a known target', () => {
  it('names the note that was waited for, not the nearest one in the bar', () => {
    const judgements: Judgement[] = [{ pitch: 64, result: 'wrong', measure: 1, wantedId: 'n1' }]
    const summary = summarize(notes, judgements)
    const report = diagnoseRun({ notes, judgements, summary, mode: 'wait', bpm: 60 })
    expect(report.byMeasure[1].examples).toEqual(['C#4→E4'])
  })
})
