import { describe, expect, it } from 'vitest'
import { metronomeStepSound, stepsPerBeatFor } from './metronome'

describe('metronome click modes', () => {
  it('picks the right ticks per beat for each mode', () => {
    expect(stepsPerBeatFor('quarter')).toBe(1)
    expect(stepsPerBeatFor('eighth')).toBe(2)
    expect(stepsPerBeatFor('sixteenth')).toBe(4)
    expect(stepsPerBeatFor('offbeat')).toBe(2)
  })

  it('adds softer subdivision clicks in eighth and sixteenth modes', () => {
    expect(metronomeStepSound(0, 'eighth', true, false)).toBe('accent')
    expect(metronomeStepSound(0, 'eighth', false, false)).toBe('beat')
    expect(metronomeStepSound(1, 'eighth', false, false)).toBe('half')

    expect([0, 1, 2, 3].map((step) => metronomeStepSound(step, 'sixteenth', false, false))).toEqual([
      'beat',
      'sub',
      'half',
      'sub',
    ])
  })

  it('keeps off-beat mode on the beat during count-in, then clicks only on the &', () => {
    expect(metronomeStepSound(0, 'offbeat', true, true)).toBe('accent')
    expect(metronomeStepSound(0, 'offbeat', false, true)).toBe('beat')
    expect(metronomeStepSound(1, 'offbeat', false, true)).toBeNull()

    expect(metronomeStepSound(0, 'offbeat', true, false)).toBeNull()
    expect(metronomeStepSound(0, 'offbeat', false, false)).toBeNull()
    expect(metronomeStepSound(1, 'offbeat', false, false)).toBe('beat')
  })
})
