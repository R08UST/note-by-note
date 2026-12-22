import { describe, expect, it } from 'vitest'
import type { ScoreNote } from '../judge/types'
import { markNotes } from './marks'
import { STALL_HINT_AFTER_WRONG_MS, STALL_HINT_MS, WaitMode, stallHintDelayMs } from './waitMode'

function note(partial: Partial<ScoreNote> & Pick<ScoreNote, 'id' | 'pitch' | 'beat'>): ScoreNote {
  return { duration: 1, hand: 'R', measure: 1, ...partial }
}

const on = (pitch: number) => ({ pitch, velocity: 80, timeMs: 0, type: 'on' as const })

describe('WaitMode', () => {
  it('holds until every note of the current beat is played', () => {
    const mode = new WaitMode([
      note({ id: 'c', pitch: 60, beat: 0 }),
      note({ id: 'e', pitch: 64, beat: 0 }),
      note({ id: 'g', pitch: 67, beat: 1 }),
    ])
    expect(mode.cursorBeat()).toBe(0)
    expect(mode.push(on(64))[0]).toMatchObject({ noteId: 'e', result: 'hit' })
    expect(mode.cursorBeat()).toBe(0)
    expect(mode.currentNotes().map((item) => item.id)).toEqual(['c'])
    expect(mode.push(on(60))[0]).toMatchObject({ noteId: 'c', result: 'hit' })
    expect(mode.cursorBeat()).toBe(1)
    expect(mode.done()).toBe(false)
  })

  it('flags a wrong pitch and does not advance or consume the written note', () => {
    const mode = new WaitMode([note({ id: 'c', pitch: 60, beat: 0 })])
    expect(mode.push(on(62))[0]).toEqual({ pitch: 62, result: 'wrong', measure: 1, wantedId: 'c' })
    expect(mode.cursorBeat()).toBe(0)
    expect(mode.push(on(60))[0]).toMatchObject({ noteId: 'c', result: 'hit' })
    expect(mode.done()).toBe(true)
  })

  it('accepts chord tones in any order', () => {
    const mode = new WaitMode([
      note({ id: 'c', pitch: 60, beat: 2 }),
      note({ id: 'e', pitch: 64, beat: 2 }),
      note({ id: 'g', pitch: 67, beat: 2 }),
    ])
    mode.push(on(67))
    mode.push(on(60))
    mode.push(on(64))
    expect(mode.done()).toBe(true)
  })

  it('does not undo a chord when a tone the player already struck is pressed again', () => {
    const mode = new WaitMode(
      [
        note({ id: 'c', pitch: 60, beat: 0 }),
        note({ id: 'e', pitch: 64, beat: 0 }),
        note({ id: 'g', pitch: 67, beat: 1 }),
      ],
      { resetOnError: true },
    )
    // One hand lands the C first, so the cursor waits on the same chord for the E.
    expect(mode.push(on(60))[0]).toMatchObject({ noteId: 'c', result: 'hit' })
    // Both hands then strike the chord: the C is a tone already played, not a slip,
    // so it must not drop the hit or rewind the measure.
    expect(mode.push(on(60))).toEqual([])
    expect(mode.cursorBeat()).toBe(0)
    expect(mode.currentNotes().map((item) => item.id)).toEqual(['e'])
    expect(mode.push(on(64))[0]).toMatchObject({ result: 'hit' })
    expect(mode.cursorBeat()).toBe(1)
  })

  it('ignores the repeated tone that arrives after the chord has completed', () => {
    const mode = new WaitMode(
      [
        note({ id: 'c', pitch: 60, beat: 0 }),
        note({ id: 'e', pitch: 64, beat: 0 }),
        note({ id: 'g', pitch: 67, beat: 1 }),
      ],
      { resetOnError: true },
    )
    mode.push(on(64))
    mode.push(on(60))
    expect(mode.cursorBeat()).toBe(1)
    // The line has left the chord, so the same C pressed again is the chord tone
    // still held down, not a wrong note that sends the line back a measure.
    expect(mode.push(on(60))).toEqual([])
    expect(mode.cursorBeat()).toBe(1)
  })

  it('calls notes after the piece extra', () => {
    const mode = new WaitMode([note({ id: 'c', pitch: 60, beat: 0 })])
    mode.push(on(60))
    expect(mode.push(on(60))[0].result).toBe('extra')
  })

  it('rewinds to the measure start on a wrong pitch when resetOnError is on', () => {
    const mode = new WaitMode(
      [
        note({ id: 'a', pitch: 60, beat: 0, measure: 1 }),
        note({ id: 'b', pitch: 62, beat: 1, measure: 1 }),
        note({ id: 'c', pitch: 64, beat: 2, measure: 1 }),
        note({ id: 'd', pitch: 65, beat: 4, measure: 2 }),
      ],
      { resetOnError: true },
    )
    expect(mode.push(on(60))[0]).toMatchObject({ noteId: 'a', result: 'hit' })
    expect(mode.push(on(62))[0]).toMatchObject({ noteId: 'b', result: 'hit' })
    expect(mode.cursorBeat()).toBe(2)
    // A wrong pitch rewinds to the first note of the measure and drops the hits.
    expect(mode.push(on(70))[0]).toEqual({ pitch: 70, result: 'wrong', measure: 1, wantedId: 'c' })
    expect(mode.cursorBeat()).toBe(0)
    expect(mode.consumeReset().sort()).toEqual(['a', 'b'])
    expect(mode.judgements.filter((item) => item.result === 'hit').length).toBe(0)
    // Replaying the measure is now required again.
    expect(mode.currentNotes().map((item) => item.id)).toEqual(['a'])
  })

  it('does not rewind across a measure boundary', () => {
    const mode = new WaitMode(
      [
        note({ id: 'a', pitch: 60, beat: 0, measure: 1 }),
        note({ id: 'd', pitch: 65, beat: 4, measure: 2 }),
        note({ id: 'e', pitch: 67, beat: 5, measure: 2 }),
      ],
      { resetOnError: true },
    )
    mode.push(on(60))
    mode.push(on(65))
    expect(mode.cursorBeat()).toBe(5)
    mode.push(on(70))
    // Measure 2's own start (beat 4) is where it rewinds to, not measure 1.
    expect(mode.cursorBeat()).toBe(4)
  })

  it('keeps the old behavior when resetOnError is off', () => {
    const mode = new WaitMode([
      note({ id: 'a', pitch: 60, beat: 0, measure: 1 }),
      note({ id: 'b', pitch: 62, beat: 1, measure: 1 }),
    ])
    mode.push(on(60))
    expect(mode.cursorBeat()).toBe(1)
    mode.push(on(70))
    expect(mode.cursorBeat()).toBe(1)
    expect(mode.consumeReset()).toEqual([])
  })
})

