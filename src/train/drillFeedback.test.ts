import { describe, expect, it } from 'vitest'
import type { Judgement, ScoreNote } from '../judge/types'
import {
  acceptStrictTime,
  describeSightFeedback,
  drillBeatState,
  sameBeatState,
  shouldAutoAdvance,
  sightCountInBars,
} from './drillFeedback'

function note(id: string, pitch: number, beat: number, measure = 1): ScoreNote {
  return { id, pitch, beat, duration: 1, hand: 'R', measure }
}

describe('acceptStrictTime', () => {
  it('accepts an early entrance inside the first note window and ignores count-in noodling', () => {
    // Beat 0 with a 250 ms early window accepts -120 ms, but ignores -800 ms during count-in.
    expect(acceptStrictTime(-120, 0, 250, 0)).toBe(true)
    expect(acceptStrictTime(-250, 0, 250, 0)).toBe(true)
    expect(acceptStrictTime(-800, 0, 250, 0)).toBe(false)
  })

  it('accounts for latency offset and pieces that begin with a rest', () => {
    expect(acceptStrictTime(-220, 0, 250, 40)).toBe(false)
    expect(acceptStrictTime(-200, 0, 250, 40)).toBe(true)
    // First note starts on beat 1 (1000 ms at 60 BPM): beat 0 is still before its early window.
    expect(acceptStrictTime(500, 1000, 250, 0)).toBe(false)
    expect(acceptStrictTime(800, 1000, 250, 0)).toBe(true)
  })
})

describe('shouldAutoAdvance', () => {
  it('advances automatically only when continuous practice is on and the take passed', () => {
    expect(shouldAutoAdvance(true, true)).toBe(true)
    expect(shouldAutoAdvance(true, false)).toBe(false)
    expect(shouldAutoAdvance(false, true)).toBe(false)
    expect(shouldAutoAdvance(false, false)).toBe(false)
  })
})

describe('sightCountInBars', () => {
  it('gives two bars for short 2/4 measures so the player hears four beats before entering', () => {
    expect(sightCountInBars({ beats: 2, beatType: 4 })).toBe(2)
    expect(sightCountInBars({ beats: 4, beatType: 4 })).toBe(1)
    expect(sightCountInBars({ beats: 3, beatType: 4 })).toBe(1)
    expect(sightCountInBars({ beats: 4, beatType: 4 }, true)).toBe(2)
  })
})

describe('drillBeatState', () => {
  it('tracks count-in beats and playing measures on the quarter-note grid', () => {
    // 60 BPM => 1000 ms per beat, 4/4, 1 bar count-in (-4000 ms .. 0 ms).
    expect(drillBeatState(-3900, 60, 4, 1)).toMatchObject({ phase: 'countin', bar: 1, beat: 1, countBeat: 1, countTotal: 4 })
    expect(drillBeatState(-100, 60, 4, 1)).toMatchObject({ phase: 'countin', bar: 1, beat: 4, countBeat: 4, countTotal: 4 })
    expect(drillBeatState(0, 60, 4, 1)).toMatchObject({ phase: 'playing', bar: 1, beat: 1 })
    expect(drillBeatState(4200, 60, 4, 1)).toMatchObject({ phase: 'playing', bar: 2, beat: 1 })
    expect(drillBeatState(5500, 60, 4, 1)).toMatchObject({ phase: 'playing', bar: 2, beat: 2 })
  })

  it('tracks two-bar count-in across bars', () => {
    // 60 BPM, 2/4, 2 bars count-in (-4000 ms .. 0 ms).
    expect(drillBeatState(-1500, 60, 2, 2)).toMatchObject({ phase: 'countin', bar: 2, beat: 1, countBeat: 3, countTotal: 4 })
    expect(sameBeatState(drillBeatState(100, 60, 4, 1), drillBeatState(900, 60, 4, 1))).toBe(true)
    expect(sameBeatState(drillBeatState(900, 60, 4, 1), drillBeatState(1100, 60, 4, 1))).toBe(false)
  })
})

describe('describeSightFeedback', () => {
  it('lists wrong and missed notes with measure numbers and reports late bias', () => {
    const notes = [note('n1', 60, 0, 1), note('n2', 64, 1, 1), note('n3', 67, 4, 2)]
    const judgements: Judgement[] = [
      { noteId: 'n1', pitch: 60, result: 'hit', offsetMs: 140 },
      { noteId: 'n2', pitch: 62, result: 'wrong', offsetMs: 20 },
      { noteId: 'n3', pitch: 67, result: 'miss' },
    ]
    const feedback = describeSightFeedback(notes, judgements, 120, true)
    expect(feedback.hits).toBe(1)
    expect(feedback.wrongs).toBe(1)
    expect(feedback.misses).toBe(1)
    expect(feedback.offTime).toBe(1)
    expect(feedback.timingTip).toContain('偏晚')
    expect(feedback.mistakes).toEqual([
      '第 1 小节：弹成 D4（应弹 E4）',
      '第 2 小节：漏了 G4',
    ])
    expect(feedback.paceTip).not.toBeNull()
  })

  it('gives a clean report with no pace nudge when played accurately on time', () => {
    const notes = [note('n1', 60, 0, 1), note('n2', 62, 1, 1)]
    const judgements: Judgement[] = [
      { noteId: 'n1', pitch: 60, result: 'hit', offsetMs: 20 },
      { noteId: 'n2', pitch: 62, result: 'hit', offsetMs: -15 },
    ]
    const feedback = describeSightFeedback(notes, judgements, 120, true)
    expect(feedback.timingTip).toBeNull()
    expect(feedback.mistakes).toEqual([])
    expect(feedback.paceTip).toBeNull()
  })
})
