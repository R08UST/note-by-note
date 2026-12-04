import { describe, expect, it, vi } from 'vitest'
import { isPdfFile, probeOmrFile, tryReadVectorPdf, type ScoreditPdfApi } from './vectorPdf'

const VALID_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note>
        <pitch><step>C</step><octave>4</octave></pitch>
        <duration>4</duration>
      </note>
    </measure>
  </part>
</score-partwise>`

const EMPTY_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1"><measure number="1" /></part>
</score-partwise>`

function fakeFile(name: string, type: string, content = '%PDF-1.7'): File {
  return new File([content], name, { type })
}

describe('isPdfFile', () => {
  it('recognizes PDF by mime type or file extension', () => {
    expect(isPdfFile({ name: 'sonata.pdf', type: '' })).toBe(true)
    expect(isPdfFile({ name: 'SONATA.PDF', type: '' })).toBe(true)
    expect(isPdfFile({ name: 'blob', type: 'application/pdf' })).toBe(true)
    expect(isPdfFile({ name: 'page.png', type: 'image/png' })).toBe(false)
  })
})

describe('probeOmrFile', () => {
  it('classifies raster images as visual-scan immediately without loading scoredit', async () => {
    const loader = vi.fn()
    const probe = await probeOmrFile(fakeFile('photo.jpg', 'image/jpeg', 'jpg'), { loader })
    expect(probe).toEqual({
      channel: 'visual-scan',
      app: null,
      pageCount: 1,
      hasTextLayer: false,
      thumbUrl: null,
    })
    expect(loader).not.toHaveBeenCalled()
  })

  it('classifies vector PDFs (Path A), hybrid text PDFs (Path B), and scanned PDFs (Path C)', async () => {
    const vectorApi: ScoreditPdfApi = {
      isScorePdf: () => true,
      pdfNotationApp: () => 'MuseScore 4',
      loadScoreAsync: vi.fn(),
    }
    const pdfOpener = (hasTextLayer: boolean) => async () => ({
      pageCount: 3,
      renderThumb: async () => 'data:image/jpeg;base64,thumb',
      textLayer: async () => ({
        hasTextLayer,
        items: [],
        lines: [],
        title: hasTextLayer ? 'Nocturne' : null,
        composer: null,
      }),
      dispose: async () => {},
    })

    const pathA = await probeOmrFile(fakeFile('score.pdf', 'application/pdf'), {
      loader: async () => vectorApi,
      pdfOpener: pdfOpener(false),
    })
    expect(pathA).toEqual({
      channel: 'vector-score',
      app: 'MuseScore 4',
      pageCount: 3,
      hasTextLayer: true,
      thumbUrl: 'data:image/jpeg;base64,thumb',
    })

    const nonVectorApi: ScoreditPdfApi = {
      isScorePdf: () => false,
      pdfNotationApp: () => null,
      loadScoreAsync: vi.fn(),
    }
    const pathB = await probeOmrFile(fakeFile('outlined.pdf', 'application/pdf'), {
      loader: async () => nonVectorApi,
      pdfOpener: pdfOpener(true),
    })
    expect(pathB.channel).toBe('pdf-text-hybrid')
    expect(pathB.hasTextLayer).toBe(true)
    expect(pathB.pageCount).toBe(3)

    const pathC = await probeOmrFile(fakeFile('scan.pdf', 'application/pdf'), {
      loader: async () => nonVectorApi,
      pdfOpener: pdfOpener(false),
    })
    expect(pathC.channel).toBe('visual-scan')
    expect(pathC.hasTextLayer).toBe(false)
  })
})

describe('tryReadVectorPdf', () => {
  it('skips non-PDF files without loading scoredit', async () => {
    const loader = vi.fn()
    const result = await tryReadVectorPdf(fakeFile('photo.jpg', 'image/jpeg', 'jpg'), { loader })
    expect(result).toBeNull()
    expect(loader).not.toHaveBeenCalled()
  })

  it('returns null for scanned PDFs that carry no music fonts', async () => {
    const api: ScoreditPdfApi = {
      isScorePdf: vi.fn(() => false),
      pdfNotationApp: vi.fn(() => null),
      loadScoreAsync: vi.fn(),
    }
    const result = await tryReadVectorPdf(fakeFile('scan.pdf', 'application/pdf'), {
      loader: async () => api,
    })
    expect(result).toBeNull()
    expect(api.loadScoreAsync).not.toHaveBeenCalled()
  })

  it('returns MusicXML and notation app name for vector score PDFs', async () => {
    const api: ScoreditPdfApi = {
      isScorePdf: vi.fn(() => true),
      pdfNotationApp: vi.fn(() => 'MuseScore 4'),
      loadScoreAsync: vi.fn(async () => ({
        format: 'pdf',
        score: { serialize: () => VALID_XML },
      })),
    }
    const result = await tryReadVectorPdf(fakeFile('etude.pdf', 'application/pdf'), {
      loader: async () => api,
    })
    expect(result).not.toBeNull()
    expect(result?.app).toBe('MuseScore 4')
    expect(result?.musicXml).toBe(VALID_XML)
    expect(result?.strippedTuplets).toEqual([])
    expect(result?.elapsedMs).toBeGreaterThanOrEqual(0)
  })

  it('falls back cleanly when vector extraction returns no notes or throws', async () => {
    const onFallback = vi.fn()
    const emptyApi: ScoreditPdfApi = {
      isScorePdf: () => true,
      pdfNotationApp: () => 'Finale',
      loadScoreAsync: async () => ({ format: 'pdf', score: { serialize: () => EMPTY_XML } }),
    }
    const emptyResult = await tryReadVectorPdf(fakeFile('empty.pdf', 'application/pdf'), {
      loader: async () => emptyApi,
      onFallback,
    })
    expect(emptyResult).toBeNull()
    expect(onFallback).toHaveBeenCalledTimes(1)

    const brokenApi: ScoreditPdfApi = {
      isScorePdf: () => true,
      pdfNotationApp: () => 'Sibelius',
      loadScoreAsync: async () => {
        throw new Error('unsupported font encoding')
      },
    }
    const brokenResult = await tryReadVectorPdf(fakeFile('broken.pdf', 'application/pdf'), {
      loader: async () => brokenApi,
      onFallback,
    })
    expect(brokenResult).toBeNull()
    expect(onFallback).toHaveBeenCalledTimes(2)
  })
})