describe('WaitMode with one wrong key in a chord', () => {
  const at = (pitch: number, timeMs: number) => ({ ...on(pitch), timeMs })
  const bar = [
    note({ id: 'bass', pitch: 45, beat: 0, hand: 'L' }),
    note({ id: 'c1', pitch: 52, beat: 1, hand: 'L' }),
    note({ id: 'c2', pitch: 57, beat: 1, hand: 'L' }),
    note({ id: 'c3', pitch: 60, beat: 1, hand: 'L' }),
  ]

  it('counts one slip and does not judge the rest of the press against the bar start', () => {
    const mode = new WaitMode(bar, { resetOnError: true })
    mode.push(at(45, 0))
    expect(mode.push(at(59, 1000))[0]).toMatchObject({ result: 'wrong', wantedId: 'c3' })
    expect(mode.push(at(52, 1010))).toEqual([])
    expect(mode.push(at(57, 1060))).toEqual([])
    expect(mode.cursorBeat()).toBe(0)
    expect(mode.judgements.filter((item) => item.result === 'wrong')).toHaveLength(1)
    // The next press is judged as usual.
    expect(mode.push(at(52, 1500))[0]).toMatchObject({ result: 'wrong' })
  })

  it('keeps the right keys when the slip is on the first attack of the bar', () => {
    const mode = new WaitMode(bar.slice(1), { resetOnError: true })
    mode.push(at(52, 0))
    expect(mode.push(at(59, 10))[0]).toMatchObject({ result: 'wrong' })
    expect(mode.push(at(57, 20))[0]).toMatchObject({ result: 'hit' })
    expect(mode.currentNotes().map((item) => item.id)).toEqual(['c3'])
    expect(mode.push(at(60, 900))[0]).toMatchObject({ result: 'hit' })
    expect(mode.done()).toBe(true)
  })

  it('names no wanted note for a key far from everything it waits for', () => {
    const mode = new WaitMode(bar)
    expect(mode.push(at(80, 0))[0]).toEqual({ pitch: 80, result: 'wrong', measure: 1 })
  })

  it('remembers which attack was reached by starting the bar over', () => {
    const mode = new WaitMode(bar, { resetOnError: true })
    mode.push(at(45, 0))
    expect([...mode.restarted]).toEqual([])
    mode.push(at(59, 1000))
    expect([...mode.restarted]).toEqual(['bass'])
  })
})

