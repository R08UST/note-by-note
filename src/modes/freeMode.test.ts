import { describe, expect, it } from 'vitest'
import type { ScoreNote } from '../judge/types'
import { FreeMode } from './freeMode'

function note(partial: Partial<ScoreNote> & Pick<ScoreNote, 'id' | 'pitch' | 'beat'>): ScoreNote {
  return { duration: 1, hand: 'R', measure: 1, ...partial }
}

const on = (pitch: number, timeMs: number) => ({ pitch, velocity: 84, timeMs, type: 'on' as const })

describe('FreeMode', () => {
  it('advances across written notes and records real event timestamps', () => {
    const mode = new FreeMode([
      note({ id: 'a', pitch: 60, beat: 0 }),
      note({ id: 'b', pitch: 62, beat: 1 }),
      note({ id: 'c', pitch: 64, beat: 2 }),
    ])
    expect(mode.push(on(60, 1000))[0]).toMatchObject({ noteId: 'a', result: 'hit' })
    expect(mode.push(on(62, 1600))[0]).toMatchObject({ noteId: 'b', result: 'hit' })
    expect(mode.push(on(64, 2200))[0]).toMatchObject({ noteId: 'c', result: 'hit' })
    expect(mode.done()).toBe(true)
    expect(mode.hitTimes.get('a')).toBe(1000)
    expect(mode.hitTimes.get('b')).toBe(1600)
    expect(mode.hitTimes.get('c')).toBe(2200)
  })

  it('does not block when one chord tone is missed and the player moves to the next beat', () => {
    const mode = new FreeMode([
      note({ id: 'c', pitch: 60, beat: 0 }),
      note({ id: 'e', pitch: 64, beat: 0 }),
      note({ id: 'g', pitch: 67, beat: 1 }),
    ])
    expect(mode.push(on(60, 0))).toEqual([{ noteId: 'c', pitch: 60, result: 'hit' }])
    expect(mode.cursorBeat()).toBe(0)
    // After 500 ms the player plays the next beat (G4), skipping the missing E4.
    const next = mode.push(on(67, 500))
    expect(next).toEqual([
      { noteId: 'e', pitch: 64, result: 'miss' },
      { noteId: 'g', pitch: 67, result: 'hit' },
    ])
    expect(mode.done()).toBe(true)
    expect(mode.hitTimes.has('e')).toBe(false)
    expect(mode.hitTimes.get('g')).toBe(500)
  })

  it('keeps waiting on the chord during a short fat-finger inside the chord settle window', () => {
    const mode = new FreeMode([
      note({ id: 'c', pitch: 60, beat: 0 }),
      note({ id: 'e', pitch: 64, beat: 0 }),
      note({ id: 'd', pitch: 62, beat: 1 }),
    ])
    mode.push(on(60, 100))
    // 25 ms later, accidentally brushes D4 while still landing the chord.
    expect(mode.push(on(62, 125))).toEqual([{ pitch: 62, result: 'wrong', measure: 1 }])
    expect(mode.cursorBeat()).toBe(0)
    // Landing E4 completes the chord cleanly.
    expect(mode.push(on(64, 140))).toEqual([{ noteId: 'e', pitch: 64, result: 'hit' }])
    expect(mode.cursorBeat()).toBe(1)
  })

  it('advances past a skipped note without stalling when the next beat is played', () => {
    const mode = new FreeMode([
      note({ id: 'a', pitch: 60, beat: 0 }),
      note({ id: 'b', pitch: 62, beat: 1 }),
      note({ id: 'c', pitch: 64, beat: 2 }),
      note({ id: 'd', pitch: 65, beat: 3 }),
    ])
    mode.push(on(60, 0))
    // Player skips D4 and continues straight onto E4 at beat 2.
    const res = mode.push(on(64, 1000))
    expect(res).toEqual([
      { noteId: 'b', pitch: 62, result: 'miss' },
      { noteId: 'c', pitch: 64, result: 'hit' },
    ])
    expect(mode.cursorBeat()).toBe(3)
    expect(mode.push(on(65, 1500))).toEqual([{ noteId: 'd', pitch: 65, result: 'hit' }])
    expect(mode.done()).toBe(true)
  })

  it('recovers across multiple skipped beats after a wrong attempt', () => {
    const mode = new FreeMode([
      note({ id: 'a', pitch: 60, beat: 0 }),
      note({ id: 'b', pitch: 62, beat: 1 }),
      note({ id: 'c', pitch: 64, beat: 2 }),
      note({ id: 'd', pitch: 67, beat: 3 }),
    ])
    mode.push(on(60, 0))
    // Hits a wrong pitch instead of beat 1, then resumes cleanly on beat 3.
    expect(mode.push(on(61, 500))).toEqual([{ pitch: 61, result: 'wrong', measure: 1 }])
    const recovered = mode.push(on(67, 1500))
    expect(recovered).toEqual([
      { noteId: 'b', pitch: 62, result: 'miss' },
      { noteId: 'c', pitch: 64, result: 'miss' },
      { noteId: 'd', pitch: 67, result: 'hit' },
    ])
    expect(mode.done()).toBe(true)
  })

  it('distinguishes a same-pitch next beat from a chord bounce', () => {
    const mode = new FreeMode([
      note({ id: 'c0', pitch: 60, beat: 0 }),
      note({ id: 'e0', pitch: 64, beat: 0 }),
      note({ id: 'c1', pitch: 60, beat: 1 }),
      note({ id: 'g1', pitch: 67, beat: 1 }),
    ])
    mode.push(on(60, 0))
    // Immediate bounce (< 80 ms) is ignored.
    expect(mode.push(on(60, 30))).toEqual([])
    expect(mode.cursorBeat()).toBe(0)
    // Playing C4 again 500 ms later advances to beat 1 and marks the skipped E4 missed.
    expect(mode.push(on(60, 500))).toEqual([
      { noteId: 'e0', pitch: 64, result: 'miss' },
      { noteId: 'c1', pitch: 60, result: 'hit' },
    ])
    expect(mode.cursorBeat()).toBe(1)
  })

  it('keeps optional grace and ornament marks non-blocking', () => {
    const mode = new FreeMode([
      note({ id: 'g0', pitch: 59, beat: 0.9, optional: true, fromGrace: true, anchorBeat: 1 }),
      note({ id: 'a', pitch: 60, beat: 1 }),
      note({ id: 'b', pitch: 62, beat: 2 }),
    ])
    // Cursor starts on the grace note, and skipping it lands straight on the written note with no miss.
    expect(mode.cursorBeat()).toBe(1)
    expect(mode.currentNotes().map((item) => item.id)).toEqual(['g0'])
    expect(mode.push(on(60, 500))).toEqual([{ noteId: 'a', pitch: 60, result: 'hit' }])
    expect(mode.cursorBeat()).toBe(2)
    expect(mode.judgements.some((item) => item.result === 'miss')).toBe(false)
  })

  it('handles Chopin-style two-16th grace notes played before the beat without consuming the main note', () => {
    // Measure 5 of Chopin Waltz in A minor: grace E5 + F5 decorating main E5 + LH C3, then D#5, then E5.
    const mode = new FreeMode([
      note({ id: 'g0', pitch: 76, beat: 0.85, hand: 'R', optional: true, fromGrace: true, anchorBeat: 1 }),
      note({ id: 'g1', pitch: 77, beat: 0.92, hand: 'R', optional: true, fromGrace: true, anchorBeat: 1 }),
      note({ id: 'rh', pitch: 76, beat: 1, hand: 'R' }),
      note({ id: 'lh', pitch: 48, beat: 1, hand: 'L' }),
      note({ id: 'ds', pitch: 75, beat: 1.5, hand: 'R' }),
      note({ id: 'e2', pitch: 76, beat: 2, hand: 'R' }),
    ])
    expect(mode.currentNotes().map((item) => item.id)).toEqual(['g0'])
    expect(mode.push(on(76, 400))).toEqual([{ noteId: 'g0', pitch: 76, result: 'hit' }])
    expect(mode.currentNotes().map((item) => item.id)).toEqual(['g1'])
    expect(mode.push(on(77, 460))).toEqual([{ noteId: 'g1', pitch: 77, result: 'hit' }])
    expect(mode.currentNotes().map((item) => item.id).sort()).toEqual(['lh', 'rh'])
    expect(mode.push(on(48, 520))).toEqual([{ noteId: 'lh', pitch: 48, result: 'hit' }])
    expect(mode.push(on(76, 525))).toEqual([{ noteId: 'rh', pitch: 76, result: 'hit' }])
    expect(mode.push(on(75, 775))).toEqual([{ noteId: 'ds', pitch: 75, result: 'hit' }])
    expect(mode.push(on(76, 1025))).toEqual([{ noteId: 'e2', pitch: 76, result: 'hit' }])
    expect(mode.done()).toBe(true)
    expect(mode.judgements.every((item) => item.result === 'hit')).toBe(true)
    // Grace strikes are excluded from tempo timestamps; written notes keep exact timestamps.
    expect(mode.hitTimes.has('g0')).toBe(false)
    expect(mode.hitTimes.has('g1')).toBe(false)
    expect(mode.hitTimes.get('lh')).toBe(520)
    expect(mode.hitTimes.get('rh')).toBe(525)
  })

  it('handles on-the-beat Chopin grace notes when the left hand lands with the first grace', () => {
    const mode = new FreeMode([
      note({ id: 'g0', pitch: 76, beat: 0.85, hand: 'R', optional: true, fromGrace: true, anchorBeat: 1 }),
      note({ id: 'g1', pitch: 77, beat: 0.92, hand: 'R', optional: true, fromGrace: true, anchorBeat: 1 }),
      note({ id: 'rh', pitch: 76, beat: 1, hand: 'R' }),
      note({ id: 'lh', pitch: 48, beat: 1, hand: 'L' }),
      note({ id: 'ds', pitch: 75, beat: 1.5, hand: 'R' }),
    ])
    // LH C3 lands first right on the beat; cursor stays on the RH grace notes.
    expect(mode.push(on(48, 500))).toEqual([{ noteId: 'lh', pitch: 48, result: 'hit' }])
    expect(mode.currentNotes().map((item) => item.id)).toEqual(['g0'])
    expect(mode.push(on(76, 505))).toEqual([{ noteId: 'g0', pitch: 76, result: 'hit' }])
    expect(mode.push(on(77, 565))).toEqual([{ noteId: 'g1', pitch: 77, result: 'hit' }])
    expect(mode.push(on(76, 625))).toEqual([{ noteId: 'rh', pitch: 76, result: 'hit' }])
    expect(mode.cursorBeat()).toBe(1.5)
    expect(mode.push(on(75, 850))).toEqual([{ noteId: 'ds', pitch: 75, result: 'hit' }])
    expect(mode.done()).toBe(true)
    expect(mode.judgements.every((item) => item.result === 'hit')).toBe(true)
  })

  it('drops timestamps when retreating to replay an attack', () => {
    const mode = new FreeMode([
      note({ id: 'a', pitch: 60, beat: 0 }),
      note({ id: 'b', pitch: 62, beat: 1 }),
    ])
    mode.push(on(60, 100))
    mode.retreat()
    expect(mode.cursorBeat()).toBe(0)
    expect(mode.hitTimes.has('a')).toBe(false)
    mode.push(on(60, 900))
    expect(mode.hitTimes.get('a')).toBe(900)
  })
})

