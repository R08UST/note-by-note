import { describe, expect, it } from 'vitest'
import type { ScoreNote } from '../judge/types'
import { barsPassage, beatsPassage, entryBeat, isWhole, passageText, soundingEnd, undoSetup, wholePassage, widenBars } from './passage'
import { onsets } from './span'

/** Four bars of 4/4: the left hand on beat 1, the right hand on beat 3. */
const notes: ScoreNote[] = [1, 2, 3, 4].flatMap((measure): ScoreNote[] => [
  { id: `l${measure}`, pitch: 48, beat: (measure - 1) * 4, duration: 4, hand: 'L', measure },
  { id: `r${measure}`, pitch: 72, beat: (measure - 1) * 4 + 2, duration: 2, hand: 'R', measure },
])
const groups = onsets(notes)
const right = onsets(notes.filter((note) => note.hand === 'R'))

describe('passages', () => {
  it('tells the whole piece from a part of it', () => {
    expect(wholePassage(groups)).toEqual({ start: 1, end: 4, startBeat: 0, endBeat: 14 })
    expect(isWhole(barsPassage(groups, 1, 4)!, groups)).toBe(true)
    expect(isWhole(barsPassage(groups, 2, 4)!, groups)).toBe(false)
    expect(barsPassage(groups, 7, 8)).toBeNull()
    expect(beatsPassage(groups, 10, 4)).toEqual({ start: 2, end: 3, startBeat: 4, endBeat: 10 })
  })

  it('starts on the playing hand, or on the chosen note while that is inside the passage', () => {
    const passage = barsPassage(groups, 2, 3)!
    expect(entryBeat(passage, null, groups)).toBe(4)
    expect(entryBeat(passage, null, right)).toBe(6)
    expect(entryBeat(passage, 8, right)).toBe(8)
    expect(entryBeat(passage, 14, right)).toBe(6)
  })

  it('lets the last note of a passage sound, and not the note after it', () => {
    expect(soundingEnd(notes, 6)).toBeCloseTo(7.98)
    expect(soundingEnd(notes, 14)).toBe(16)
  })

  it('widens trouble bars by a bar each side without leaving the piece', () => {
    expect(widenBars(6, 6, 1, 16)).toEqual({ start: 5, end: 7 })
    expect(widenBars(1, 1, 1, 16)).toEqual({ start: 1, end: 2 })
    expect(widenBars(15, 16, 1, 16)).toEqual({ start: 14, end: 16 })
  })

  it('says what is being practised', () => {
    const base = { whole: true, start: 1, end: 16, loop: false, from: null }
    expect(passageText(base)).toBe('练 整首')
    expect(passageText({ ...base, from: { measure: 9, midBar: false } })).toBe('练 整首，从第 9 小节起')
    expect(passageText({ ...base, whole: false, start: 5, end: 8, loop: true, loopLimit: 3 })).toBe('循环 第 5–8 小节 3 遍')
    expect(passageText({ ...base, whole: false, start: 5, end: 5, from: { measure: 5, midBar: true } })).toBe('练 第 5 小节，从第 5 小节中间起')
  })

  it('puts back what a drill set, but not what the player changed afterwards', () => {
    const before = { hands: 'both', bpm: 80 }
    const applied = { hands: 'L', bpm: 68 }
    expect(undoSetup({ hands: 'L', bpm: 72 }, before, applied)).toEqual({ hands: 'both', bpm: 72 })
  })
})
