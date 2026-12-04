/**
 * Zero-model text extraction from a born-digital PDF page (Path B).
 *
 * When a PDF carries a native text layer (even if its notation glyphs were
 * outlined or use an unsupported music font), pdf.js's `getTextContent()` gives
 * exact strings and coordinates. Reading titles, tempos, dynamics and
 * expression words directly from that layer skips the 32 MB RapidOCR download
 * and passes `textLayer` straight to `homr-web`.
 */
import type { PageCropLike, StaffBoxLike } from './pageGeometry'
import { dynamicOf, expressionOf, normalizeSmuflDynamics, tempoOf, type ReadText } from './textMarks'

/** Minimal shape of one pdf.js `TextItem` that we read. */
export interface RawPdfTextItem {
  str: string
  /** 6-element PDF text matrix `[a, b, c, d, tx, ty]` in page user space (y up). */
  transform: readonly number[]
  width: number
  height: number
}

/** One page-normalised text item matching homr-web's `PageTextItem` (`y` downward, 0..1). */
export interface PdfTextItem {
  readonly text: string
  readonly x0: number
  readonly x1: number
  readonly y0: number
  readonly y1: number
}

/** Adjacent text items merged onto one baseline, keeping font size for title heuristics. */
export interface PdfTextLine extends PdfTextItem {
  readonly fontSize: number
}

export interface PdfPageTextLayer {
  /** True when the page holds genuine readable text rather than an empty/scanned layer. */
  readonly hasTextLayer: boolean
  /** Page-normalised items suitable for passing directly as `homr-web`'s `textLayer`. */
  readonly items: readonly PdfTextItem[]
  /** Same-baseline items merged left-to-right (joins split runs such as "♩" + "= 96"). */
  readonly lines: readonly PdfTextLine[]
  /** Title candidate read from the top header band, if any. */
  readonly title: string | null
  /** Composer candidate read from the top-right header band, if any. */
  readonly composer: string | null
}

/** Normalised y-coordinate above which title and composer credits are expected on page 1. */
const HEADER_BOTTOM = 0.24

/** Ignore stray page numbers or bare single digits when guessing a title. */
const PAGE_NUMBER = /^(?:page\s*)?\d{1,3}$/i