describe('WaitMode with printed marks', () => {
  const base = { duration: 1, hand: 'R' as const, measure: 1 }
  const written = { ...base, id: 'w', pitch: 60, beat: 0 }
  const ornament = { ...base, id: 'w~m0', pitch: 62, beat: 0, optional: true }

  it('does not wait for an optional strike', () => {
    const engine = new WaitMode([written, ornament])
    expect(engine.push({ pitch: 60, velocity: 90, timeMs: 0, type: 'on' })[0]).toMatchObject({ result: 'hit' })
    expect(engine.done()).toBe(true)
  })

  it('accepts the optional strike as a hit when the player does play it', () => {
    const engine = new WaitMode([written, ornament])
    expect(engine.push({ pitch: 62, velocity: 90, timeMs: 0, type: 'on' })[0]).toMatchObject({
      noteId: 'w~m0',
      result: 'hit',
    })
    expect(engine.done()).toBe(false)
    expect(engine.push({ pitch: 60, velocity: 90, timeMs: 10, type: 'on' })[0]).toMatchObject({ result: 'hit' })
    expect(engine.done()).toBe(true)
  })
})

describe('WaitMode with a trill printed on the current note', () => {
  const base = { duration: 1, hand: 'R' as const, measure: 1 }
  // C4, the trilled D4 with its alternations sitting inside the next beat, then E4.
  const score = [
    { ...base, id: 'c', pitch: 60, beat: 0 },
    { ...base, id: 'd', pitch: 62, beat: 1 },
    { ...base, id: 'd~m0', pitch: 64, beat: 1.125, optional: true },
    { ...base, id: 'd~m1', pitch: 62, beat: 1.375, optional: true },
    { ...base, id: 'e', pitch: 64, beat: 2 },
  ]

  it('accepts an alternation whose beat lands past the current attack', () => {
    const engine = new WaitMode(score)
    expect(engine.push({ pitch: 60, velocity: 90, timeMs: 0, type: 'on' })[0]).toMatchObject({ result: 'hit' })
    const trill = engine.push({ pitch: 64, velocity: 90, timeMs: 10, type: 'on' })
    expect(trill[0]).toMatchObject({ noteId: 'd~m0', result: 'hit' })
    // The cursor stays on the written D4: the alternation does not move it.
    expect(engine.cursorBeat()).toBe(1)
  })

  it('still flags a pitch that is not on the sheet', () => {
    const engine = new WaitMode(score)
    engine.push({ pitch: 60, velocity: 90, timeMs: 0, type: 'on' })
    expect(engine.push({ pitch: 66, velocity: 90, timeMs: 10, type: 'on' })[0]).toMatchObject({ result: 'wrong' })
  })

  it('never consumes the written note that follows out of turn', () => {
    const engine = new WaitMode(score)
    engine.push({ pitch: 60, velocity: 90, timeMs: 0, type: 'on' })
    // The first E4 is a printed alternation of the trill; a second one is not on
    // the sheet at that point, so it must not reach the written E4 a beat away.
    expect(engine.push({ pitch: 64, velocity: 90, timeMs: 10, type: 'on' })[0]?.noteId).toBe('d~m0')
    expect(engine.push({ pitch: 64, velocity: 90, timeMs: 20, type: 'on' })[0]?.result).not.toBe('hit')
  })
})

