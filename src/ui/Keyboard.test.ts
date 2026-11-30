import { describe, expect, it } from 'vitest'
import { keyLane } from './Keyboard'

describe('keyLane', () => {
  // C3 to C4 is eight white keys.
  it('splits the row evenly between white keys', () => {
    expect(keyLane(48, 48, 60)).toEqual({ left: 0, width: 1 / 8, black: false })
    expect(keyLane(60, 48, 60)).toEqual({ left: 7 / 8, width: 1 / 8, black: false })
  })

  it('centres a black key on the edge after the white key below it', () => {
    const sharpC = keyLane(49, 48, 60)
    expect(sharpC.black).toBe(true)
    expect(sharpC.left + sharpC.width / 2).toBeCloseTo(1 / 8)
    const sharpF = keyLane(54, 48, 60)
    expect(sharpF.left + sharpF.width / 2).toBeCloseTo(4 / 8)
  })
})
