import { describe, expect, it } from 'vitest'
import { ledgerLines, letterStep, lineFor, spellLetter } from './ghostLine'

// Treble clef: E4 sits on the bottom line (1), G4 on line 2, F5 on the top line (5).
const E4 = { line: 1, pitch: 64, letter: 2 }

describe('ghost line', () => {
  it('keeps an altered spelling in its own octave', () => {
    expect(letterStep(59, 0)).toBe(letterStep(60, 0))
    expect(letterStep(60, 6)).toBe(letterStep(59, 6))
  })

  it('reads black keys as sharps, or as flats in a flat key', () => {
    expect(spellLetter(61, 0)).toBe(0)
    expect(spellLetter(61, -3)).toBe(1)
    expect(spellLetter(70, 2)).toBe(5)
    expect(spellLetter(70, -1)).toBe(6)
    expect(spellLetter(65, -1)).toBe(3)
  })

  it('places a played key by letter steps from the drawn note', () => {
    expect(lineFor(E4, 67, 0)).toBe(2)
    expect(lineFor(E4, 77, 0)).toBe(5)
    expect(lineFor(E4, 60, 0)).toBe(0)
    // An octave slip lands three and a half lines away.
    expect(lineFor(E4, 52, 0)).toBe(-2.5)
  })

  it('measures from a flat the score printed', () => {
    // B flat 4 printed on the middle line; a slip to A4 is half a line lower.
    expect(lineFor({ line: 3, pitch: 70, letter: 6 }, 69, -1)).toBe(2.5)
    expect(lineFor({ line: 3, pitch: 70, letter: 6 }, 68, -1)).toBe(2.5)
  })

  it('adds ledger lines only outside the staff', () => {
    expect(ledgerLines(3)).toEqual([])
    expect(ledgerLines(5.5)).toEqual([])
    expect(ledgerLines(0)).toEqual([0])
    expect(ledgerLines(-1.5)).toEqual([0, -1])
    expect(ledgerLines(7)).toEqual([6, 7])
  })
})
