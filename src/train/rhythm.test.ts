import { describe, expect, it } from 'vitest'
import { parseMusicXml } from '../score/parseMusicXml'
import { RHYTHM_LEVELS } from './curriculum'
import { cellSpans } from './generate'
import {
  OFFBEAT_PATTERNS,
  POLYRHYTHM_PATTERNS,
  generateHandsRhythm,
  generateOffbeat,
  generatePolyrhythm,
  generatePulse,
  generateRhythm,
  readTiming,
  rhythmFromPiece,
  scoreRhythm,
  worstMeasures,
} from './rhythm'
import type { Judgement, ScoreNote } from '../judge/types'

describe('rhythm generator', () => {
  it('uses only the level cell lengths and matches the parser', () => {
    for (const level of RHYTHM_LEVELS) {
      const built = generateRhythm(level.id, 4)
      const allowed = new Set(cellSpans(level.id, 'rhythm'))
      for (const note of built.notes) {
        expect(note.pitch).toBe(71)
        const ticks = Math.round(note.duration * 12)
        expect([...allowed, 12, 6].some((span) => ticks % span === 0)).toBe(true)
      }
      const parsed = parseMusicXml(built.xml)
      expect(parsed.notes.length).toBe(built.notes.length)
    }
  })

  it('is deterministic and can write a triplet or a tie', () => {
    expect(generateRhythm(1, 9).xml).toBe(generateRhythm(1, 9).xml)
    const triplet = generateRhythm(10, 1, 2)
    expect(triplet.notes.some((note) => Math.abs(note.duration - 1 / 3) < 0.02)).toBe(true)
    const tied = generateRhythm(4, 2, 2)
    expect(tied.notes.some((note) => note.duration >= 1)).toBe(true)
  })

  it('keeps two-hand rhythm and a stripped piece', () => {
    const hands = generateHandsRhythm(3)
    expect(hands.notes.some((note) => note.hand === 'L' && note.pitch === 48)).toBe(true)
    expect(hands.notes.some((note) => note.hand === 'R' && note.pitch === 72)).toBe(true)
    const piece: ScoreNote[] = [
      { id: 'a', pitch: 60, beat: 0, duration: 1, hand: 'R', measure: 1 },
      { id: 'b', pitch: 64, beat: 1, duration: 1, hand: 'R', measure: 1 },
    ]
    const taken = rhythmFromPiece({ notes: piece, measures: [1], time: { beats: 4, beatType: 4 } })
    expect(taken.notes.map((note) => note.duration).slice(0, 2)).toEqual([1, 1])
    expect(worstMeasures([{ measure: 1, errors: 1, expected: 4 }, { measure: 3, errors: 2, expected: 2 }])).toEqual([1, 3])
  })
})

describe('scoreRhythm', () => {
  const notes: ScoreNote[] = [
    { id: 'a', pitch: 71, beat: 0, duration: 1, hand: 'R', measure: 1 },
    { id: 'b', pitch: 71, beat: 1, duration: 1, hand: 'R', measure: 1 },
  ]

  it('counts any key, and a tap outside the on-time band is still a hit inside the window', () => {
    const clean = scoreRhythm(notes, [{ pitch: 40, timeMs: 0 }, { pitch: 12, timeMs: 1000 }], 60, 'any')
    expect(clean.hits).toBe(2)
    expect(clean.perfects).toBe(2)
    const late = scoreRhythm(notes, [{ pitch: 40, timeMs: 200 }, { pitch: 40, timeMs: 1000 }], 60, 'any')
    expect(late.hits).toBe(2)
    expect(late.perfects).toBe(1)
  })
})

