import { describe, expect, it } from 'vitest'
import { EMPTY_ANNOTATIONS, annotationCount, setMeasureNote, setNoteFingering } from './annotations'

describe('sheet annotations', () => {
  it('sets, toggles off, and clears note fingerings', () => {
    let ann = setNoteFingering(EMPTY_ANNOTATIONS, 'n1', 4)
    expect(ann.fingerings).toEqual({ n1: 4 })
    // Tapping the same finger again clears it.
    ann = setNoteFingering(ann, 'n1', 4)
    expect(ann.fingerings).toEqual({})
    ann = setNoteFingering(ann, 'n2', 9)
    expect(ann.fingerings).toEqual({})
  })

  it('trims, caps, and deletes measure notes', () => {
    let ann = setMeasureNote(EMPTY_ANNOTATIONS, 12, '  左手先找 A2  ')
    expect(ann.measureNotes[12]).toBe('左手先找 A2')
    expect(annotationCount(ann)).toBe(1)
    ann = setMeasureNote(ann, 12, '   ')
    expect(ann.measureNotes).toEqual({})
    expect(annotationCount(ann)).toBe(0)
  })
})
