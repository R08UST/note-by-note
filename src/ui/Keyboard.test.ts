import { describe, expect, it } from 'vitest'
import { keyLane, whiteEdges } from './Keyboard'

describe('whiteEdges', () => {
  it('widens a range that ends on a black key, and leaves white ends alone', () => {
    expect(whiteEdges(58, 70)).toEqual({ low: 57, high: 71 })
    expect(whiteEdges(60, 72)).toEqual({ low: 60, high: 72 })
  })
})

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
