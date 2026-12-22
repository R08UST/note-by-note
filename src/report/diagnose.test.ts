import { describe, expect, it } from 'vitest'
import type { Judgement, ScoreNote } from '../judge/types'
import { analyzeFreeTempo } from './freeTempo'
import { compareRuns, diagnoseRun } from './diagnose'
import { summarize, type RunSummary } from './summary'

function note(partial: Partial<ScoreNote> & Pick<ScoreNote, 'id' | 'pitch' | 'beat'>): ScoreNote {
  return {
    duration: 1,
    hand: 'R',
    measure: Math.floor(partial.beat / 4) + 1,
    localBeat: partial.beat % 4,
    ...partial,
  }
}

describe('diagnoseRun', () => {
  it('flags missed black-key accidentals per measure and across the run', () => {
    const notes = [
      note({ id: 'n1', pitch: 66, beat: 0, measure: 1 }), // F#4
      note({ id: 'n2', pitch: 67, beat: 1, measure: 1 }),
      note({ id: 'n3', pitch: 73, beat: 4, measure: 2 }), // C#5
      note({ id: 'n4', pitch: 74, beat: 5, measure: 2 }),
    ]
    const judgements: Judgement[] = [
      { pitch: 65, result: 'wrong', measure: 1 }, // F4 instead of F#4 (wait mode untied wrong)
      { noteId: 'n1', pitch: 66, result: 'hit' },
      { noteId: 'n2', pitch: 67, result: 'hit' },
      { noteId: 'n3', pitch: 72, result: 'wrong' }, // C5 instead of C#5
      { noteId: 'n4', pitch: 74, result: 'hit' },
    ]
    const summary = summarize(notes, judgements)
    const diagnosis = diagnoseRun({ notes, judgements, summary, mode: 'wait', bpm: 72 })

    expect(diagnosis.byMeasure[1]?.cause).toBe('accidental')
    expect(diagnosis.byMeasure[1]?.detail).toContain('升降号/黑键')
    expect(diagnosis.byMeasure[1]?.examples).toEqual(['F#4→F4'])
    expect(diagnosis.byMeasure[1]?.drill?.label).toBe('单练右手黑键')
    expect(diagnosis.byMeasure[1]?.drill?.hands).toBe('R')

    expect(diagnosis.byMeasure[2]?.cause).toBe('accidental')
    expect(diagnosis.byMeasure[2]?.examples).toEqual(['C#5→C5'])

    const runAccidental = diagnosis.findings.find((item) => item.kind === 'accidental')
    expect(runAccidental?.text).toContain('F#4')
    expect(runAccidental?.text).toContain('C#5')
  })

  it('detects octave shifts, neighbor slips, and chord tone drops', () => {
    const notes = [
      // Bar 1: chord C4 + E4 + G4
      note({ id: 'c1', pitch: 60, beat: 0, measure: 1 }),
      note({ id: 'c2', pitch: 64, beat: 0, measure: 1 }),
      note({ id: 'c3', pitch: 67, beat: 0, measure: 1 }),
      // Bar 2: octave error
      note({ id: 'o1', pitch: 60, beat: 4, measure: 2 }),
      // Bar 3: white-key neighbor slip
      note({ id: 'w1', pitch: 64, beat: 8, measure: 3 }),
    ]
    const judgements: Judgement[] = [
      { noteId: 'c1', pitch: 60, result: 'hit' },
      { noteId: 'c2', pitch: 64, result: 'miss' },
      { noteId: 'c3', pitch: 67, result: 'hit' },
      { noteId: 'o1', pitch: 72, result: 'wrong' },
      { noteId: 'w1', pitch: 65, result: 'wrong' },
    ]
    const summary = summarize(notes, judgements)
    const diagnosis = diagnoseRun({ notes, judgements, summary, mode: 'rhythm', bpm: 80 })

    expect(diagnosis.byMeasure[1]?.cause).toBe('chord-drop')
    expect(diagnosis.byMeasure[1]?.examples).toEqual(['漏 E4'])
    expect(diagnosis.byMeasure[2]?.cause).toBe('octave')
    expect(diagnosis.byMeasure[2]?.examples).toEqual(['C4→C5'])
    expect(diagnosis.byMeasure[3]?.cause).toBe('neighbor')
    expect(diagnosis.byMeasure[3]?.examples).toEqual(['E4→F4'])
  })

  it('distinguishes bar-join stalls from hand-shift leaps and builds targeted drills', () => {
    // 3 bars at 100 BPM (600 ms/beat).
    // Bar 1 is clean stepwise. Bar 2 beat 1 stalls (bar-join, clean bar 1 -> bar 2 with stepwise motion).
    // Bar 3 beat 2 stalls before a left-hand leap from C3 (48) to C4 (60).
    const notes = [
      note({ id: 'n0', pitch: 60, beat: 0, measure: 1, localBeat: 0 }),
      note({ id: 'n1', pitch: 62, beat: 1, measure: 1, localBeat: 1 }),
      note({ id: 'n2', pitch: 64, beat: 2, measure: 1, localBeat: 2 }),
      note({ id: 'n3', pitch: 65, beat: 3, measure: 1, localBeat: 3 }),
      note({ id: 'n4', pitch: 67, beat: 4, measure: 2, localBeat: 0 }),
      note({ id: 'n5', pitch: 69, beat: 5, measure: 2, localBeat: 1 }),
      note({ id: 'n6', pitch: 67, beat: 6, measure: 2, localBeat: 2 }),
      note({ id: 'n7', pitch: 65, beat: 7, measure: 2, localBeat: 3 }),
      note({ id: 'n8', pitch: 48, beat: 8, measure: 3, localBeat: 0, hand: 'L' }),
      note({ id: 'n9', pitch: 60, beat: 9, measure: 3, localBeat: 1, hand: 'L' }),
      note({ id: 'n10', pitch: 55, beat: 10, measure: 3, localBeat: 2, hand: 'L' }),
    ]
    const hitTimes = new Map<string, number>()
    let t = 0
    for (let i = 0; i < notes.length; i += 1) {
      if (i > 0) t += i === 4 || i === 9 ? 2200 : 600
      hitTimes.set(notes[i]!.id, t)
    }
    const judgements: Judgement[] = notes.map((n) => ({ noteId: n.id, pitch: n.pitch, result: 'hit' }))
    const summary: RunSummary = { ...summarize(notes, judgements), freeTempo: analyzeFreeTempo(notes, hitTimes) }
    const diagnosis = diagnoseRun({ notes, judgements, hitTimes, summary, mode: 'free', bpm: 100 })

    expect(diagnosis.byMeasure[2]?.cause).toBe('bar-join')
    expect(diagnosis.byMeasure[2]?.detail).toContain('第 1→2 小节衔接卡顿')
    expect(diagnosis.byMeasure[2]?.drill).toMatchObject({ label: '练衔接 1–2', start: 1, end: 3, focus: { start: 1, end: 2 } })

    expect(diagnosis.byMeasure[3]?.cause).toBe('leap')
    expect(diagnosis.byMeasure[3]?.detail).toContain('左手跨位大跳 C3→C4')
    expect(diagnosis.byMeasure[3]?.drill).toMatchObject({ hands: 'L', start: 2, end: 3 })
  })

  it('detects hands out of sync both per measure and across the run', () => {
    const notes: ScoreNote[] = []
    const hitTimes = new Map<string, number>()
    const judgements: Judgement[] = []
    for (let i = 0; i < 6; i += 1) {
      const measure = Math.floor(i / 3) + 1
      const r = note({ id: `r${i}`, pitch: 72, beat: i, measure, hand: 'R' })
      const l = note({ id: `l${i}`, pitch: 48, beat: i, measure, hand: 'L' })
      notes.push(r, l)
      // Left hand consistently lands 70 ms late.
      hitTimes.set(r.id, i * 600)
      hitTimes.set(l.id, i * 600 + 70)
      judgements.push({ noteId: r.id, pitch: r.pitch, result: 'hit' }, { noteId: l.id, pitch: l.pitch, result: 'hit' })
    }
    const summary = summarize(notes, judgements)
    const diagnosis = diagnoseRun({ notes, judgements, hitTimes, summary, mode: 'free', bpm: 100 })

    expect(diagnosis.byMeasure[1]?.cause).toBe('hand-sync')
    expect(diagnosis.byMeasure[1]?.detail).toContain('左手常晚 70 ms')
    const syncFinding = diagnosis.findings.find((item) => item.kind === 'hand-sync')
    expect(syncFinding?.text).toContain('左手常比右手晚约 70 ms')
  })

  it('surfaces off-beat weakness with an eighth-note metronome drill and flags pedal blur', () => {
    const notes: ScoreNote[] = []
    const judgements: Judgement[] = []
    for (let i = 0; i < 8; i += 1) {
      const beat = i * 0.5
      const n = note({ id: `n${i}`, pitch: 60 + i, beat, measure: beat < 2 ? 1 : 2 })
      notes.push(n)
      // On-beats are on time (10 ms), off-beats are consistently 130 ms late.
      const offsetMs = i % 2 === 0 ? 10 : 130
      judgements.push({ noteId: n.id, pitch: n.pitch, result: 'hit', offsetMs })
    }
    const base = summarize(notes, judgements)
    const summary: RunSummary = {
      ...base,
      expression: {
        rightVelocity: 80,
        leftVelocity: null,
        dynamicRange: 20,
        balanceTip: null,
        pedal: { changes: 1, blurryMeasures: [2], tip: '第 2 小节换小节时踏板没松开' },
      },
    }
    const diagnosis = diagnoseRun({ notes, judgements, summary, mode: 'rhythm', bpm: 80 })

    const offbeat = diagnosis.findings.find((item) => item.kind === 'offbeat')
    expect(offbeat?.text).toContain('反拍/子拍明显弱于正拍')
    expect(offbeat?.action).toMatchObject({ mode: 'rhythm', metroMode: 'eighth', bpm: 68 })

    expect(diagnosis.byMeasure[2]?.detail).toContain('换小节踏板没松干净')
  })
})

describe('compareRuns', () => {
  it('identifies newly fixed measures, stubborn measures, and hit-rate delta', () => {
    const notes = [1, 2, 3].map((m) => note({ id: `n${m}`, pitch: 60 + m, beat: (m - 1) * 4, measure: m }))
    const prev = summarize(notes, [
      { noteId: 'n1', pitch: 61, result: 'wrong' },
      { noteId: 'n2', pitch: 62, result: 'wrong' },
      { noteId: 'n3', pitch: 63, result: 'hit' },
    ])
    const curr = summarize(notes, [
      { noteId: 'n1', pitch: 61, result: 'hit' },
      { noteId: 'n2', pitch: 62, result: 'wrong' },
      { noteId: 'n3', pitch: 63, result: 'hit' },
    ])
    const diff = compareRuns({ currentSummary: curr, currentWeak: [2], previousSummary: prev })
    expect(diff).not.toBeNull()
    expect(diff?.fixedMeasures).toEqual([1])
    expect(diff?.stubbornMeasures).toEqual([2])
    expect(diff?.hitRateDelta).toBeCloseTo(1 / 3, 2)
  })
})