describe('FreeMode resync', () => {
  it('catches up after a dropped run of sixteenths instead of calling every later key wrong', () => {
    // A rising sixteenth run C D E F G A B C. The player drops E, F, and G.
    const pitches = [60, 62, 64, 65, 67, 69, 71, 72]
    const mode = new FreeMode(pitches.map((pitch, i) => note({ id: `s${i}`, pitch, beat: i * 0.25, duration: 0.25 })))
    for (const [i, pitch] of [60, 62, 69, 71, 72].entries()) mode.push(on(pitch, i * 150))
    const results = mode.judgements.map((j) => `${j.result}:${j.noteId}`)
    expect(results.filter((r) => r.startsWith('wrong'))).toEqual([])
    expect(results.filter((r) => r.startsWith('miss')).sort()).toEqual(['miss:s2', 'miss:s3', 'miss:s4'])
    expect(mode.hitTimes.get('s5')).toBe(300)
    expect(mode.done()).toBe(true)
  })

  it('does not jump to a repeated phrase bars ahead after a late bass note', () => {
    // Chopin B.150 bars 44 and 48: the same 3/4 bar returns four bars later, waltz chords in between.
    const bar = (m: number, shift: number) => {
      const b = (m - 1) * 3
      return [
        note({ id: `${m}b`, pitch: 43 + shift, beat: b, hand: 'L', measure: m }),
        note({ id: `${m}m`, pitch: 71 + shift, beat: b, measure: m }),
        note({ id: `${m}n`, pitch: 72 + shift, beat: b + 0.5, measure: m }),
        ...[1, 2].flatMap((k) => [55, 59, 65].map((p) => note({ id: `${m}c${k}${p}`, pitch: p + shift, beat: b + k, hand: 'L', measure: m }))),
      ]
    }
    const mode = new FreeMode([...bar(1, 0), ...bar(2, 3), ...bar(3, 5), ...bar(4, 7), ...bar(5, 0)])
    mode.push(on(72, 0)) // slips onto the eighth, skipping the downbeat
    mode.push(on(43, 20)) // plays the bass late
    mode.push(on(72, 200)) // repeats the eighth
    expect(mode.cursorBeat()).toBeLessThanOrEqual(4)
  })

  it('credits a chord tone that lands just after a slip pushed the cursor past its chord', () => {
    const mode = new FreeMode([
      note({ id: 'bass', pitch: 43, beat: 0, hand: 'L' }),
      note({ id: 'top', pitch: 71, beat: 0 }),
      note({ id: 'eighth', pitch: 72, beat: 0.5 }),
      note({ id: 'next', pitch: 74, beat: 1 }),
    ])
    mode.push(on(72, 0)) // the right hand slips a semitone, onto the next written note
    expect(mode.push(on(43, 8))).toEqual([{ noteId: 'bass', pitch: 43, result: 'hit' }])
    expect(mode.judgements.filter((j) => j.result === 'miss').map((j) => j.noteId)).toEqual(['top'])
  })

  it('catches up after the player skips several bars', () => {
    const mode = new FreeMode(Array.from({ length: 40 }, (_, i) => note({ id: `s${i}`, pitch: 40 + i, beat: i * 0.5 })))
    for (const i of [0, 1, 2, 3, 24, 25, 26, 27, 28]) mode.push(on(40 + i, i * 100))
    expect(mode.judgements.filter((j) => j.result === 'wrong')).toEqual([])
    expect(mode.cursorBeat()).toBe(14.5)
  })

  it('still flags a lone wrong key followed by the right note', () => {
    const mode = new FreeMode([60, 62, 64, 65].map((pitch, i) => note({ id: `s${i}`, pitch, beat: i * 0.25 })))
    mode.push(on(60, 0))
    mode.push(on(61, 150))
    mode.push(on(62, 300))
    expect(mode.judgements.map((j) => j.result)).toEqual(['hit', 'wrong', 'hit'])
  })
})
