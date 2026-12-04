import { describe, expect, it } from 'vitest'
import { countPageMeasures, cropForMeasure, shiftSourceCrops, systemMeasureSpans } from './sourceCrops'

function makeScore(measures: number, breakAt: number[] = []): string {
  const breakSet = new Set(breakAt)
  return `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    ${Array.from({ length: measures }, (_, i) => {
      const n = i + 1
      return `<measure number="${n}">${breakSet.has(n) ? '<print new-system="yes"/>' : ''}</measure>`
    }).join('')}
  </part>
</score-partwise>`
}

describe('countPageMeasures', () => {
  it('counts measures in the first part', () => {
    expect(countPageMeasures(makeScore(12))).toBe(12)
    expect(countPageMeasures('<invalid/>')).toBe(0)
  })
})

describe('systemMeasureSpans', () => {
  it('uses explicit new-system breaks when they match the detected system count', () => {
    const xml = makeScore(10, [4, 8])
    expect(systemMeasureSpans(xml, 3, 10)).toEqual([
      { measureStart: 11, measureEnd: 13 },
      { measureStart: 14, measureEnd: 17 },
      { measureStart: 18, measureEnd: 20 },
    ])
  })

  it('divides measures evenly across systems when no explicit breaks are present', () => {
    const xml = makeScore(8)
    expect(systemMeasureSpans(xml, 2, 0)).toEqual([
      { measureStart: 1, measureEnd: 4 },
      { measureStart: 5, measureEnd: 8 },
    ])
  })
})

describe('cropForMeasure and shiftSourceCrops', () => {
  it('locates the system crop covering a suspect bar and shifts ranges across merged files', () => {
    const crops = [
      { pageLabel: 'p1', systemIndex: 1, measureStart: 1, measureEnd: 4, dataUrl: 'data:image/jpeg;base64,a' },
      { pageLabel: 'p1', systemIndex: 2, measureStart: 5, measureEnd: 8, dataUrl: 'data:image/jpeg;base64,b' },
    ]
    expect(cropForMeasure(crops, 6)?.dataUrl).toBe('data:image/jpeg;base64,b')
    expect(cropForMeasure(crops, 12)).toBeNull()

    const shifted = shiftSourceCrops(crops, 8)
    expect(cropForMeasure(shifted, 10)?.measureStart).toBe(9)
    expect(cropForMeasure(shifted, 14)?.measureEnd).toBe(16)
  })
})