describe('WaitMode with grace notes', () => {
  const base = { duration: 1, hand: 'R' as const, measure: 1 }
  const score = [
    { ...base, id: 'g0', pitch: 58, beat: 0.9, optional: true, fromGrace: true, anchorBeat: 1 },
    { ...base, id: 'g1', pitch: 59, beat: 0.95, optional: true, fromGrace: true, anchorBeat: 1 },
    { ...base, id: 'n', pitch: 60, beat: 1 },
    { ...base, id: 'next', pitch: 62, beat: 2 },
  ]

  it('holds the cursor on the written note until the grace and the note are played', () => {
    const engine = new WaitMode(score)
    // The line stands on the written notehead, never on the note before it.
    expect(engine.cursorBeat()).toBe(1)
    expect(engine.currentNotes().map((note) => note.id)).toEqual(['g0'])
    engine.push(on(58))
    expect(engine.cursorBeat()).toBe(1)
    expect(engine.currentNotes().map((note) => note.id)).toEqual(['g1'])
    engine.push(on(59))
    expect(engine.cursorBeat()).toBe(1)
    expect(engine.currentNotes().map((note) => note.id)).toEqual(['n'])
    engine.push(on(60))
    expect(engine.cursorBeat()).toBe(2)
  })

  it('takes the other hand together with the grace, but keeps the order inside the hand that plays it', () => {
    const engine = new WaitMode([...score, { ...base, id: 'bass', pitch: 40, beat: 1, hand: 'L' }], { resetOnError: true })
    // The bass lands on the beat, with the first grace note still to come.
    expect(engine.push(on(40))[0]).toMatchObject({ noteId: 'bass', result: 'hit' })
    expect(engine.currentNotes().map((note) => note.id)).toEqual(['g0'])
    expect(engine.push({ ...on(60), timeMs: 500 })[0]).toMatchObject({ result: 'wrong' })
    engine.push({ ...on(58), timeMs: 1000 })
    engine.push({ ...on(59), timeMs: 1100 })
    engine.push({ ...on(60), timeMs: 1200 })
    expect(engine.cursorBeat()).toBe(2)
  })

  it('drops an early bass again when the bar goes back', () => {
    const engine = new WaitMode([...score, { ...base, id: 'bass', pitch: 40, beat: 1, hand: 'L' }], { resetOnError: true })
    engine.push(on(58))
    engine.push(on(40))
    engine.push({ ...on(70), timeMs: 500 })
    expect(engine.consumeReset().sort()).toEqual(['bass', 'g0'])
    expect(engine.currentNotes().map((note) => note.id)).toEqual(['g0'])
  })

  it('does not step to the note before when the grace is skipped with the arrow key', () => {
    const engine = new WaitMode(score)
    engine.advance()
    engine.advance()
    expect(engine.cursorBeat()).toBe(1)
    expect(engine.currentNotes().map((note) => note.id)).toEqual(['n'])
  })

  it('skips an optional mark the player may leave out', () => {
    const engine = new WaitMode([
      { ...base, id: 'w', pitch: 60, beat: 0 },
      { ...base, id: 'w~m0', pitch: 62, beat: 0.5, optional: true },
      { ...base, id: 'x', pitch: 64, beat: 1 },
    ])
    expect(engine.cursorBeat()).toBe(0)
    engine.push(on(60))
    // The trill's alternation is not waited for.
    expect(engine.cursorBeat()).toBe(1)
  })
})

