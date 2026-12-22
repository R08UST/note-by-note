import { CursorType, OpenSheetMusicDisplay, type GraphicalNote } from 'opensheetmusicdisplay'
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react'
import type { Hand, ScoreNote } from '../judge/types'
import type { HandSelection } from '../modes/hands'
import { cursorIndexForBeat, foldRepeats } from '../score/cursorBeat'
import { mapNotesToHeads, UNDRAWN_MEASURE } from '../score/mapNotes'
import { markNotes } from '../modes/marks'
import { collectHeads, measureNumbering, type OsmdMeasure } from '../score/osmdHeads'
import { normalizeForOsmd } from '../score/mxl'
import { ledgerLines, lineFor } from '../score/ghostLine'
import { noteName } from '../score/pitch'
import type { SheetAnnotations } from '../score/annotations'
import { dragScrollSpeed, nearestBar, pinLineToTop, scrollCursorIntoView, scrollParent, stickyTopInset, systemBoxes, twoLineHeight } from './scoreScroll'

export interface ScoreHandle {
  prepare(hands: HandSelection, beat: number): void
  setBeat(beat: number, target?: CursorTarget): void
  colorNote(noteId: string, color: string): void
  /** Flash a faint notehead where a wrong key would be written, at the attack the cursor stands on. */
  ghost?(pitch: number): void
  /** Write the names of these notes beside their heads, or clear them with null. */
  hint?(noteIds: readonly string[] | null): void
}

/** Where the line should stand when the note being waited for is a printed grace note. */
export interface CursorTarget {
  pitch: number
  measure: number
  /** The written note's beat inside its bar, matching the frame the grace head is drawn in. */
  localBeat?: number
  fromGrace?: boolean
}

interface ScoreViewProps {
  xml: string
  notes: ScoreNote[]
  ref?: Ref<ScoreHandle>
  /** Notes whose onset is inside this span are marked. The sheet itself is not redrawn. */
  span?: { startBeat: number; endBeat: number } | null
  onReady: (info: { matched: number; total: number; undrawnIds: string[] }) => void
  onError: (message: string) => void
  onMeasure?: (measure: number, shiftKey: boolean) => void
  onNote?: (noteId: string, shiftKey: boolean) => void
  /**
   * A drag across bars: a finger holds still on a bar first (otherwise it scrolls), a mouse
   * just drags. Called while dragging with `done` false, and once more on release.
   */
  onMeasureRange?: (start: number, end: number, done: boolean) => void
  /** 1 fits the sheet to the frame width. Larger values zoom in from that fit. */
  zoom?: number
  /** Changes when the frame is resized by layout, such as entering focus mode. */
  layoutKey?: string | number
  /** Draw the piece title above the first line. */
  title?: boolean
  /**
   * Tight line spacing, with the line being played pinned to the top of the frame, for a
   * window that shows only a couple of lines.
   */
  compact?: boolean
  /** After each render: the height of a window showing the line being played and the next. */
  onLinesHeight?: (height: number) => void
  /** User-written pencil markings (custom fingerings and short bar notes). */
  annotations?: SheetAnnotations
  /** Note currently selected in pencil-annotation mode. */
  selectedNoteId?: string | null
}

interface Entry {
  gnotes: GraphicalNote[]
  hand: Hand
  beat: number
  pitch: number
  measure: number
  /** For a grace strike, the written note it decorates. */
  anchorBeat?: number
}

const INK = { applyToNoteheads: true, applyToStem: true }

function noteElement(gnote: GraphicalNote): SVGGElement | null {
  const element = (gnote as { getSVGGElement?: () => SVGGElement | null }).getSVGGElement?.()
  return element ?? null
}

/** The drawn cursor is an absolutely placed image next to the SVG, not part of it. */
function cursorImage(cursor: { cursorElement?: unknown }): HTMLElement | null {
  const element = cursor.cursorElement
  return element instanceof HTMLElement ? element : null
}

/**
 * Stand the line on a printed grace note. OSMD steps by bar columns, and a grace note
 * shares its written note's column, so the image must be nudged sideways to the small
 * head; the shift is measured on screen and applied to the image's own left.
 */
