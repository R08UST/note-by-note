/**
 * Original-page system crops aligned to measure numbers, so suspect bars in the
 * OMR preview can display the exact line of printed music they came from.
 *
 * Each system strip is cropped and compressed to a small JPEG right after the
 * page is read, letting callers release the full 1920 px RGBA page buffer.
 */
import { systemRows, type PageCropLike, type PageSize, type Rows, type StaffBoxLike } from './pageGeometry'
import type { RasterImage } from './pageImage'

export interface SystemSourceCrop {
  /** Human-readable page label (for example, "sonata.pdf 第 2 页"). */
  pageLabel: string
  /** 1-based index of the system on its page. */
  systemIndex: number
  /** 1-based inclusive start measure number in the merged score. */
  measureStart: number
  /** 1-based inclusive end measure number in the merged score. */
  measureEnd: number
  /** Cropped system strip as a JPEG data URL. */
  dataUrl: string
}

/** Count `<measure>` elements in the first `<part>` of a MusicXML string. */
export function countPageMeasures(xml: string): number {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const part = doc.getElementsByTagName('part')[0]
  if (!part) return 0
  return [...part.children].filter((child) => child.localName === 'measure').length
}

/**
 * Partition `measureCount` measures on one page across `systemCount` systems,
 * returning 1-based inclusive `[measureStart, measureEnd]` spans offset by `offset`.
 * Uses `<print new-system="yes"/>` from `xml` when present, otherwise divides evenly.
 */
export function systemMeasureSpans(
  xml: string,
  systemCount: number,
  measureOffset = 0,
): { measureStart: number; measureEnd: number }[] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const part = doc.getElementsByTagName('part')[0]
  const measures = part ? [...part.children].filter((child) => child.localName === 'measure') : []
  const total = measures.length
  if (total === 0 || systemCount <= 0) return []

  const explicitStarts: number[] = [0]
  for (let i = 1; i < total; i += 1) {
    const hasBreak = [...measures[i].children].some(
      (child) => child.localName === 'print' && child.getAttribute('new-system') === 'yes',
    )
    if (hasBreak) explicitStarts.push(i)
  }

  if (explicitStarts.length === systemCount) {
    return explicitStarts.map((start, idx) => ({
      measureStart: measureOffset + start + 1,
      measureEnd: measureOffset + (explicitStarts[idx + 1] ?? total),
    }))
  }

  const systems = Math.max(1, Math.min(systemCount, total))
  const spans: { measureStart: number; measureEnd: number }[] = []
  for (let s = 0; s < systems; s += 1) {
    const start = Math.floor((s * total) / systems)
    const end = Math.max(start + 1, Math.floor(((s + 1) * total) / systems))
    spans.push({
      measureStart: measureOffset + start + 1,
      measureEnd: measureOffset + Math.min(total, end),
    })
  }
  return spans
}

/** Find the cropped system strip that covers 1-based measure `bar`, if any. */
export function cropForMeasure(
  crops: readonly SystemSourceCrop[],
  bar: number,
): SystemSourceCrop | null {
  return crops.find((crop) => bar >= crop.measureStart && bar <= crop.measureEnd) ?? null
}

/** Offset all crops from a subsequent file/page when multiple files are merged. */
export function shiftSourceCrops(
  crops: readonly SystemSourceCrop[],
  measureOffset: number,
): SystemSourceCrop[] {
  if (measureOffset === 0) return [...crops]
  return crops.map((crop) => ({
    ...crop,
    measureStart: crop.measureStart + measureOffset,
    measureEnd: crop.measureEnd + measureOffset,
  }))
}

/** Crop one horizontal band `[top, bottom]` from a raster page into a compact JPEG data URL. */
function cropBandToDataUrl(
  sourceCanvas: HTMLCanvasElement,
  band: Rows,
  page: PageSize,
  maxWidth = 1040,
): string {
  const height = Math.max(1, band.bottom - band.top)
  const pad = Math.round(Math.max(24, height * 0.35))
  const sy = Math.max(0, Math.floor(band.top - pad))
  const ey = Math.min(page.height, Math.ceil(band.bottom + pad))
  const sh = Math.max(1, ey - sy)
  const scale = Math.min(1, maxWidth / Math.max(1, page.width))
  const dw = Math.max(1, Math.round(page.width * scale))
  const dh = Math.max(1, Math.round(sh * scale))
  const out = document.createElement('canvas')
  out.width = dw
  out.height = dh
  const ctx = out.getContext('2d')
  if (!ctx) return ''
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(sourceCanvas, 0, sy, page.width, sh, 0, 0, dw, dh)
  return out.toDataURL('image/jpeg', 0.82)
}

/** Build cropped system strips for one recognised visual page. */
export function extractPageSystemCrops(
  image: RasterImage,
  xml: string,
  staves: readonly StaffBoxLike[],
  pageLabel: string,
  measureOffset: number,
  crop: PageCropLike = { x0: 0, x1: 1, y0: 0, y1: 1 },
): SystemSourceCrop[] {
  if (staves.length === 0 || image.width <= 0 || image.height <= 0) return []
  const page: PageSize = { width: image.width, height: image.height }
  const rows = systemRows(staves, crop, page)
  if (rows.length === 0) return []
  const spans = systemMeasureSpans(xml, rows.length, measureOffset)
  if (spans.length === 0) return []

  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return []
  ctx.putImageData(new ImageData(image.data, image.width, image.height), 0, 0)

  const out: SystemSourceCrop[] = []
  const count = Math.min(rows.length, spans.length)
  for (let i = 0; i < count; i += 1) {
    const band = rows[i]
    const span = spans[i]
    if (!band || !span) continue
    const dataUrl = cropBandToDataUrl(canvas, band, page)
    if (!dataUrl) continue
    out.push({
      pageLabel,
      systemIndex: i + 1,
      measureStart: span.measureStart,
      measureEnd: span.measureEnd,
      dataUrl,
    })
  }
  canvas.width = 0
  canvas.height = 0
  return out
}
