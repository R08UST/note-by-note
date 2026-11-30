import { describe, expect, it } from 'vitest'
import type { Judgement } from '../judge/types'
import { gradeOf, tally } from './tally'

const hit = (offsetMs: number): Judgement => ({ noteId: 'n', pitch: 60, result: 'hit', offsetMs })
const miss: Judgement = { noteId: 'n', pitch: 60, result: 'miss' }

describe('gradeOf', () => {
  it('grades a hit by how far it is from the beat', () => {
    expect(gradeOf(hit(-30), 40)).toBe('perfect')
    expect(gradeOf(hit(70), 40)).toBe('great')
    expect(gradeOf(hit(-120), 40)).toBe('good')
  })

  it('ignores a stray key with no note near it', () => {
    expect(gradeOf({ pitch: 61, result: 'extra' }, 40)).toBeNull()
  })
})

describe('tally', () => {
  it('gives an S and a full combo for a clean run', () => {
    const result = tally([hit(0), hit(5), hit(-5)], 40, 3)
    expect(result.rank).toBe('S')
    expect(result.combo).toBe(3)
    expect(result.maxCombo).toBe(3)
    expect(result.score).toBe(306 + 312 + 318)
  })

  it('breaks the combo on a miss but keeps the best one', () => {
    const result = tally([hit(0), hit(0), miss, hit(0)], 40, 4)
    expect(result.combo).toBe(1)
    expect(result.maxCombo).toBe(2)
    expect(result.counts.miss).toBe(1)
    expect(result.accuracy).toBeCloseTo(0.75)
    expect(result.rank).toBe('B')
  })

  it('does not break the combo on a stray key', () => {
    expect(tally([hit(0), { pitch: 61, result: 'extra' }, hit(0)], 40, 2).combo).toBe(2)
  })
})