function placeCursorOnGrace(image: HTMLElement, gnote: GraphicalNote) {
  const head = noteElement(gnote)
  if (!head || typeof head.getBoundingClientRect !== 'function') return
  const headBox = head.getBoundingClientRect()
  if (headBox.width === 0 && headBox.height === 0) return
  const lineBox = image.getBoundingClientRect()
  const dx = headBox.left + headBox.width / 2 - (lineBox.left + lineBox.width / 2)
  const left = Number.parseFloat(image.style.left)
  if (!Number.isFinite(left) || dx === 0) return
  image.style.left = `${left + dx}px`
}

const SVG_NS = 'http://www.w3.org/2000/svg'
/** How long a wrong key's ghost stays on the sheet. Its fade is in index.css. */
const GHOST_MS = 1000
/** Semitone of each NoteEnum letter, in letter order C D E F G A B. */
const LETTER_SEMITONE = [0, 2, 4, 5, 7, 9, 11]

interface VfStave {
  getYForNote(line: number): number
  getSpacingBetweenLines?(): number
}

interface DrawnHead {
  svg: SVGSVGElement
  /** Centre of the head, in the sheet's own units. */
  x: number
  stave: VfStave
  /** VexFlow notehead line: staff lines are 1 (bottom) to 5 (top). */
  line: number
  /** Printed letter, 0 = C ... 6 = B. */
  letter: number
  fifths: number
  /** Distance between staff lines. */
  space: number
}

/** Where a note's head is drawn, read from the VexFlow note OSMD keeps on it. Null when that is not there. */
function drawnHead(gnote: GraphicalNote): DrawnHead | null {
  const vf = gnote as unknown as {
    vfnote?: [{ getStave?: () => VfStave | undefined }, number]
    vfnoteIndex?: number
    notehead?: () => { line: number }
    getNoteheadSVGs?: () => Element[]
    sourceNote?: { Pitch?: { FundamentalNote: number }; SourceMeasure?: { getKeyInstruction?: (staff: number) => { Key: number } | undefined } }
  }
  try {
    const stave = vf.vfnote?.[0]?.getStave?.()
    const line = vf.notehead?.().line
    const heads = vf.getNoteheadSVGs?.() ?? []
    const head = (heads[vf.vfnoteIndex ?? 0] ?? heads[0]) as SVGGraphicsElement | undefined
    const letter = LETTER_SEMITONE.indexOf(vf.sourceNote?.Pitch?.FundamentalNote ?? -1)
    if (!stave || line == null || !head?.ownerSVGElement || typeof head.getBBox !== 'function' || letter < 0) return null
    const box = head.getBBox()
    return {
      svg: head.ownerSVGElement,
      x: box.x + box.width / 2,
      stave,
      line,
      letter,
      fifths: vf.sourceNote?.SourceMeasure?.getKeyInstruction?.(0)?.Key ?? 0,
      space: stave.getSpacingBetweenLines?.() ?? 10,
    }
  } catch {
    return null
  }
}

function svgElement(name: string, attributes: Record<string, number | string>): SVGElement {
  const element = document.createElementNS(SVG_NS, name)
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value))
  return element
}

/** A faint head with its ledger lines, on the sheet layer, gone after GHOST_MS. It is not a drawn note, so the note mapping never sees it. */
function drawGhost(anchor: DrawnHead, x: number, line: number) {
  const { stave, space } = anchor
  const group = svgElement('g', { class: 'ghost-note', 'aria-hidden': 'true' })
  for (const ledger of ledgerLines(line)) {
    const y = stave.getYForNote(ledger)
    group.appendChild(svgElement('line', { x1: x - space, x2: x + space, y1: y, y2: y }))
  }
  group.appendChild(svgElement('ellipse', { cx: x, cy: stave.getYForNote(line), rx: space * 0.62, ry: space * 0.45 }))
  anchor.svg.appendChild(group)
  window.setTimeout(() => group.remove(), GHOST_MS)
}

/** How long a finger holds a bar before dragging selects bars instead of scrolling. */
const LONG_PRESS_MS = 350

/** Keeps the cursor line clear of the sticky bars that cover the top of the frame. */
function scrollFrame(cursor: HTMLElement) {
  scrollCursorIntoView(cursor)
}

