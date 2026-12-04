/**
 * Turning printed letters from OCR or a PDF text layer into playable MusicXML marks.
 *
 * Tempo numbers, dynamic letters (including SMuFL dynamic code points), and
 * expression words (such as "rit.", "accel.", "cresc.", "dim.", "a tempo") are
 * mapped onto the measure matching their page coordinates and emitted as real
 * sounding MusicXML (`<sound tempo>`, `<dynamics>`, and `<words>` for
 * `expressionWords.ts`), so playback and the BPM slider pick them up.
 */
import { readWords } from '../score/expressionWords'
import type { StaffBoxLike } from './pageGeometry'

/** A text homr or a PDF text layer read, in page-normalised 0..1 coordinates. */
export interface ReadText {
  score: number
  staff: number
  text: string
  x0: number
  x1: number
  y0: number
  y1: number
}

export interface WriteTextsOptions {
  /** Page staves in top-to-bottom order, used to infer how many systems are on the page. */
  staves?: readonly StaffBoxLike[]
  /** Work title to write when the score has none yet. */
  title?: string | null
  /** Composer credit to write when the score has none yet. */
  composer?: string | null
}

/** Allowed quarter-note BPM range for recognised tempo marks; guards against stray numbers. */
const MIN_BPM = 24
const MAX_BPM = 280

/**
 * SMuFL dynamic glyphs (U+E520..U+E53D) mapped to standard MusicXML dynamic tags.
 * Covers both single letters (p/m/f/r/s/z/n) and precomposed ligatures (mf/pp/sfz).
 */
const SMUFL_DYNAMICS: Record<number, string> = {
  0xe520: 'p',
  0xe521: 'm',
  0xe522: 'f',
  0xe523: 'r',
  0xe524: 's',
  0xe525: 'z',
  0xe526: 'n',
  0xe527: 'pppppp',
  0xe528: 'ppppp',
  0xe529: 'pppp',
  0xe52a: 'ppp',
  0xe52b: 'pp',
  0xe52c: 'mp',
  0xe52d: 'mf',
  0xe52e: 'pf',
  0xe52f: 'ff',
  0xe530: 'fff',
  0xe531: 'ffff',
  0xe532: 'fffff',
  0xe533: 'ffffff',
  0xe534: 'fp',
  0xe535: 'fz',
  0xe536: 'sf',
  0xe537: 'sfp',
  0xe538: 'sfpp',
  0xe539: 'sfz',
  0xe53a: 'sff',
  0xe53b: 'sffz',
  0xe53c: 'rf',
  0xe53d: 'rfz',
}

/**
 * Matches a tempo equation such as "♩=96", "q = 88", "= 96", "d=96", "J=96", "1=96",
 * "Allegro ♩ = 120", or SMuFL metronome notes (U+ECA2..U+ECAB) followed by "= BPM".
 * Rejects bare numbers ("96") and word assignments ("bar=96").
 */
const TEMPO =
  /(?:^|[\s([,;])(?:([♩♪♫𝅗𝅥𝅘𝅥𝅘𝅥𝅮\uECA2-\uECABqdJl1])\s*(\.?)\s*)?=\s*(\d{2,3})(?=$|[\s)\],.;!?])/iu

/** Standard MusicXML `<dynamics>` element names, longest first. */
const DYNAMIC =
  /^(pppppp|ppppp|pppp|ppp|pp|ffffff|fffff|ffff|fff|ff|sffz|sfpp|sfp|sfz|rfz|mp|mf|fp|fz|sf|rf|pf|f|p)$/

/** Replace SMuFL dynamic code points in a string with their ASCII letters. */
export function normalizeSmuflDynamics(value: string): string {
  let out = ''
  for (const ch of value) {
    const code = ch.codePointAt(0)
    const mapped = code != null ? SMUFL_DYNAMICS[code] : undefined
    out += mapped ?? ch
  }
  return out
}

/**
 * The tempo in quarter notes per minute printed in `value`, or null.
 * Tolerates common OCR misreads of the quarter-note glyph ("d=96", "J=96", "1=96", "= 96")
 * and handles half/eighth note units and dotted beats when clearly printed.
 */
