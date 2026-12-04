/**
 * Fast-path reader and entry-point channel probe for score PDFs.
 *
 * - Path A (`vector-score`): PDFs exported by notation software (MuseScore,
 *   Dorico, Sibelius, Finale, LilyPond) are detected by `scoredit.isScorePdf`
 *   and converted to MusicXML directly with zero model downloads.
 * - Path B (`pdf-text-hybrid`): PDFs without known music fonts that still carry
 *   a native text layer skip the 32 MB RapidOCR download and extract titles,
 *   tempos, dynamics and expression words via pdf.js.
 * - Path C (`visual-scan`): scanned PDFs and raster photos go through homr-web.
 */
import { parseMusicXml } from '../score/parseMusicXml'
import { stripFalseMeasureNumberTuplets } from './falseTuplets'
import { openPdf, type PdfDocument } from './pdfPage'

export type OmrChannel = 'vector-score' | 'pdf-text-hybrid' | 'visual-scan'

export interface FileChannelProbe {
  channel: OmrChannel
  app: string | null
  pageCount: number
  hasTextLayer: boolean
  /** Rendered first-page thumbnail data URL for PDFs, or null for raster images. */
  thumbUrl: string | null
}

export interface VectorPdfResult {
  /** Standard MusicXML serialized from the engraved PDF. */
  musicXml: string
  /** Notation app detected in the PDF metadata/fonts, if known (e.g. "MuseScore 4"). */
  app: string | null
  /** Wall-clock milliseconds spent probing and converting. */
  elapsedMs: number
  /** Measure numbers where a false measure-number tuplet was stripped. */
  strippedTuplets: number[]
}

export interface ScoreditPdfApi {
  isScorePdf(bytes: Uint8Array): boolean
  pdfNotationApp(bytes: Uint8Array): string | null
  loadScoreAsync(bytes: Uint8Array): Promise<{ score: { serialize(): string }; format: string }>
}

export function isPdfFile(file: Pick<File, 'name' | 'type'>): boolean {
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
}

async function defaultLoader(): Promise<ScoreditPdfApi> {
  return (await import('scoredit')) as unknown as ScoreditPdfApi
}

/**
 * Probe an input file at selection time to classify its recognition channel
 * (`vector-score`, `pdf-text-hybrid`, or `visual-scan`), read its PDF page
 * count, and generate a lightweight first-page thumbnail for PDFs.
 */
export async function probeOmrFile(
  file: File,
  options: {
    signal?: AbortSignal
    loader?: () => Promise<ScoreditPdfApi>
    pdfOpener?: (file: File) => Promise<Pick<PdfDocument, 'dispose' | 'pageCount' | 'renderThumb' | 'textLayer'>>
    renderThumb?: boolean
  } = {},
): Promise<FileChannelProbe> {
  if (!isPdfFile(file)) {
    return {
      channel: 'visual-scan',
      app: null,
      pageCount: 1,
      hasTextLayer: false,
      thumbUrl: null,
    }
  }
  options.signal?.throwIfAborted()

  const bytes = new Uint8Array(await file.arrayBuffer())
  options.signal?.throwIfAborted()

  const scoredit = await (options.loader ?? defaultLoader)()
  options.signal?.throwIfAborted()

  const isVector = scoredit.isScorePdf(bytes)
  const app = isVector ? (scoredit.pdfNotationApp(bytes) ?? null) : null

  let pageCount = 1
  let hasTextLayer = isVector
  let thumbUrl: string | null = null

  try {
    const doc = await (options.pdfOpener ?? openPdf)(file)
    try {
      pageCount = Math.max(1, doc.pageCount)
      if (!isVector) {
        const layer = await doc.textLayer(1).catch(() => null)
        hasTextLayer = Boolean(layer?.hasTextLayer)
      }
      if (options.renderThumb !== false) {
        options.signal?.throwIfAborted()
        thumbUrl = (await doc.renderThumb(1, 240).catch(() => '')) || null
      }
    } finally {
      await doc.dispose()
    }
  } catch (err) {
    if (options.signal?.aborted) throw err
  }

  return {
    channel: isVector ? 'vector-score' : hasTextLayer ? 'pdf-text-hybrid' : 'visual-scan',
    app,
    pageCount,
    hasTextLayer,
    thumbUrl,
  }
}

/**
 * Attempt zero-model vector extraction for a PDF file.
 *
 * Returns `null` when the file is not a PDF, when it is a raster/scanned PDF
 * without music fonts, or when vector extraction yields no playable notes so
 * the caller can fall back to the visual OMR model.
 */
export async function tryReadVectorPdf(
  file: File,
  options: {
    signal?: AbortSignal
    loader?: () => Promise<ScoreditPdfApi>
    onFallback?: (reason: string) => void
  } = {},
): Promise<VectorPdfResult | null> {
  if (!isPdfFile(file)) return null
  options.signal?.throwIfAborted()

  const started = performance.now()
  const bytes = new Uint8Array(await file.arrayBuffer())
  options.signal?.throwIfAborted()

  const scoredit = await (options.loader ?? defaultLoader)()
  options.signal?.throwIfAborted()

  if (!scoredit.isScorePdf(bytes)) {
    return null
  }

  const app = scoredit.pdfNotationApp(bytes) ?? null
  try {
    const { score } = await scoredit.loadScoreAsync(bytes)
    options.signal?.throwIfAborted()
    const rawXml = score.serialize()
    const { xml: musicXml, stripped: strippedTuplets } = stripFalseMeasureNumberTuplets(rawXml)
    const parsed = parseMusicXml(musicXml)
    if (parsed.notes.length === 0) {
      options.onFallback?.('矢量直解未读出音符，改用视觉识谱模型。')
      return null
    }
    return {
      musicXml,
      app,
      elapsedMs: Math.round(performance.now() - started),
      strippedTuplets,
    }
  } catch (err) {
    if (options.signal?.aborted) throw err
    const detail = err instanceof Error ? err.message : '矢量直解失败'
    options.onFallback?.(`矢量直解失败（${detail}），改用视觉识谱模型。`)
    return null
  }
}