describe('WaitMode with a trill played past its expanded strikes', () => {
  const score = markNotes(
    [
      note({ id: 'a', pitch: 62, beat: 0, duration: 2, ornament: { kind: 'trill', upper: 64, lower: 60 } }),
      note({ id: 'b', pitch: 60, beat: 2 }),
      note({ id: 'c', pitch: 72, beat: 3, measure: 2, ornament: { kind: 'trill', upper: 74, lower: 71 } }),
    ],
    true,
  )

  it('never calls a longer trill wrong', () => {
    const engine = new WaitMode(score, { resetOnError: true })
    const results = Array.from({ length: 15 }, (_, index) => engine.push(on(index % 2 ? 64 : 62))).flat()
    expect(results.every((item) => item.result === 'hit')).toBe(true)
    expect(engine.cursorBeat()).toBe(2)
  })

  it('does not let a trill elsewhere in the piece hide a wrong key', () => {
    const engine = new WaitMode(score)
    engine.push(on(62))
    expect(engine.push(on(74))[0]).toMatchObject({ result: 'wrong' })
  })
})

describe('WaitMode with printed ornaments', () => {
  const base = { duration: 1, hand: 'R' as const, measure: 1 }

  it('accepts every alternation of a trill after the line has moved on', () => {
    // A trill's alternations are spread across the whole written note, so the line is
    // already on the next written note by the time most of them are played.
    const marked = markNotes(
      [
        { ...base, id: 't', pitch: 60, beat: 0, duration: 4, ornament: { kind: 'trill', upper: 62, lower: 58, span: 4 } },
        { ...base, id: 'end', pitch: 64, beat: 4 },
      ],
      true,
    )
    const engine = new WaitMode(marked)
    const results = [...marked]
      .sort((a, b) => a.beat - b.beat)
      .flatMap((item) => engine.push(on(item.pitch)))
    expect(results.filter((item) => item.result !== 'hit')).toEqual([])
    expect(engine.done()).toBe(true)
  })

  it('accepts a mordent lead-in played before the written note the line stands on', () => {
    const marked = markNotes(
      [
        { ...base, id: 'a', pitch: 60, beat: 0 },
        { ...base, id: 'm', pitch: 62, beat: 2, ornament: { kind: 'mordent', upper: 64, lower: 60 } },
        { ...base, id: 'z', pitch: 65, beat: 3 },
      ],
      true,
    )
    const engine = new WaitMode(marked)
    const results: ReturnType<WaitMode['push']> = []
    results.push(...engine.push(on(60)))
    // The lead-ins sit two groups before the written D4 the line already stands on.
    const leadIns = marked.filter((item) => item.id.startsWith('m~')).sort((a, b) => a.beat - b.beat)
    for (const item of leadIns) results.push(...engine.push(on(item.pitch)))
    results.push(...engine.push(on(62)))
    results.push(...engine.push(on(65)))
    expect(results.filter((item) => item.result !== 'hit')).toEqual([])
    expect(engine.done()).toBe(true)
  })

  it('still takes the written note when an optional strike shares its pitch', () => {
    const marked = markNotes(
      [
        { ...base, id: 'a', pitch: 60, beat: 0 },
        // A single-note tremolo shakes the written pitch against itself, so the same
        // pitch is also a printed mark the cursor must not take for the written note.
        { ...base, id: 't', pitch: 60, beat: 2, duration: 1, tremolo: { strokes: 1, kind: 'single' } },
      ],
      true,
    )
    const engine = new WaitMode(marked)
    engine.push(on(60))
    expect(engine.push(on(60))[0]).toMatchObject({ noteId: 't', result: 'hit' })
    expect(engine.done()).toBe(true)
  })

  it('rewinds to the first written note of a measure that opens on a mordent, never to its lead-in', () => {
    const marked = markNotes(
      [
        { ...base, id: 'm1a', pitch: 60, beat: 0, measure: 1 },
        { ...base, id: 'm1b', pitch: 62, beat: 3.5, measure: 1 },
        {
          ...base,
          id: 'm2a',
          pitch: 64,
          beat: 4,
          measure: 2,
          ornament: { kind: 'inverted-mordent', upper: 65, lower: 62 },
        },
        { ...base, id: 'm2b', pitch: 67, beat: 5, measure: 2 },
      ],
      true,
    )
    const engine = new WaitMode(marked, { resetOnError: true })
    engine.push(on(60))
    engine.push(on(62))
    expect(engine.cursorBeat()).toBe(4)
    // A wrong note on the first attack of measure 2 must keep the line on beat 4,
    // not fall back onto the mordent's 3.8 lead-in (which maps to beat 3.5 on the sheet).
    expect(engine.push(on(70))[0]).toEqual({ pitch: 70, result: 'wrong', measure: 2, wantedId: 'm2a' })
    expect(engine.cursorBeat()).toBe(4)
    expect(engine.currentNotes().map((item) => item.id)).toEqual(['m2a'])
    // Playing the lead-in and first note, then slipping on beat 5, rewinds cleanly to beat 4.
    expect(engine.push(on(65))[0]).toMatchObject({ result: 'hit' })
    expect(engine.push(on(64))[0]).toMatchObject({ noteId: 'm2a', result: 'hit' })
    expect(engine.cursorBeat()).toBe(5)
    expect(engine.push({ ...on(70), timeMs: 1000 })[0]).toEqual({ pitch: 70, result: 'wrong', measure: 2, wantedId: 'm2b' })
    expect(engine.cursorBeat()).toBe(4)
    expect(engine.currentNotes().map((item) => item.id)).toEqual(['m2a'])
    expect(engine.consumeReset()).toContain('m2a')
  })

  it('keeps the previous measure intact when the next measure opens on a turn before its last 16th', () => {
    const marked = markNotes(
      [
        { ...base, id: 'm1a', pitch: 60, beat: 0, measure: 1 },
        { ...base, id: 'm1b', pitch: 62, beat: 3.75, measure: 1 },
        {
          ...base,
          id: 'm2a',
          pitch: 64,
          beat: 4,
          measure: 2,
          ornament: { kind: 'turn', upper: 65, lower: 62 },
        },
      ],
      true,
    )
    const engine = new WaitMode(marked, { resetOnError: true })
    engine.push(on(60))
    expect(engine.cursorBeat()).toBe(3.75)
    // Measure 2's turn starts at beat 3.7, ahead of measure 1's last 16th at 3.75,
    // yet an error on beat 3.75 must still rewind all the way to beat 0 of measure 1.
    engine.push(on(70))
    expect(engine.cursorBeat()).toBe(0)
    expect(engine.currentNotes().map((item) => item.id)).toEqual(['m1a'])
  })

  it('keeps a measure-opening grace note in its own measure even after a 64th note', () => {
    const marked = markNotes(
      [
        { ...base, id: 'm1a', pitch: 60, beat: 0, measure: 1 },
        { ...base, id: 'm1b', pitch: 62, beat: 3.9375, duration: 0.0625, measure: 1 },
        { ...base, id: 'm2a', pitch: 64, beat: 4, measure: 2, graces: [61, 62, 63] },
        { ...base, id: 'm2b', pitch: 67, beat: 5, measure: 2 },
      ],
      false,
      true,
    )
    const engine = new WaitMode(marked, { resetOnError: true })
    engine.push(on(60))
    expect(engine.cursorBeat()).toBe(3.9375)
    engine.push(on(62))
    expect(engine.cursorBeat()).toBe(4)
    engine.push(on(61))
    engine.push(on(62))
    engine.push(on(63))
    engine.push(on(64))
    expect(engine.cursorBeat()).toBe(5)
    engine.push(on(70))
    expect(engine.cursorBeat()).toBe(4)
    expect(engine.currentNotes().map((item) => item.id)).toEqual(['m2a~m0'])
  })
})

describe('stall hint delay', () => {
  it('waits the full pause on a fresh attack', () => {
    expect(stallHintDelayMs([])).toBe(STALL_HINT_MS)
    expect(stallHintDelayMs([{ pitch: 60, result: 'wrong' }, { noteId: 'a', pitch: 62, result: 'hit' }])).toBe(STALL_HINT_MS)
  })

  it('hints sooner once a wrong key was tried since the last hit', () => {
    expect(stallHintDelayMs([{ noteId: 'a', pitch: 62, result: 'hit' }, { pitch: 61, result: 'wrong' }])).toBe(STALL_HINT_AFTER_WRONG_MS)
  })
})