export function tempoOf(value: string): number | null {
  const match = TEMPO.exec(value.trim())
  if (!match) return null
  const glyph = match[1] ?? ''
  const dotted = match[2] === '.'
  const raw = Number(match[3])
  if (!Number.isFinite(raw) || raw < MIN_BPM || raw > MAX_BPM) return null

  let unitFactor = 1
  if (glyph === '♪' || glyph === '𝅘𝅥𝅮' || glyph === '\uECA7' || glyph === '\uECA8') unitFactor = 0.5
  else if (glyph === '𝅗𝅥' || glyph === '\uECA3' || glyph === '\uECA4') unitFactor = 2
  const bpm = Math.round(raw * unitFactor * (dotted ? 1.5 : 1))
  if (bpm < MIN_BPM || bpm > MAX_BPM) return null
  return bpm
}

/** The MusicXML dynamic tag a text prints ("mf", "pp", "sfz"), or null. */
export function dynamicOf(value: string): string | null {
  const normalized = normalizeSmuflDynamics(value).trim().replace(/\s+/gu, '')
  return DYNAMIC.exec(normalized)?.[1] ?? null
}

/** An expression word understood by `expressionWords.ts` (such as "rit.", "cresc.", "a tempo"), or null. */
export function expressionOf(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  // Avoid matching a pure dynamic token that happens to contain no expression word.
  if (dynamicOf(trimmed) != null) return null
  return readWords(trimmed) ? trimmed : null
}

/** The letters that change how a piece is played (tempo, dynamics, and expression words). */
export function playableTexts(texts: readonly ReadText[]): ReadText[] {
  return texts.filter(
    (text) => tempoOf(text.text) != null || dynamicOf(text.text) != null || expressionOf(text.text) != null,
  )
}

/** The dynamics, expression words, and tempo the player would set from a page, for the UI to show. */
export function marksOf(texts: readonly ReadText[]): {
  dynamics: string[]
  expressions: string[]
  tempo: number | null
} {
  const dynamics: string[] = []
  const expressions: string[] = []
  let tempo: number | null = null
  for (const text of texts) {
    const beats = tempoOf(text.text)
    if (beats != null) tempo ??= beats
    const dynamic = dynamicOf(text.text)
    if (dynamic && !dynamics.includes(dynamic)) dynamics.push(dynamic)
    const expr = expressionOf(text.text)
    if (expr && !expressions.includes(expr)) expressions.push(expr)
  }
  return { dynamics, expressions, tempo }
}

function el(doc: Document, name: string): Element {
  return doc.createElementNS(null, name)
}

/**
 * Set `<work><work-title>` (and optional composer) when the score does not already have one.
 * Returns the original XML unchanged if no metadata is added.
 */
