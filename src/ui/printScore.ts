import type { PdfFonts } from 'scoredit'
import { normalizeForOsmd } from '../score/mxl'

const FONT_CACHE_NAME = 'nbn-pdf-fonts-v1'

/**
 * OFL fonts fetched only when a score contains characters outside PDF's built-in
 * WinAnsiEncoding (e.g. Chinese titles or Czech/Polish accents), then subsetted to
 * only the glyphs used and cached in Cache Storage.
 */
export const PDF_FONT_URLS = {
  latin: 'https://cdn.jsdelivr.net/gh/notofonts/notofonts.github.io@main/fonts/NotoSans/unhinted/ttf/NotoSans-Regular.ttf',
  chinese: 'https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@main/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf',
  japanese: 'https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@main/Sans/OTF/Japanese/NotoSansCJKjp-Regular.otf',
} as const

/** Turn a score title into a safe `.pdf` download filename. */
export function pdfFilename(title: string): string {
  const cleaned = title
    .replace(/\.pdf$/i, '')
    .replace(/[\p{Cc}\\/:*?"<>|]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
  return `${cleaned || '乐谱'}.pdf`
}

/**
 * Fetch a font file with Cache Storage backing, returning `null` if unavailable so
 * offline exports still complete using standard PDF fonts.
 */
export async function fetchCachedFont(
  url: string,
  options: {
    fetchImpl?: typeof fetch
    cacheStorage?: CacheStorage | null
  } = {},
): Promise<Uint8Array | null> {
  const cachesApi = options.cacheStorage !== undefined ? options.cacheStorage : typeof caches !== 'undefined' ? caches : null
  let cache: Cache | null = null
  if (cachesApi) {
    try {
      cache = await cachesApi.open(FONT_CACHE_NAME)
      const hit = await cache.match(url)
      if (hit?.ok) return new Uint8Array(await hit.arrayBuffer())
    } catch {
      cache = null
    }
  }
  try {
    const fetcher = options.fetchImpl ?? fetch
    const res = await fetcher(url)
    if (!res.ok) return null
    if (cache) {
      await cache.put(url, res.clone()).catch(() => {})
    }
    return new Uint8Array(await res.arrayBuffer())
  } catch {
    return null
  }
}

/** Lazy script font loaders passed to `scoredit.exportPdf`; unused scripts never fetch. */
export function createPdfFonts(
  options: {
    fetchImpl?: typeof fetch
    cacheStorage?: CacheStorage | null
  } = {},
): PdfFonts {
  // Share one loader function for Latin Extended, Cyrillic and Greek so scoredit deduplicates them.
  const latinLoader = () => fetchCachedFont(PDF_FONT_URLS.latin, options)
  const chineseLoader = () => fetchCachedFont(PDF_FONT_URLS.chinese, options)
  const japaneseLoader = () => fetchCachedFont(PDF_FONT_URLS.japanese, options)
  return {
    latin: latinLoader,
    cyrillic: latinLoader,
    greek: latinLoader,
    chinese: chineseLoader,
    japanese: japaneseLoader,
  }
}

export interface ExportScorePdfOptions {
  /** Called with 0..1 while laying out pages and drawing vector paths into the PDF. */
  onProgress?: (fraction: number) => void
  /** Override script font sources (defaults to lazy Cache-Storage-backed Noto fonts). */
  fonts?: PdfFonts
  /** Attach compressed MusicXML inside the PDF so it re-imports losslessly. Default true. */
  embedScore?: boolean
  /** Notation zoom passed to OSMD paged layout (default 0.7). */
  zoom?: number
}

/**
 * Build a vector A4 PDF directly from MusicXML via OSMD + jsPDF + svg2pdf.js, with the
 * compressed MusicXML attached as a PDF/A-3 source file so re-importing is lossless.
 */
export async function buildScorePdf(xml: string, options: ExportScorePdfOptions = {}): Promise<Uint8Array> {
  const { ScoreDoc, exportPdf } = await import('scoredit')
  const score = new ScoreDoc(normalizeForOsmd(xml))
  return exportPdf(score, {
    paper: 'a4',
    zoom: options.zoom,
    embedScore: options.embedScore ?? true,
    fonts: options.fonts ?? createPdfFonts(),
    onProgress: options.onProgress,
  })
}

/**
 * Render the score as a true vector A4 PDF (with embedded MusicXML) and trigger a
 * direct `.pdf` file download without going through the browser print dialog.
 */
export async function printScore(
  xml: string,
  title: string,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  const bytes = await buildScorePdf(xml, { onProgress })
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = pdfFilename(title)
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