/** True when a string contains at least one readable letter, CJK character, digit, or music mark. */
function isMeaningful(text: string): boolean {
  const cleaned = normalizeSmuflDynamics(text).trim()
  if (!cleaned) return false
  return /[\p{L}\p{N}=♩♪♫\uECA2-\uECAB]/u.test(cleaned)
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

/**
 * Convert pdf.js `getTextContent().items` into normalised top-down coordinates,
 * merge horizontal runs on the same baseline, and extract header metadata.
 */
export function extractPdfTextLayer(
  rawItems: readonly RawPdfTextItem[],
  pageSize: { width: number; height: number; offsetX?: number; offsetY?: number },
): PdfPageTextLayer {
  const width = pageSize.width > 0 ? pageSize.width : 595
  const height = pageSize.height > 0 ? pageSize.height : 842
  const ox = pageSize.offsetX ?? 0
  const oy = pageSize.offsetY ?? 0

  interface BoxedRun extends PdfTextLine {}
  const runs: BoxedRun[] = []

  for (const item of rawItems) {
    const text = item.str
    if (!text || !text.trim()) continue
    const t = item.transform
    if (!t || t.length < 6) continue
    const tx = (t[4] ?? 0) - ox
    const ty = (t[5] ?? 0) - oy
    const scaleY = Math.hypot(t[2] ?? 0, t[3] ?? 0)
    const scaleX = Math.hypot(t[0] ?? 0, t[1] ?? 0)
    const fontSize = Math.max(item.height || 0, scaleY || 0, scaleX || 0, 1)
    const runWidth = item.width > 0 ? item.width : fontSize * 0.5 * text.length

    // PDF y grows upward from bottom-left; convert to top-down 0..1.
    const y1 = clamp01(1 - ty / height)
    const y0 = clamp01(1 - (ty + fontSize) / height)
    const x0 = clamp01(tx / width)
    const x1 = clamp01((tx + runWidth) / width)
    if (x1 <= x0 && y1 <= y0) continue

    runs.push({
      text: normalizeSmuflDynamics(text),
      x0,
      x1: Math.max(x1, x0 + 0.001),
      y0: Math.min(y0, y1),
      y1: Math.max(y1, y0 + 0.001),
      fontSize,
    })
  }

  const items: PdfTextItem[] = runs.map(({ text, x0, x1, y0, y1 }) => ({
    text: text.trim(),
    x0,
    x1,
    y0,
    y1,
  }))

  // Sort roughly by baseline then x so runs on one line join cleanly.
  const sorted = [...runs].sort((a, b) => {
    const tol = Math.max((a.y1 - a.y0) * 0.35, (b.y1 - b.y0) * 0.35, 0.004)
    if (Math.abs(a.y1 - b.y1) > tol) return a.y1 - b.y1
    return a.x0 - b.x0
  })

  const lines: PdfTextLine[] = []
  for (const run of sorted) {
    const prev = lines[lines.length - 1]
    const prevH = prev ? prev.y1 - prev.y0 : 0
    const curH = run.y1 - run.y0
    const baselineTol = Math.max(prevH * 0.45, curH * 0.45, 0.005)
    const gap = prev ? run.x0 - prev.x1 : Infinity
    const maxGap = Math.max(prevH, curH) * 2.2
    const minGap = -Math.max(prevH, curH) * 0.4

    if (prev && Math.abs(prev.y1 - run.y1) <= baselineTol && gap >= minGap && gap <= maxGap) {
      const needsSpace = gap > Math.max(prevH, curH) * 0.25 && !prev.text.endsWith(' ') && !run.text.startsWith(' ')
      const mergedText = `${prev.text}${needsSpace ? ' ' : ''}${run.text}`.replace(/\s+/gu, ' ').trim()
      lines[lines.length - 1] = {
        text: mergedText,
        x0: Math.min(prev.x0, run.x0),
        x1: Math.max(prev.x1, run.x1),
        y0: Math.min(prev.y0, run.y0),
        y1: Math.max(prev.y1, run.y1),
        fontSize: Math.max(prev.fontSize, run.fontSize),
      }
    } else {
      lines.push({ ...run, text: run.text.replace(/\s+/gu, ' ').trim() })
    }
  }

  const meaningful = lines.filter((line) => isMeaningful(line.text))
  const readableChars = meaningful.reduce((sum, line) => sum + line.text.replace(/\s+/gu, '').length, 0)
  const hasPlayable = meaningful.some(
    (line) => tempoOf(line.text) != null || dynamicOf(line.text) != null || expressionOf(line.text) != null,
  )
  const hasTextLayer = readableChars >= 3 || hasPlayable

  const { title, composer } = extractHeaderMetadata(meaningful)

  return {
    hasTextLayer,
    items,
    lines: meaningful,
    title,
    composer,
  }
}

function isHeaderCreditCandidate(line: PdfTextLine): boolean {
  const value = line.text.trim()
  if (value.length < 2) return false
  if (PAGE_NUMBER.test(value)) return false
  if (tempoOf(value) != null || dynamicOf(value) != null || expressionOf(value) != null) return false
  return true
}

function extractHeaderMetadata(lines: readonly PdfTextLine[]): {
  title: string | null
  composer: string | null
} {
  const header = lines.filter((line) => line.y0 <= HEADER_BOTTOM && isHeaderCreditCandidate(line))
  if (header.length === 0) return { title: null, composer: null }

  const titleLine = [...header].sort((a, b) => b.fontSize - a.fontSize || a.y0 - b.y0)[0]
  if (!titleLine) return { title: null, composer: null }

  const composerLines = header.filter(
    (line) => line !== titleLine && line.x0 >= 0.5 && line.x1 >= 0.7 && line.fontSize <= titleLine.fontSize * 0.95,
  )
  const composer = composerLines.length > 0 ? composerLines.map((l) => l.text).join(' ') : null
  return { title: titleLine.text, composer }
}

/**
 * Assign each merged PDF text line to the closest staff on the page, producing
 * `ReadText[]` in the same shape `writeTextsIntoMusicXml` expects.
 */
export function pdfLinesToReadTexts(
  lines: readonly PdfTextLine[],
  staves: readonly StaffBoxLike[],
  crop: PageCropLike = { x0: 0, x1: 1, y0: 0, y1: 1 },
): ReadText[] {
  if (lines.length === 0) return []
  const cropH = crop.y1 - crop.y0
  const sortedStaves = [...staves].sort((a, b) => a.index - b.index)
  const staffCenters = sortedStaves.map((staff) => ({
    index: staff.index,
    top: crop.y0 + (staff.cy - staff.h / 2) * cropH,
    bottom: crop.y0 + (staff.cy + staff.h / 2) * cropH,
    cy: crop.y0 + staff.cy * cropH,
  }))

  return lines.map((line) => {
    const midY = (line.y0 + line.y1) / 2
    let staff = 0
    if (staffCenters.length > 0) {
      let bestDist = Infinity
      for (const s of staffCenters) {
        // Marks printed just above or just below a staff belong to that staff.
        const dist = midY < s.top ? s.top - midY : midY > s.bottom ? midY - s.bottom : 0
        if (dist < bestDist) {
          bestDist = dist
          staff = s.index
        }
      }
    }
    return {
      score: 1,
      staff,
      text: line.text,
      x0: line.x0,
      x1: line.x1,
      y0: line.y0,
      y1: line.y1,
    }
  })
}