describe('timing readout', () => {
  const notes = generatePulse('quarter', 2).notes
  const take = (offset: (index: number) => number | null): Judgement[] =>
    notes.flatMap((note, index): Judgement[] => {
      const value = offset(index)
      return value == null ? [{ noteId: note.id, pitch: note.pitch, result: 'miss' as const }] : [{ noteId: note.id, pitch: note.pitch, result: 'hit' as const, offsetMs: value }]
    })

  it('groups a take by bar and says when it runs late', () => {
    const readout = readTiming(notes, take(() => 90), 120)
    expect(readout.measures.map((row) => row.offsets.length)).toEqual([4, 4])
    expect(readout.lines[0]).toContain('偏晚 90')
  })

  it('names the uneven bar and counts what was missed', () => {
    const readout = readTiming(notes, take((index) => (index < 4 ? 0 : index % 2 ? 200 : null)), 120)
    expect(readout.lines).toContain('漏了 2 个音。')
    expect(readout.lines.some((line) => line.includes('第 2 小节'))).toBe(true)
    expect(readTiming(notes, take(() => 10), 120).lines).toEqual(['又准又稳。'])
  })

  it('does not call a take steady when notes were missed', () => {
    const one = readTiming(notes, take((index) => (index === 0 ? null : 10)), 120).lines
    expect(one).toEqual(['打中的都准，差在漏掉的音。', '漏了 1 个音。'])
    const mostly = readTiming(notes, take((index) => (index === 0 ? 10 : null)), 120).lines
    expect(mostly[0]).toBe('漏了 7 个音。')
  })

  it('calls out when off-beats are noticeably weaker than on-beats', () => {
    const eighthNotes = generatePulse('eighth', 1).notes
    const judgements: Judgement[] = eighthNotes.map((note) => {
      const on = Math.abs(note.beat - Math.round(note.beat)) < 1e-3
      return { noteId: note.id, pitch: note.pitch, result: 'hit', offsetMs: on ? 5 : 140 }
    })
    const readout = readTiming(eighthNotes, judgements, 100)
    expect(readout.breakdown?.onBeat.perfects).toBe(4)
    expect(readout.breakdown?.offBeat.perfects).toBe(0)
    expect(readout.lines.some((line) => line.includes('反拍比正拍弱'))).toBe(true)
  })
})

describe('offbeat and polyrhythm drills', () => {
  it('generates valid MusicXML for every offbeat pattern with off-beat notes', () => {
    for (const spec of OFFBEAT_PATTERNS) {
      const built = generateOffbeat(spec.id, 3)
      const parsed = parseMusicXml(built.xml)
      expect(parsed.notes.length).toBe(built.notes.length)
      expect(built.notes.some((note) => Math.abs(note.beat - Math.round(note.beat)) > 1e-3)).toBe(true)
      expect(built.notes.some((note) => note.hand === 'L')).toBe(spec.twoHands)
    }
  })

  it('generates valid MusicXML and exact beat positions for 3:2, 2:3, and 4:3 polyrhythms', () => {
    for (const spec of POLYRHYTHM_PATTERNS) {
      const built = generatePolyrhythm(spec.id, 2)
      const parsed = parseMusicXml(built.xml)
      expect(parsed.notes.length).toBe(built.notes.length)
      expect(built.notes.some((note) => note.hand === 'R')).toBe(true)
      expect(built.notes.some((note) => note.hand === 'L')).toBe(true)
    }

    const slow3v2 = generatePolyrhythm('3v2-slow', 1)
    const rhSlow = slow3v2.notes.filter((note) => note.hand === 'R').map((note) => Number(note.beat.toFixed(3)))
    const lhSlow = slow3v2.notes.filter((note) => note.hand === 'L').map((note) => Number(note.beat.toFixed(3)))
    expect(rhSlow).toEqual([0, 0.667, 1.333])
    expect(lhSlow).toEqual([0, 1])

    const fast4v3 = generatePolyrhythm('4v3', 1)
    const rhFirstBeat = fast4v3.notes.filter((note) => note.hand === 'R' && note.beat < 1).map((note) => note.beat)
    const lhFirstBeat = fast4v3.notes.filter((note) => note.hand === 'L' && note.beat < 1).map((note) => Number(note.beat.toFixed(3)))
    expect(rhFirstBeat).toEqual([0, 0.25, 0.5, 0.75])
    expect(lhFirstBeat).toEqual([0, 0.333, 0.667])
  })

  it('scores a two-hand 3:2 polyrhythm with arbitrary keys above and below middle C', () => {
    const built = generatePolyrhythm('3v2-slow', 1)
    const bpm = 60
    const played = built.notes.map((note) => ({
      pitch: note.hand === 'R' ? 67 : 52,
      timeMs: note.beat * (60_000 / bpm),
    }))
    const report = scoreRhythm(built.notes, played, bpm, 'hands')
    expect(report.hits).toBe(built.notes.length)
    expect(report.perfects).toBe(built.notes.length)
    expect(report.beatBreakdown?.offBeat.expected).toBe(2)
  })
})
