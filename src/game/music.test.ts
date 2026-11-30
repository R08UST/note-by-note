import { describe, expect, it } from 'vitest'
import type { PerformedNote } from '../audio/performance'
import { OWN_HAND_GAIN, songNotes } from './music'

const note = (hand: 'L' | 'R', beat: number): PerformedNote => ({ pitch: 60, beat, duration: 1, hand, velocity: 0.8, midi: 80, gate: 1 })
const piece = [note('R', 0), note('L', 0), note('R', 1)]

describe('songNotes', () => {
  it('plays the whole piece in full, with the played hand softer', () => {
    const song = songNotes(piece, 'R', 'full')
    expect(song).toHaveLength(3)
    expect(song[0]?.velocity).toBeCloseTo(0.8 * OWN_HAND_GAIN)
    expect(song[1]?.velocity).toBe(0.8)
  })

  it('plays only the other hand in other', () => {
    expect(songNotes(piece, 'R', 'other').map((item) => item.hand)).toEqual(['L'])
    expect(songNotes(piece, 'both', 'other')).toEqual([])
  })

  it('plays every note softer in full with both hands', () => {
    expect(songNotes(piece, 'both', 'full').every((item) => item.velocity < 0.8)).toBe(true)
  })

  it('plays nothing when off', () => {
    expect(songNotes(piece, 'L', 'off')).toEqual([])
  })
})