export function ScoreView({ xml, notes, ref, span, onReady, onError, onMeasure, onNote, onMeasureRange, zoom = 1, layoutKey = 0, title = true, compact = false, onLinesHeight, annotations, selectedNoteId = null }: ScoreViewProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null)
  const stepsRef = useRef<(number | null)[]>([])
  /** Real OSMD step for each logical step, once repeats are folded away. */
  const osmdStepsRef = useRef<number[]>([])
  const stepIndexRef = useRef(0)
  /** Cursor steps already walked since the last reset, or -1 when unknown. */
  const walkedRef = useRef(-1)
  const entriesRef = useRef<Map<string, Entry>>(new Map())
  /** The drawn head of each grace note, keyed by measure, written beat and pitch. */
  const graceByKeyRef = useRef<Map<string, GraphicalNote>>(new Map())
  /** The cursor image's own left, before a grace shift moved it, so the next seek can undo it. */
  const cursorBaseLeftRef = useRef<string | null>(null)
  const notesRef = useRef(notes)
  const onReadyRef = useRef(onReady)
  const onErrorRef = useRef(onError)
  const onMeasureRef = useRef(onMeasure)
  const onNoteRef = useRef(onNote)
  const onMeasureRangeRef = useRef(onMeasureRange)
  const spanRef = useRef(span)
  const annotationsRef = useRef(annotations)
  const selectedNoteIdRef = useRef(selectedNoteId)
  const beatRef = useRef<number | null>(null)
  /** The sheet `beatRef` belongs to. */
  const beatXmlRef = useRef(xml)
  const zoomRef = useRef(zoom)
  const compactRef = useRef(compact)
  const onLinesHeightRef = useRef(onLinesHeight)
  compactRef.current = compact
  onLinesHeightRef.current = onLinesHeight
  const fitRef = useRef(1)
  const naturalRef = useRef(0)
  const readyRef = useRef(false)
  /** Bars are being dragged over. The sheet then follows the pointer, not the line. */
  const selectingRef = useRef(false)
  const wireRef = useRef<() => void>(() => {})
  notesRef.current = notes
  zoomRef.current = zoom
  onReadyRef.current = onReady
  onErrorRef.current = onError
  onMeasureRef.current = onMeasure
  onNoteRef.current = onNote
  onMeasureRangeRef.current = onMeasureRange
  spanRef.current = span
  annotationsRef.current = annotations
  selectedNoteIdRef.current = selectedNoteId

  const drawAnnotations = () => {
    const host = hostRef.current
    if (!host) return
    for (const old of host.querySelectorAll('.user-fingering, .user-measure-note')) old.remove()
    const selectedId = selectedNoteIdRef.current
    for (const [id, entry] of entriesRef.current) {
      const on = selectedId != null && id === selectedId
      for (const gnote of entry.gnotes) noteElement(gnote)?.classList.toggle('is-annotate-selected', on)
    }
    const current = annotationsRef.current
    if (!current) return
    for (const [noteId, finger] of Object.entries(current.fingerings)) {
      const entry = entriesRef.current.get(noteId)
      const head = entry ? drawnHead(entry.gnotes[0]) : null
      if (!entry || !head) continue
      const yLine = entry.hand === 'R' ? Math.min(head.line - 1.35, -0.35) : Math.max(head.line + 1.9, 6.2)
      const label = svgElement('text', {
        class: 'user-fingering',
        x: head.x,
        y: head.stave.getYForNote(yLine),
        'text-anchor': 'middle',
        'font-size': head.space * 1.15,
      })
      label.textContent = String(finger)
      head.svg.appendChild(label)
    }
    const measureEntries = Object.entries(current.measureNotes)
    if (measureEntries.length > 0) {
      const firstGroupByMeasure = new Map<number, SVGGraphicsElement>()
      for (const group of host.querySelectorAll<SVGGraphicsElement>('[data-measure]')) {
        const num = Number(group.dataset.measure)
        if (!firstGroupByMeasure.has(num)) firstGroupByMeasure.set(num, group)
      }
      for (const [key, text] of measureEntries) {
        if (!text) continue
        const group = firstGroupByMeasure.get(Number(key))
        if (!group || typeof group.getBBox !== 'function') continue
        const box = group.getBBox()
        const label = svgElement('text', {
          class: 'user-measure-note',
          x: box.x + 4,
          y: box.y - 6,
          'font-size': 11,
        })
        label.textContent = text
        group.appendChild(label)
      }
    }
  }

  const markSpan = () => {
    const selected = spanRef.current
    const low = selected ? Math.min(selected.startBeat, selected.endBeat) : null
    const high = selected ? Math.max(selected.startBeat, selected.endBeat) : null
    for (const entry of entriesRef.current.values()) {
      // A grace strike's beat sits before the written note it decorates, so test its anchor too.
      const anchor = entry.anchorBeat ?? entry.beat
      const on =
        low != null &&
        high != null &&
        Math.max(entry.beat, anchor) >= low - 1e-3 &&
        Math.min(entry.beat, anchor) <= high + 1e-3
      for (const gnote of entry.gnotes) noteElement(gnote)?.classList.toggle('is-practice-note', on)
    }
    markBars(low, high)
  }

  /** Shade the bars of a passage, so a selection shows where it reaches. The whole piece is left plain. */
  const markBars = (low: number | null, high: number | null) => {
    const host = hostRef.current
    if (!host) return
    for (const old of host.querySelectorAll('.bar-mark')) old.remove()
    if (low == null || high == null) return
    const inside = notesRef.current.filter((note) => note.beat >= low - 1e-3 && note.beat <= high + 1e-3)
    if (inside.length === 0 || inside.length === notesRef.current.length) return
    const from = Math.min(...inside.map((note) => note.measure))
    const to = Math.max(...inside.map((note) => note.measure))
    for (const group of host.querySelectorAll<SVGGraphicsElement>('[data-measure]')) {
      const number = Number(group.dataset.measure)
      if (number < from || number > to || typeof group.getBBox !== 'function') continue
      const box = group.getBBox()
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
      rect.setAttribute('class', 'bar-mark')
      rect.setAttribute('x', String(box.x))
      rect.setAttribute('y', String(box.y - 4))
      rect.setAttribute('width', String(box.width))
      rect.setAttribute('height', String(box.height + 8))
      // First child, so it sits behind the notes.
      group.insertBefore(rect, group.firstChild)
    }
  }

  /** The drawn grace head a cursor target belongs to. */
  const graceGraphic = (where: CursorTarget): GraphicalNote | undefined => {
    if (where.localBeat == null) return undefined
    return graceByKeyRef.current.get(`${where.measure}|${Math.round(where.localBeat * 64)}|${where.pitch}`)
  }

  const seek = (beat: number, where?: CursorTarget) => {
    const osmd = osmdRef.current
    const steps = stepsRef.current
    if (!osmd?.cursor || steps.length === 0) return
    const cursor = osmd.cursor
    const image = cursorImage(cursor)
    // Put the image back where OSMD left it before walking again, so a repeated seek
    // to the same grace note does not stack its sideways shift.
    if (image && cursorBaseLeftRef.current != null) {
      image.style.left = cursorBaseLeftRef.current
      cursorBaseLeftRef.current = null
    }
    beatRef.current = beat
    const index = cursorIndexForBeat(steps, beat)
    const stepTarget = osmdStepsRef.current[index] ?? index
    // Playback walks the sheet forwards, so continue from where the cursor already
    // stands instead of rewinding to the first note on every beat. Rewinding would
    // walk up to a few hundred steps per call, which visibly lags behind the music.
    let from = walkedRef.current
    if (from < 0 || from > stepTarget) {
      cursor.hide()
      cursor.reset()
      from = 0
    }
    for (let step = from; step < stepTarget; step += 1) {
      if (cursor.Iterator?.EndReached) break
      cursor.next()
    }
    walkedRef.current = stepTarget
    cursor.show()
    stepIndexRef.current = index
    if (image) {
      // OSMD placed the line on the column; keep that spot and shift off it only for a grace.
      cursorBaseLeftRef.current = image.style.left
      const grace = where?.fromGrace ? graceGraphic(where) : undefined
      if (grace) placeCursorOnGrace(image, grace)
    }
    const element = cursor.cursorElement
    if (element) requestAnimationFrame(() => {
      if (selectingRef.current) return
      if (compactRef.current) pinLineToTop(element)
      else scrollFrame(element)
    })
  }
  const seekRef = useRef(seek)
  seekRef.current = seek

  useImperativeHandle(ref, () => ({
    prepare(hands, beat) {
      for (const entry of entriesRef.current.values()) {
        const active = hands === 'both' || entry.hand === hands
        for (const gnote of entry.gnotes) gnote.setColor(active ? '#241c16' : '#c9bba6', INK)
      }
      markSpan()
      this.setBeat(beat)
    },
    setBeat(beat: number, target?: CursorTarget) {
      seekRef.current(beat, target)
    },
    colorNote(noteId, color) {
      const entry = entriesRef.current.get(noteId)
      if (!entry) return
      for (const gnote of entry.gnotes) {
        gnote.setColor(color, INK)
        noteElement(gnote)?.classList.add('is-colored')
      }
    },
    ghost(pitch) {
      const beat = beatRef.current
      if (beat == null) return
      const onset = (entry: Entry) => entry.anchorBeat ?? entry.beat
      const entries = [...entriesRef.current.values()]
      const here = entries.find((entry) => Math.abs(onset(entry) - beat) < 1e-3)
      if (!here) return
      // Measure from the closest pitch already reached in this bar, so the ghost sits on the nearer staff.
      const anchor = entries
        .filter((entry) => entry.measure === here.measure && onset(entry) <= beat + 1e-3)
        .reduce((best, entry) => (Math.abs(entry.pitch - pitch) < Math.abs(best.pitch - pitch) ? entry : best), here)
      const head = drawnHead(anchor.gnotes[0])
      const column = Math.abs(onset(anchor) - beat) < 1e-3 ? head : drawnHead(here.gnotes[0])
      if (!head || !column) return
      drawGhost(head, column.x, lineFor({ line: head.line, pitch: anchor.pitch, letter: head.letter }, pitch, head.fifths))
    },
    hint(noteIds) {
      for (const old of hostRef.current?.querySelectorAll('.stall-hint') ?? []) old.remove()
      for (const id of noteIds ?? []) {
        const entry = entriesRef.current.get(id)
        const head = entry ? drawnHead(entry.gnotes[0]) : null
        if (!entry || !head) continue
        const label = svgElement('text', {
          class: 'stall-hint',
          x: head.x + head.space * 1.1,
          y: head.stave.getYForNote(head.line) + head.space * 0.4,
          'font-size': head.space * 1.2,
        })
        label.textContent = noteName(entry.pitch)
        head.svg.appendChild(label)
      }
    },
  }))

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let cancelled = false
    let resize: ResizeObserver | null = null
    // A new sheet starts at its first note, not at the beat the last one stopped on.
    if (beatXmlRef.current !== xml) beatRef.current = null
    beatXmlRef.current = xml
    const osmd = new OpenSheetMusicDisplay(host, {
      autoResize: false,
      backend: 'svg',
      drawTitle: title,
      drawSubtitle: false,
      drawComposer: false,
      drawPartNames: false,
      drawPartAbbreviations: false,
      followCursor: false,
      defaultColorMusic: '#241c16',
      defaultColorTitle: '#241c16',
      cursorsOptions: [{ type: CursorType.ThinLeft, color: '#e39b3b', alpha: 0.9, follow: false }],
    })
    osmdRef.current = osmd

    const paint = async () => {
      if (host.clientWidth < 40) {
        await new Promise<void>((resolve) => {
          const observer = new ResizeObserver(() => {
            if (cancelled || host.clientWidth >= 40) {
              observer.disconnect()
              resolve()
            }
          })
          observer.observe(host)
        })
        if (cancelled || host.clientWidth < 40) return
      }
      try {
        await osmd.load(normalizeForOsmd(xml))
        if (compact) {
          // A short window has no page around it, so drop the page margins and pull the
          // lines closer. OSMD still keeps the marks of neighbouring lines from touching.
          const rules = osmd.EngravingRules
          rules.PageTopMargin = 0
          rules.PageTopMarginNarrow = 0
          rules.PageBottomMargin = 1.5
          rules.MinimumDistanceBetweenSystems = 2
          rules.MinSkyBottomDistBetweenSystems = 2
          rules.BetweenStaffDistance = 3.5
        }
        if (cancelled) return
        osmd.Zoom = 1
        osmd.render()
        const drawn = host.querySelector('svg')
        const natural = drawn ? Number.parseFloat(drawn.getAttribute('width') || '') || drawn.getBoundingClientRect().width : 0
        if (natural > 8) {
          naturalRef.current = natural
          fitRef.current = Math.max(0.35, (host.clientWidth - 12) / natural)
          osmd.Zoom = fitRef.current * zoomRef.current
          osmd.render()
        } else {
          const width = host.clientWidth
          fitRef.current = width < 720 ? 0.62 : 0.82
          naturalRef.current = 0
          osmd.Zoom = fitRef.current * zoomRef.current
        }
        if (cancelled || !osmd.cursor) return
        const engage = () => {
          if (cancelled || !osmd.cursor) return
          osmd.FollowCursor = false
          osmd.cursor.CursorOptions = { type: CursorType.ThinLeft, color: '#e39b3b', alpha: 0.9, follow: false }
          const raw: GraphicalNote[][] = []
          osmd.cursor.hide()
          osmd.cursor.reset()
          let guard = 0
          while (osmd.cursor.Iterator && !osmd.cursor.Iterator.EndReached && guard < 8000) {
            raw.push(osmd.cursor.GNotesUnderCursor() ?? [])
            osmd.cursor.next()
            guard += 1
          }
          stepIndexRef.current = 0
          const collected = collectHeads(osmd.Sheet, (note) => osmd.EngravingRules.GNote(note as never))
          // Grace notes are judged as strikes of their own, so the sheet has to know
          // which small head each strike is drawn on. The other printed marks have no
          // head of their own, so only the grace strikes take part in the mapping.
          const drawnNotes = markNotes(notesRef.current, false, true)
          const mapped = mapNotesToHeads(drawnNotes, collected.heads)
          const entries = new Map<string, Entry>()
          const beatByHead = new Map<object, number>()
          for (const [id, keys] of mapped.heads) {
            const gnotes = keys.flatMap((key) => {
              const drawn = collected.graphics.get(key)
              return drawn ? [drawn] : []
            })
            if (gnotes.length === 0) continue
            const note = drawnNotes.find((item) => item.id === id)
            const beat = note?.beat ?? 0
            entries.set(id, { gnotes, hand: note?.hand ?? 'R', beat, pitch: note?.pitch ?? 0, measure: note?.measure ?? 0, ...(note?.anchorBeat != null && { anchorBeat: note.anchorBeat }) })
            const primary = collected.graphics.get(keys[0])
            if (!primary) continue
            // A grace head is drawn in its written note's column, so the step keeps the
            // written beat rather than the lead-in beat that sits ahead of the barline.
            const columnBeat = note?.anchorBeat ?? beat
            beatByHead.set(primary, columnBeat)
            const source = (primary as { sourceNote?: object }).sourceNote
            if (source) beatByHead.set(source, columnBeat)
          }
          entriesRef.current = entries
          // Grace heads share their written note's column, so keep where each one is drawn
          // and let the cursor stand on it while wait mode asks for that small note.
          const graceByKey = new Map<string, GraphicalNote>()
          for (const head of collected.heads) {
            if (!head.grace) continue
            const drawn = collected.graphics.get(head.key)
            if (drawn) graceByKey.set(`${head.measure}|${Math.round(head.localBeat * 64)}|${head.pitch}`, drawn)
          }
          graceByKeyRef.current = graceByKey
          cursorBaseLeftRef.current = null

          // A repeat mark makes the cursor walk the repeated bars a second time,
          // so the beats run 70, 71, 74, then drop back to 51 and climb again.
          // Playback plays the score once, so drop the second pass; otherwise a
          // beat is found on the far side of the rewind and the line leaps over
          // every note in between.
          const walk = foldRepeats(
            raw.map((row) => {
              let beat: number | null = null
              for (const gnote of row) {
                const source = (gnote as { sourceNote?: object }).sourceNote
                const value = beatByHead.get(gnote) ?? (source ? beatByHead.get(source) : undefined)
                if (value == null) continue
                beat = beat == null ? value : Math.min(beat, value)
              }
              return beat
            }),
          )
          stepsRef.current = walk.map((item) => item.beat)
          osmdStepsRef.current = walk.map((item) => item.step)
          for (const [id, entry] of entries) {
            for (const gnote of entry.gnotes) {
              const element = noteElement(gnote)
              if (!element) continue
              element.style.cursor = 'pointer'
              element.addEventListener('click', (event) => {
                event.preventDefault()
                event.stopPropagation()
                onNoteRef.current?.(id, event.shiftKey)
              })
            }
          }
          const measures = osmd.GraphicSheet?.MeasureList ?? []
          // Numbered as the parser numbers bars, so a tapped bar is the bar the notes say.
          const numberOf = measureNumbering((osmd.Sheet?.SourceMeasures ?? []) as unknown as OsmdMeasure[])
          for (const line of measures) {
            for (const measure of line ?? []) {
              const source = measure?.parentSourceMeasure as unknown as OsmdMeasure | undefined
              const svg = measure?.getSVGGElement?.()
              if (!svg || !source) continue
              const number = numberOf(source)
              svg.dataset.measure = String(number)
              svg.style.cursor = 'pointer'
              svg.addEventListener('click', (event) => {
                event.preventDefault()
                onMeasureRef.current?.(number, event.shiftKey)
              })
            }
          }
          markSpan()
          drawAnnotations()
          walkedRef.current = -1
          if (beatRef.current != null) seekRef.current(beatRef.current)
          else {
            // The walk above left the line at the end of the sheet.
            osmd.cursor.reset()
            osmd.cursor.show()
          }
          if (!cancelled) {
            onReadyRef.current({
              matched: entries.size,
              total: drawnNotes.length,
              undrawnIds: mapped.unmatched.filter((item) => item.reason === UNDRAWN_MEASURE).map((item) => item.id),
            })
            onLinesHeightRef.current?.(twoLineHeight(systemBoxes(host)))
          }
        }
        wireRef.current = () => {
          if (cancelled) return
          osmd.Zoom = fitRef.current * zoomRef.current
          osmd.render()
          const sheets = [...host.querySelectorAll(':scope > svg')]
          sheets.slice(0, -1).forEach((node) => node.remove())
          engage()
        }
        host.dataset.osmdLoads = String((Number(host.dataset.osmdLoads) || 0) + 1)
        engage()
        readyRef.current = true
        if (naturalRef.current > 8) {
          resize = new ResizeObserver(() => {
            if (cancelled || naturalRef.current < 8) return
            const next = Math.max(0.35, (host.clientWidth - 12) / naturalRef.current)
            if (Math.abs(next - fitRef.current) < 0.04) return
            fitRef.current = next
            wireRef.current()
          })
          resize.observe(host)
        }
      } catch (error) {
        if (!cancelled) {
          onErrorRef.current(error instanceof Error ? error.message : '这份乐谱画不出来。')
        }
      }
    }

    void paint()
    return () => {
      cancelled = true
      readyRef.current = false
      resize?.disconnect()
      osmdRef.current = null
      entriesRef.current = new Map()
      graceByKeyRef.current = new Map()
      cursorBaseLeftRef.current = null
      stepsRef.current = []
      osmdStepsRef.current = []
      try {
        osmd.dispose()
      } catch {
        // The sheet was already released.
      }
      host.replaceChildren()
    }
  }, [xml, title, compact])

  useEffect(() => {
    markSpan()
  }, [span?.startBeat, span?.endBeat, xml])

  useEffect(() => {
    drawAnnotations()
  }, [annotations, selectedNoteId, xml])

  useEffect(() => {
    if (!readyRef.current) return
    wireRef.current()
  }, [zoom])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let from: number | null = null
    let to = 0
    let selecting = false
    let timer = 0
    let raf = 0
    let x0 = 0
    let y0 = 0
    let x = 0
    let y = 0
    let swallowClick = false
    // By box, not by hit-testing: the blank paper between staff lines belongs to no SVG shape.
    // A finger a little above or below a staff, or between the hands' staves, still counts.
    const barAt = (x: number, y: number) => {
      for (const group of host.querySelectorAll<SVGGraphicsElement>('[data-measure]')) {
        const box = group.getBoundingClientRect()
        if (x >= box.left && x <= box.right && y >= box.top - 24 && y <= box.bottom + 24) return Number(group.dataset.measure)
      }
      return null
    }
    /** Take the selection to the bar nearest the pointer, even between two lines or outside the frame. */
    const extend = (frame: HTMLElement | null) => {
      let at = y
      if (frame) {
        const view = frame.getBoundingClientRect()
        at = Math.min(view.bottom - 1, Math.max(view.top + stickyTopInset(frame, view), y))
      }
      const bars = [...host.querySelectorAll<SVGGraphicsElement>('[data-measure]')].map((group) => {
        const { left, right, top, bottom } = group.getBoundingClientRect()
        return { measure: Number(group.dataset.measure), left, right, top, bottom }
      })
      const bar = nearestBar(bars, x, at)
      if (bar == null || bar === to) return
      to = bar
      report(false)
    }
    /** While selecting, keep the sheet moving when the pointer rests at the top or bottom edge. A wheel scroll extends too. */
    const follow = () => {
      const frame = scrollParent(host)
      if (!frame) return
      let before = performance.now()
      let seen = frame.scrollTop
      // Whole pixels only reach scrollTop on some screens, so the fraction is carried over.
      let owed = 0
      const tick = (now: number) => {
        if (!selecting) return
        const view = frame.getBoundingClientRect()
        const speed = dragScrollSpeed(y, y0, view.top + stickyTopInset(frame, view), view.bottom)
        owed = speed === 0 ? 0 : owed + (speed * Math.min(50, Math.max(0, now - before))) / 1000
        before = now
        const whole = Math.trunc(owed)
        if (whole !== 0) {
          frame.scrollTop += whole
          owed -= whole
        }
        if (frame.scrollTop !== seen) {
          seen = frame.scrollTop
          extend(frame)
        }
        raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    }
    const report = (done: boolean) => {
      if (from != null) onMeasureRangeRef.current?.(Math.min(from, to), Math.max(from, to), done)
    }
    const cancel = () => {
      window.clearTimeout(timer)
      cancelAnimationFrame(raf)
      selecting = false
      selectingRef.current = false
      from = null
      host.classList.remove('is-selecting')
    }
    const begin = (pointerId: number) => {
      selecting = true
      selectingRef.current = true
      host.classList.add('is-selecting')
      if (host.hasPointerCapture?.(pointerId) === false) host.setPointerCapture?.(pointerId)
      navigator.vibrate?.(10)
      report(false)
      follow()
    }
    const down = (event: PointerEvent) => {
      if (event.button > 0 || !onMeasureRangeRef.current) return
      from = barAt(event.clientX, event.clientY)
      if (from == null) return
      to = from
      x = x0 = event.clientX
      y = y0 = event.clientY
      const id = event.pointerId
      if (event.pointerType !== 'mouse') timer = window.setTimeout(() => begin(id), LONG_PRESS_MS)
    }
    const move = (event: PointerEvent) => {
      if (from == null) return
      x = event.clientX
      y = event.clientY
      if (!selecting) {
        if (Math.hypot(event.clientX - x0, event.clientY - y0) < 8) return
        // A finger that moves before the hold is a scroll; a mouse that moves is a drag.
        if (event.pointerType !== 'mouse') return cancel()
        begin(event.pointerId)
      }
      extend(scrollParent(host))
    }
    const up = () => {
      if (selecting) {
        report(true)
        // The release would also click the bar under it, which moves the cursor there.
        swallowClick = true
        window.setTimeout(() => (swallowClick = false), 0)
      }
      cancel()
    }
    const click = (event: MouseEvent) => {
      if (!swallowClick) return
      event.stopPropagation()
      event.preventDefault()
    }
    // Once selecting, a finger's drag must not scroll the frame.
    const touchMove = (event: TouchEvent) => {
      if (selecting) event.preventDefault()
    }
    const menu = (event: Event) => {
      if (from != null) event.preventDefault()
    }
    host.addEventListener('pointerdown', down)
    host.addEventListener('pointermove', move)
    host.addEventListener('pointerup', up)
    host.addEventListener('pointercancel', cancel)
    host.addEventListener('click', click, true)
    host.addEventListener('touchmove', touchMove, { passive: false })
    host.addEventListener('contextmenu', menu)
    return () => {
      cancel()
      host.removeEventListener('pointerdown', down)
      host.removeEventListener('pointermove', move)
      host.removeEventListener('pointerup', up)
      host.removeEventListener('pointercancel', cancel)
      host.removeEventListener('click', click, true)
      host.removeEventListener('touchmove', touchMove)
      host.removeEventListener('contextmenu', menu)
    }
  }, [])

  useEffect(() => {
    if (!readyRef.current) return
    const frame = requestAnimationFrame(() => {
      const host = hostRef.current
      if (!host || naturalRef.current < 8) return
      fitRef.current = Math.max(0.35, (host.clientWidth - 12) / naturalRef.current)
      wireRef.current()
    })
    return () => cancelAnimationFrame(frame)
  }, [layoutKey])

  return <div className="score-host" ref={hostRef} />
}
