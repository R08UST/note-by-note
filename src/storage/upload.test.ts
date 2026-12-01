import { describe, expect, it } from 'vitest'
import { settled } from './upload'

describe('settled', () => {
  it('lets stored and refused takes leave the outbox, keeps the rest for a retry', () => {
    expect(settled(204)).toBe(true)
    expect(settled(400)).toBe(true)
    expect(settled(413)).toBe(true)
    expect(settled(null)).toBe(false)
    expect(settled(429)).toBe(false)
    expect(settled(502)).toBe(false)
    expect(settled(507)).toBe(false)
  })
})