export function applyScoreMetadata(
  xml: string,
  meta: { title?: string | null; composer?: string | null },
): string {
  const title = meta.title?.trim() || null
  const composer = meta.composer?.trim() || null
  if (!title && !composer) return xml

  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const root = doc.documentElement
  if (root.localName !== 'score-partwise') return xml

  let changed = false
  if (title) {
    const existingWork = [...root.children].find((child) => child.localName === 'work')
    const existingTitle = existingWork
      ? [...existingWork.children].find((child) => child.localName === 'work-title')
      : null
    const current = existingTitle?.textContent?.trim() ?? ''
    if (!current || current === 'Untitled') {
      const work = existingWork ?? el(doc, 'work')
      const workTitle = existingTitle ?? el(doc, 'work-title')
      workTitle.textContent = title
      if (!existingTitle) work.append(workTitle)
      if (!existingWork) root.insertBefore(work, root.firstChild)
      changed = true
    }
  }

  if (composer) {
    const existingId = [...root.children].find((child) => child.localName === 'identification')
    const hasComposer = existingId
      ? [...existingId.children].some(
          (child) => child.localName === 'creator' && child.getAttribute('type') === 'composer' && child.textContent?.trim(),
        )
      : false
    if (!hasComposer) {
      const identification = existingId ?? el(doc, 'identification')
      const creator = el(doc, 'creator')
      creator.setAttribute('type', 'composer')
      creator.textContent = composer
      identification.append(creator)
      if (!existingId) {
        const partList = [...root.children].find((child) => child.localName === 'part-list')
        if (partList) root.insertBefore(identification, partList)
        else root.append(identification)
      }
      changed = true
    }
  }

  if (!changed) return xml
  if (!root.getAttribute('version')) root.setAttribute('version', '4.0')
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(root)}`
}

function stavesInPart(part: Element): number {
  for (const measure of part.children) {
    if (measure.localName !== 'measure') continue
    for (const child of measure.children) {
      if (child.localName !== 'attributes') continue
      const staves = [...child.children].find((node) => node.localName === 'staves')?.textContent?.trim()
      const parsed = Number(staves)
      if (Number.isInteger(parsed) && parsed > 0) return parsed
    }
  }
  return 1
}

/** Break measures into system ranges `[start, end)` using `<print new-system="yes"/>` when available. */
function systemMeasureRanges(measures: readonly Element[], systemCount: number): [number, number][] {
  if (measures.length === 0) return []
  const explicitStarts: number[] = [0]
  for (let i = 1; i < measures.length; i += 1) {
    const measure = measures[i]
    const hasBreak = [...measure.children].some(
      (child) => child.localName === 'print' && child.getAttribute('new-system') === 'yes',
    )
    if (hasBreak) explicitStarts.push(i)
  }
  if (explicitStarts.length > 1) {
    return explicitStarts.map((start, idx) => [start, explicitStarts[idx + 1] ?? measures.length])
  }
  const systems = Math.max(1, Math.min(systemCount, measures.length))
  const ranges: [number, number][] = []
  for (let s = 0; s < systems; s += 1) {
    const start = Math.floor((s * measures.length) / systems)
    const end = Math.max(start + 1, Math.floor(((s + 1) * measures.length) / systems))
    ranges.push([start, Math.min(measures.length, end)])
  }
  return ranges
}

function measureIndexFor(
  text: ReadText,
  systemIndex: number,
  ranges: readonly [number, number][],
  totalMeasures: number,
): number {
  if (totalMeasures <= 1 || ranges.length === 0) return 0
  const clampedSys = Math.max(0, Math.min(ranges.length - 1, systemIndex))
  const [start, end] = ranges[clampedSys] ?? [0, totalMeasures]
  const span = Math.max(1, end - start)
  if (span === 1) return start
  // Map normalised x0 across typical left/right printable staff margins (0.08..0.92).
  const normX = Math.max(0, Math.min(0.9999, (text.x0 - 0.08) / 0.84))
  return start + Math.min(span - 1, Math.floor(normX * span))
}

function insertDirection(measure: Element, direction: Element): void {
  const before = [...measure.children].find((child) =>
    ['note', 'backup', 'forward'].includes(child.localName),
  )
  if (before) measure.insertBefore(direction, before)
  else measure.append(direction)
}

/**
 * Write each kept mark (tempo, dynamic, expression word) into the measure matching
 * its staff and horizontal position, using real sounding MusicXML elements so playback
 * and practice controls honour them.
 */
export function writeTextsIntoMusicXml(
  xml: string,
  texts: readonly ReadText[],
  partCount: number,
  options: WriteTextsOptions = {},
): string {
  const withMeta =
    options.title || options.composer
      ? applyScoreMetadata(xml, { title: options.title, composer: options.composer })
      : xml

  const kept = playableTexts(texts)
  if (kept.length === 0 || partCount <= 0) return withMeta

  const doc = new DOMParser().parseFromString(withMeta, 'application/xml')
  const root = doc.documentElement
  if (root.localName !== 'score-partwise') return withMeta
  const parts = [...root.children].filter((child) => child.localName === 'part')
  if (parts.length === 0) return withMeta

  const partStaves = parts.map(stavesInPart)
  const stavesPerSystem = Math.max(1, partStaves.reduce((sum, n) => sum + n, 0))
  const maxStaffSeen = Math.max(
    (options.staves?.length ?? 0) - 1,
    ...kept.map((item) => item.staff),
    0,
  )
  const inferredSystems = Math.max(1, Math.floor(maxStaffSeen / stavesPerSystem) + 1)

  interface Placement {
    partIndex: number
    staffInPart: number
    systemIndex: number
    text: ReadText
  }

  const placements: Placement[] = []
  for (const text of kept) {
    if (text.staff < 0) continue
    const systemIndex = Math.floor(text.staff / stavesPerSystem)
    let offsetInSystem = text.staff % stavesPerSystem
    let partIndex = 0
    while (partIndex < parts.length - 1 && offsetInSystem >= (partStaves[partIndex] ?? 1)) {
      offsetInSystem -= partStaves[partIndex] ?? 1
      partIndex += 1
    }
    const staffInPart = Math.min(partStaves[partIndex] ?? 1, offsetInSystem + 1)
    placements.push({ partIndex, staffInPart, systemIndex, text })
  }

  // Keep marks ordered left-to-right within each system and measure.
  placements.sort((a, b) => a.systemIndex - b.systemIndex || a.text.x0 - b.text.x0)

  let changed = false
  const rangesByPart = parts.map((part) => {
    const measures = [...part.children].filter((child) => child.localName === 'measure')
    return { measures, ranges: systemMeasureRanges(measures, inferredSystems) }
  })

  for (const item of placements) {
    const partInfo = rangesByPart[item.partIndex]
    if (!partInfo || partInfo.measures.length === 0) continue
    const measureIdx = measureIndexFor(item.text, item.systemIndex, partInfo.ranges, partInfo.measures.length)
    const measure = partInfo.measures[measureIdx]
    if (!measure) continue
    const multiStaff = (partStaves[item.partIndex] ?? 1) > 1

    const bpm = tempoOf(item.text.text)
    if (bpm != null) {
      const direction = el(doc, 'direction')
      direction.setAttribute('placement', 'above')
      const directionType = el(doc, 'direction-type')
      const words = el(doc, 'words')
      words.setAttribute('font-weight', 'bold')
      words.textContent = item.text.text.trim()
      directionType.append(words)
      direction.append(directionType)
      if (multiStaff) {
        const staffEl = el(doc, 'staff')
        staffEl.textContent = String(item.staffInPart)
        direction.append(staffEl)
      }
      const sound = el(doc, 'sound')
      sound.setAttribute('tempo', String(bpm))
      direction.append(sound)
      insertDirection(measure, direction)
      changed = true
      continue
    }

    const dyn = dynamicOf(item.text.text)
    if (dyn != null) {
      const direction = el(doc, 'direction')
      direction.setAttribute('placement', 'below')
      const directionType = el(doc, 'direction-type')
      const dynamics = el(doc, 'dynamics')
      dynamics.append(el(doc, dyn))
      directionType.append(dynamics)
      direction.append(directionType)
      if (multiStaff) {
        const staffEl = el(doc, 'staff')
        staffEl.textContent = String(item.staffInPart)
        direction.append(staffEl)
      }
      insertDirection(measure, direction)
      changed = true
      continue
    }

    const expr = expressionOf(item.text.text)
    if (expr != null) {
      const meaning = readWords(expr)
      const direction = el(doc, 'direction')
      direction.setAttribute('placement', meaning?.dynamic && !meaning.tempo ? 'below' : 'above')
      const directionType = el(doc, 'direction-type')
      const words = el(doc, 'words')
      words.setAttribute('font-style', 'italic')
      words.textContent = expr
      directionType.append(words)
      direction.append(directionType)
      if (multiStaff) {
        const staffEl = el(doc, 'staff')
        staffEl.textContent = String(item.staffInPart)
        direction.append(staffEl)
      }
      insertDirection(measure, direction)
      changed = true
    }
  }

  if (!changed) return withMeta
  if (!root.getAttribute('version')) root.setAttribute('version', '4.0')
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(root)}`
}
