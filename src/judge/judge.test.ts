import { describe, expect, it } from 'vitest'
import { Judge, computeWindows } from './judge'
import type { PlayedEvent, ScoreNote } from './types'
import { markNotes } from '../modes/marks'

function note(partial: Partial<ScoreNote> & Pick<ScoreNote, 'id' | 'pitch' | 'beat'>): ScoreNote {
  return {
    duration: 1,
    hand: 'R',
    measure: 1,
    ...partial,
  }
}

function on(pitch: number, timeMs: number): PlayedEvent {
  return { pitch, velocity: 90, timeMs, type: 'on' }
}

describe('computeWindows', () => {
  it('keeps the beginner window when the next note is far away', () => {
    const windows = computeWindows(
      [note({ id: 'a', pitch: 60, beat: 0 }), note({ id: 'b', pitch: 62, beat: 5 })],
      { bpm: 60 },
    )
    expect(windows[0]).toMatchObject({ earlyMs: 200, lateMs: 250 })
    expect(windows[1]).toMatchObject({ earlyMs: 200, lateMs: 250 })
  })

  it('shrinks each side to 40% of the gap to the neighbouring note', () => {
    const windows = computeWindows(
      [
        note({ id: 'a', pitch: 60, beat: 0 }),
        note({ id: 'b', pitch: 62, beat: 0.5 }),
        note({ id: 'c', pitch: 64, beat: 1 }),
      ],
      { bpm: 60 },
    )
    const middle = windows.find((item) => item.note.id === 'b')
    expect(middle?.earlyMs).toBeCloseTo(200)
    expect(middle?.lateMs).toBeCloseTo(200)
    const first = windows.find((item) => item.note.id === 'a')
    expect(first?.lateMs).toBeCloseTo(200)
    expect(first?.earlyMs).toBeCloseTo(200)
  })

  it('does not let chord tones within 50ms shrink each other', () => {
    const windows = computeWindows(
      [note({ id: 'c', pitch: 60, beat: 0 }), note({ id: 'e', pitch: 64, beat: 0.04 })],
      { bpm: 60 },
    )
    expect(windows.every((item) => item.earlyMs === 200 && item.lateMs === 250)).toBe(true)
  })

  it('treats a note just past 50ms as a neighbour', () => {
    const windows = computeWindows(
      [note({ id: 'a', pitch: 60, beat: 0 }), note({ id: 'b', pitch: 64, beat: 0.06 })],
      { bpm: 60 },
    )
    const first = windows.find((item) => item.note.id === 'a')
    expect(first?.lateMs).toBeCloseTo(60)
  })
})

