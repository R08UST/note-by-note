import { beforeEach, describe, expect, it } from 'vitest'
import { oneOf, recall, remember, wholeNumber } from './remember'

describe('remembered choices', () => {
  beforeEach(() => localStorage.clear())

  it('gives back what was stored', () => {
    remember('level', 4)
    remember('pane', 'rhythm')
    expect(recall('level', wholeNumber(1, 10))).toBe(4)
    expect(recall('pane', oneOf(['sight', 'rhythm']))).toBe('rhythm')
  })

  it('ignores a missing, broken, or out-of-range value', () => {
    expect(recall('level', wholeNumber(1, 10))).toBeNull()
    localStorage.setItem('level', '{oops')
    expect(recall('level', wholeNumber(1, 10))).toBeNull()
    remember('level', 12)
    expect(recall('level', wholeNumber(1, 10))).toBeNull()
    remember('pane', 'gone')
    expect(recall('pane', oneOf(['sight', 'rhythm']))).toBeNull()
  })
})
