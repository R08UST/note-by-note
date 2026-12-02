import { describe, expect, it } from 'vitest'
import type { ScoreNote } from '../judge/types'
import { describeJudgement, describeNotes, scoreColor } from './format'

function note(pitch: number, hand: 'R' | 'L'): ScoreNote {
  return { id: `${hand}${pitch}`, pitch, beat: 0, duration: 1, hand, measure: 1 }
}

describe('describeNotes', () => {
  it('labels each tone with its hand', () => {
    expect(describeNotes([note(60, 'R')])).toBe('右·C4')
  })

  it('shows both hands on a chord, right hand first and low to high', () => {
    expect(describeNotes([note(48, 'L'), note(67, 'R'), note(60, 'R')])).toBe('右·C4 + 右·G4 + 左·C3')
  })

  it('is empty with no notes', () => {
    expect(describeNotes([])).toBe('')
  })
})

describe('custom perfectMs formatting', () => {
  it('uses the drill perfect window for both color and timing text', () => {
    const hit = { noteId: 't1', pitch: 60, result: 'hit' as const, offsetMs: 110 }
    expect(scoreColor(hit, 150)).toBe('#1f8a5b')
    expect(describeJudgement(hit, 150)).toBe('C4，准时')
    expect(scoreColor(hit, 80)).toBe('#c9842a')
    expect(describeJudgement(hit, 80)).toBe('C4，拖了 110 毫秒')
  })
})