describe('Judge', () => {
  const c = note({ id: 'c', pitch: 60, beat: 0 })

  it('scores an early hit with a negative offset and a late hit with a positive offset', () => {
    const early = new Judge([note({ id: 'a', pitch: 60, beat: 1 })], { bpm: 60 })
    expect(early.push(on(60, 900))).toEqual([
      { noteId: 'a', pitch: 60, result: 'hit', offsetMs: -100 },
    ])

    const late = new Judge([note({ id: 'b', pitch: 67, beat: 1 })], { bpm: 60 })
    expect(late.push(on(67, 1120))[0]).toMatchObject({ result: 'hit', offsetMs: 120 })
  })

  it('marks a different pitch inside the window as wrong, and the right key can still land after it', () => {
    const judge = new Judge([c], { bpm: 60 })
    const wrong = judge.push(on(62, 10))
    expect(wrong[0]).toMatchObject({ noteId: 'c', pitch: 62, result: 'wrong' })
    expect(judge.push(on(60, 20))[0]).toMatchObject({ noteId: 'c', result: 'hit' })
    expect(judge.push(on(60, 30))[0]).toMatchObject({ result: 'extra' })
    expect(judge.advanceTo(10_000)).toEqual([])
  })

  it('costs one wrong, not the whole chord, when a slip comes before the chord tones', () => {
    const judge = new Judge(
      [note({ id: 'c', pitch: 60, beat: 0 }), note({ id: 'e', pitch: 64, beat: 0 }), note({ id: 'g', pitch: 67, beat: 0 })],
      { bpm: 60 },
    )
    for (const [pitch, time] of [[62, 0], [60, 5], [64, 10], [67, 15]]) judge.push(on(pitch, time))
    judge.advanceTo(10_000)
    expect(judge.judgements.map((item) => `${item.result}:${item.noteId ?? '-'}`)).toEqual(['wrong:c', 'hit:c', 'hit:e', 'hit:g'])
  })

  it('keeps an uncorrected slip as the note’s one wrong, with no miss after it', () => {
    const judge = new Judge([c], { bpm: 60 })
    judge.push(on(62, 10))
    expect(judge.advanceTo(10_000)).toEqual([])
    expect(judge.judgements.map((item) => item.result)).toEqual(['wrong'])
  })

  it('marks a note-on with no open window as extra, and a closed window as a miss', () => {
    const judge = new Judge([c], { bpm: 60 })
    expect(judge.advanceTo(249)).toEqual([])
    expect(judge.advanceTo(251)).toEqual([{ noteId: 'c', pitch: 60, result: 'miss' }])
    expect(judge.push(on(60, 400))).toEqual([{ pitch: 60, result: 'extra' }])
  })

  it('ignores note-off events', () => {
    const judge = new Judge([c], { bpm: 60 })
    expect(judge.push({ pitch: 60, velocity: 0, timeMs: 0, type: 'off' })).toEqual([])
  })

  it('matches a rolled chord note by note inside a 50ms spread', () => {
    const judge = new Judge(
      [note({ id: 'c', pitch: 60, beat: 0 }), note({ id: 'e', pitch: 64, beat: 0 }), note({ id: 'g', pitch: 67, beat: 0 })],
      { bpm: 60 },
    )
    expect(judge.push(on(60, 0))[0]).toMatchObject({ noteId: 'c', result: 'hit', offsetMs: 0 })
    expect(judge.push(on(64, 40))[0]).toMatchObject({ noteId: 'e', result: 'hit', offsetMs: 40 })
    expect(judge.push(on(67, 48))[0]).toMatchObject({ noteId: 'g', result: 'hit', offsetMs: 48 })
  })

  it('consumes one chord tone when a wrong pitch arrives during the chord', () => {
    const judge = new Judge(
      [note({ id: 'c', pitch: 60, beat: 0 }), note({ id: 'e', pitch: 64, beat: 0 })],
      { bpm: 60 },
    )
    expect(judge.push(on(65, 5))[0]).toMatchObject({ noteId: 'c', result: 'wrong' })
    expect(judge.push(on(64, 20))[0]).toMatchObject({ noteId: 'e', result: 'hit' })
  })

  it('matches repeated pitches in time order when the windows overlap', () => {
    const judge = new Judge(
      [note({ id: 'first', pitch: 60, beat: 0 }), note({ id: 'second', pitch: 60, beat: 0.3 })],
      { bpm: 60, neighborFraction: 1 },
    )
    expect(judge.push(on(60, 200))[0]).toMatchObject({ noteId: 'first', result: 'hit', offsetMs: 200 })
    expect(judge.push(on(60, 300))[0]).toMatchObject({ noteId: 'second', result: 'hit', offsetMs: 0 })
  })

  it('rejects a strike that falls outside the shrunk window', () => {
    const judge = new Judge(
      [note({ id: 'a', pitch: 60, beat: 0 }), note({ id: 'b', pitch: 62, beat: 0.4 })],
      { bpm: 60 },
    )
    const produced = judge.push(on(60, 180))
    expect(produced.map((item) => item.result)).toEqual(['miss', 'extra'])
  })

  it('takes latencyOffsetMs off the event time', () => {
    const judge = new Judge([c], { bpm: 60, latencyOffsetMs: 100 })
    expect(judge.push(on(60, 300))[0]).toMatchObject({ result: 'hit', offsetMs: 200 })
  })

  it('takes the latency off the clock that closes windows too, so a late last note still counts', () => {
    // The window ends 250 ms after the beat. With 140 ms of latency that is 390 ms on the raw clock.
    const judge = new Judge([c], { bpm: 60, latencyOffsetMs: 140 })
    expect(judge.advanceTo(330)).toEqual([])
    expect(judge.done()).toBe(false)
    expect(judge.push(on(60, 340)).map((item) => item.result)).toEqual(['hit'])
    expect(judge.done()).toBe(true)
    const missed = new Judge([c], { bpm: 60, latencyOffsetMs: 140 })
    expect(missed.advanceTo(400).map((item) => item.result)).toEqual(['miss'])
    expect(missed.done()).toBe(true)
  })

  it('leaves a last note open for the right key after a wrong one, until its window ends', () => {
    const judge = new Judge([c], { bpm: 60 })
    expect(judge.push(on(61, 20))[0]).toMatchObject({ result: 'wrong' })
    expect(judge.done()).toBe(false)
    expect(judge.push(on(60, 150))[0]).toMatchObject({ result: 'hit' })
    expect(judge.done()).toBe(true)
    const uncorrected = new Judge([c], { bpm: 60 })
    uncorrected.push(on(61, 20))
    expect(uncorrected.advanceTo(260)).toEqual([])
    expect(uncorrected.done()).toBe(true)
  })

  it('emits a miss and an extra when the event itself is past the window', () => {
    const judge = new Judge([c], { bpm: 60 })
    expect(judge.push(on(60, 2000)).map((item) => item.result)).toEqual(['miss', 'extra'])
  })
})

