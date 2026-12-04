import { describe, expect, it } from 'vitest'
import { extractPdfTextLayer, pdfLinesToReadTexts, type RawPdfTextItem } from './pdfTextLayer'
import { marksOf } from './textMarks'

const A4 = { width: 595, height: 842 }

function raw(str: string, tx: number, ty: number, fontSize = 12, width = str.length * fontSize * 0.55): RawPdfTextItem {
  return {
    str,
    transform: [fontSize, 0, 0, fontSize, tx, ty],
    width,
    height: fontSize,
  }
}

describe('extractPdfTextLayer', () => {
  it('merges split baseline runs like SMuFL metronome note + "= 96" and extracts header credits', () => {
    const layer = extractPdfTextLayer(
      [
        raw('Für Elise', 220, 770, 24, 150),
        raw('L. van Beethoven', 430, 740, 12, 120),
        raw('\uECA5', 60, 700, 13, 10),
        raw('= 112', 74, 700, 13, 36),
        raw('\uE52D', 150, 580, 14, 16), // SMuFL mf
        raw('rit.', 480, 320, 12, 20),
      ],
      A4,
    )

    expect(layer.hasTextLayer).toBe(true)
    expect(layer.title).toBe('Für Elise')
    expect(layer.composer).toBe('L. van Beethoven')
    expect(layer.lines.some((line) => line.text.includes('= 112'))).toBe(true)
    expect(layer.lines.some((line) => line.text === 'mf')).toBe(true)
    expect(layer.lines.some((line) => line.text === 'rit.')).toBe(true)
  })

  it('reports hasTextLayer=false for empty scanned PDFs or stray single digits', () => {
    expect(extractPdfTextLayer([], A4).hasTextLayer).toBe(false)
    expect(extractPdfTextLayer([raw('1', 295, 20, 10, 6)], A4).hasTextLayer).toBe(false)
  })

  it('ignores page numbers and tempo marks when choosing the work title', () => {
    const layer = extractPdfTextLayer(
      [
        raw('Page 1', 280, 810, 10, 40),
        raw('♩ = 96', 60, 760, 14, 50),
        raw('Prelude in C', 200, 780, 22, 180),
      ],
      A4,
    )
    expect(layer.title).toBe('Prelude in C')
  })
})

describe('pdfLinesToReadTexts', () => {
  it('assigns each PDF text line to its nearest staff box in top-down order', () => {
    const layer = extractPdfTextLayer(
      [
        raw('♩ = 96', 60, 700, 12, 42), // y ~ 0.16 -> near staff 0
        raw('mf', 180, 560, 14, 18), // y ~ 0.33 -> near staff 1
        raw('cresc.', 350, 260, 12, 36), // y ~ 0.69 -> near staff 2
      ],
      A4,
    )
    const staves = [
      { index: 0, cx: 0.5, cy: 0.2, w: 0.85, h: 0.06 },
      { index: 1, cx: 0.5, cy: 0.34, w: 0.85, h: 0.06 },
      { index: 2, cx: 0.5, cy: 0.72, w: 0.85, h: 0.06 },
    ]
    const texts = pdfLinesToReadTexts(layer.lines, staves)
    const byText = new Map(texts.map((t) => [t.text, t.staff]))
    expect(byText.get('♩ = 96')).toBe(0)
    expect(byText.get('mf')).toBe(1)
    expect(byText.get('cresc.')).toBe(2)

    const marks = marksOf(texts)
    expect(marks.tempo).toBe(96)
    expect(marks.dynamics).toEqual(['mf'])
    expect(marks.expressions).toEqual(['cresc.'])
  })
})
