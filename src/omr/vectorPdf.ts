/**
 * Fast-path reader for vector score PDFs exported by notation software
 * (MuseScore, Dorico, Sibelius, Finale, LilyPond).
 *
 * Uses `scoredit` (MIT) to detect embedded music fonts or attached MusicXML
 * directly from the PDF bytes, bypassing the 245 MB homr/RapidOCR download
 * whenever a PDF is genuinely vector-engraved. Scanned PDFs and raster images
 * return `null` so callers fall back seamlessly to homr-web.
 */
import { parseMusicXml } from '../score/parseMusicXml'

export interface VectorPdfResult {
  /** Standard MusicXML serialized from the engraved PDF. */
  musicXml: string
  /** Notation app detected in the PDF metadata/fonts, if known (e.g. "MuseScore 4"). */
  app: string | null
  /** Wall-clock milliseconds spent probing and converting. */
  elapsedMs: number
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
    const musicXml = score.serialize()
    const parsed = parseMusicXml(musicXml)
    if (parsed.notes.length === 0) {
      options.onFallback?.('矢量直解未读出音符，改用视觉识谱模型。')
      return null
    }
    return {
      musicXml,
      app,
      elapsedMs: Math.round(performance.now() - started),
    }
  } catch (err) {
    if (options.signal?.aborted) throw err
    const detail = err instanceof Error ? err.message : '矢量直解失败'
    options.onFallback?.(`矢量直解失败（${detail}），改用视觉识谱模型。`)
    return null
  }
}