describe('short notes', () => {
  /** A run of equal notes at `bpm`, struck with a normal human amount of jitter. */
  function run(duration: number, bpm: number, sigmaMs: number) {
    const count = 32
    const notes = Array.from({ length: count }, (_, index) =>
      note({ id: `n${index}`, pitch: 60 + (index % 5), beat: index * duration, duration }),
    )
    const judge = new Judge(notes, { bpm })
    let seed = 987654321
    const normal = () => {
      const next = () => {
        seed = (seed * 1664525 + 1013904223) % 4294967296
        return (seed + 1) / 4294967297
      }
      return Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next())
    }
    const beatMs = 60_000 / bpm
    for (const item of notes) {
      const at = item.beat * beatMs + normal() * sigmaMs
      judge.push(on(item.pitch, at))
      judge.advanceTo(at)
    }
    judge.advanceTo(Number.POSITIVE_INFINITY)
    return judge.judgements.filter((item) => item.result === 'hit').length
  }

  it('still scores 32nds played with a normal amount of jitter', () => {
    // Half of a 32nd at 90 bpm is 42 ms: without a floor most of these were misses.
    expect(run(0.125, 90, 30)).toBeGreaterThanOrEqual(28)
  })

  it('scores 32nds at a slow tempo too', () => {
    expect(run(0.125, 60, 30)).toBeGreaterThanOrEqual(28)
  })

  it('leaves sixteenths and eighths untouched', () => {
    expect(run(0.25, 120, 30)).toBe(32)
    expect(run(0.5, 60, 30)).toBe(32)
  })
})

describe('optional strikes from printed marks', () => {
  const required = note({ id: 'w', pitch: 60, beat: 0 })
  const optional = note({ id: 'w~m0', pitch: 62, beat: 0, optional: true })

  it('never reports a miss when the optional strike is left out', () => {
    const judge = new Judge([required, optional], { bpm: 60 })
    expect(judge.push(on(60, 0))[0]).toMatchObject({ noteId: 'w', result: 'hit' })
    expect(judge.advanceTo(10_000)).toEqual([])
    expect(judge.done()).toBe(true)
  })

  it('scores the optional strike as a hit when it is played', () => {
    const judge = new Judge([required, optional], { bpm: 60 })
    expect(judge.push(on(62, 0))[0]).toMatchObject({ noteId: 'w~m0', result: 'hit' })
  })

  it('does not show an optional strike as the next note to play', () => {
    const judge = new Judge([required, optional], { bpm: 60 })
    expect(judge.upcoming().map((item) => item.id)).toEqual(['w'])
  })
})

describe('Judge with a trill off the expanded grid', () => {
  it('credits the trill keys instead of calling them wrong or extra', () => {
    const notes = markNotes(
      [
        note({ id: 'a', pitch: 62, beat: 0, duration: 2, ornament: { kind: 'trill', upper: 64, lower: 60 } }),
        note({ id: 'b', pitch: 60, beat: 2 }),
      ],
      true,
    )
    const judge = new Judge(notes, { bpm: 60 })
    const results = [0, 70, 140, 210, 280, 350, 420, 490, 560, 630, 700].flatMap((timeMs, index) =>
      judge.push(on(index % 2 ? 64 : 62, timeMs)),
    )
    expect(results.filter((item) => item.result !== 'hit')).toEqual([])
    expect(judge.push(on(60, 2000))[0]).toMatchObject({ noteId: 'b', result: 'hit' })
  })
})
