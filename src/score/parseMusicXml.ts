import type { Articulation, Hand, Ornament, OrnamentKind, ScoreNote } from '../judge/types'
import { pitchToMidi } from './pitch'
import { readWords, wordTempos, wordWedges, type WordMark } from './expressionWords'

export interface TimeSignature {
  beats: number
  beatType: number
}

/** A printed time signature, and where it takes over. */
export interface TimeSignatureChange extends TimeSignature {
  /** Quarter-note beats from the start of the piece. */
  beat: number
}

/** One printed dynamic, in quarter-note beats from the start of the piece. */
export interface DynamicMark {
  beat: number
  /** MIDI velocity this mark asks for, 1–127. */
  velocity: number
  /** Staff the mark is printed under. Absent means it applies to every staff. */
  staff?: number
}

/** A crescendo or diminuendo hairpin. */
export interface Wedge {
  startBeat: number
  /** Null when the hairpin never printed a stop. */
  endBeat: number | null
  direction: 'crescendo' | 'diminuendo'
  staff?: number
}

/** One sustain-pedal press, from down to up. */
export interface PedalSpan {
  downBeat: number
  upBeat: number | null
  /** Staff the pedal mark is printed under. Playback holds every staff either way. */
  staff?: number
}

/** A printed tempo change, in quarter notes per minute. */
export interface TempoMark {
  beat: number
  bpm: number
  /** Read from a word such as "rit." or "a tempo", not from a printed tempo. */
  implied?: boolean
}

export interface ParsedScore {
  title: string
  notes: ScoreNote[]
  timeSignature: TimeSignature
  /** Every printed time signature in order, so the count-in and the click can follow a change. */
  timeSignatures: TimeSignatureChange[]
  /** Length of the piece in quarter-note beats. */
  totalBeats: number
  dynamics: DynamicMark[]
  wedges: Wedge[]
  pedals: PedalSpan[]
  tempos: TempoMark[]
}

function findChild(element: Element, name: string): Element | null {
  for (const child of element.children) {
    if (child.localName === name) return child
  }
  return null
}

function directText(element: Element, name: string): string | null {
  const child = findChild(element, name)
  const text = child?.textContent?.trim()
  return text ? text : null
}

function hasChild(element: Element, name: string): boolean {
  return findChild(element, name) != null
}

function tieFlags(note: Element): { start: boolean; stop: boolean } {
  let start = false
  let stop = false
  const tags = note.getElementsByTagName('*')
  for (const tag of tags) {
    if (tag.localName !== 'tie' && tag.localName !== 'tied') continue
    const type = tag.getAttribute('type')
    if (type === 'start') start = true
    if (type === 'stop') stop = true
  }
  return { start, stop }
}

function readPitch(note: Element): number | null {
  const pitch = findChild(note, 'pitch')
  if (!pitch) return null
  const step = directText(pitch, 'step')
  const octaveText = directText(pitch, 'octave')
  if (!step || octaveText == null) return null
  const alter = Number(directText(pitch, 'alter') ?? '0')
  return pitchToMidi(step, Number(octaveText), Number.isFinite(alter) ? alter : 0)
}

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const
const LETTER_SEMITONE = [0, 2, 4, 5, 7, 9, 11]
/** Order a key signature adds its sharps in, then its flats. */
const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'] as const
const FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F'] as const

/** Semitone adjustment the key signature puts on each letter. */
function keyAlterations(fifths: number): Map<string, number> {
  const map = new Map<string, number>()
  if (fifths > 0) {
    for (const letter of SHARP_ORDER.slice(0, Math.min(7, fifths))) map.set(letter, 1)
  } else if (fifths < 0) {
    for (const letter of FLAT_ORDER.slice(0, Math.min(7, -fifths))) map.set(letter, -1)
  }
  return map
}

/**
 * The scale step above or below a written pitch, using the key signature so a trill
 * on F in G major alternates with G, not with G flat.
 */
function stepFrom(
  pitch: number,
  fifths: number,
  direction: 1 | -1,
  written?: { step: string; octave: number },
  alter?: number,
): number {
  const alterations = keyAlterations(fifths)
  const pitchClass = ((pitch % 12) + 12) % 12
  // The written step and octave, when the note has them, are what the engraver spelled,
  // so B sharp steps up to C sharp rather than to D.
  const spelled = LETTERS.indexOf((written?.step ?? '') as (typeof LETTERS)[number])
  // MIDI octave 0 starts at C0 = 12, so the printed octave is one less.
  const octave = spelled >= 0 && written ? written.octave : Math.floor(pitch / 12) - 1
  // Otherwise guess the printed letter. An altered note keeps the letter of its
  // natural spelling, which is what the engraver wrote.
  let letterIndex = Math.max(0, spelled)
  let best = spelled >= 0 ? -1 : Infinity
  LETTERS.forEach((letter, index) => {
    if (spelled >= 0) return
    const natural = LETTER_SEMITONE[index] + (alterations.get(letter) ?? 0)
    const distance = Math.abs(((natural - pitchClass + 12) % 12))
    if (distance < best) {
      best = distance
      letterIndex = index
    }
  })
  const nextIndex = (letterIndex + direction + 7) % 7
  const nextOctave = octave + (direction === 1 ? (letterIndex === 6 ? 1 : 0) : letterIndex === 0 ? -1 : 0)
  const nextLetter = LETTERS[nextIndex]
  return (nextOctave + 1) * 12 + LETTER_SEMITONE[nextIndex] + (alter ?? alterations.get(nextLetter) ?? 0)
}

/** Semitones an `accidental-mark` printed with an ornament puts on its neighbour note. */
const ACCIDENTAL_MARK: Record<string, number> = {
  sharp: 1,
  natural: 0,
  flat: -1,
  'double-sharp': 2,
  'sharp-sharp': 2,
  'flat-flat': -2,
  'double-flat': -2,
}

const ORNAMENTS: Record<string, OrnamentKind> = {
  'trill-mark': 'trill',
  mordent: 'mordent',
  'inverted-mordent': 'inverted-mordent',
  turn: 'turn',
  'inverted-turn': 'inverted-turn',
  schleifer: 'schleifer',
}

/** Printed ornament on one note, if any. */
function readOrnament(note: Element, pitch: number, fifths: number): Ornament | undefined {
  const notations = findChild(note, 'notations')
  if (!notations) return undefined
  const group = findChild(notations, 'ornaments')
  if (!group) return undefined
  const kind = [...group.children].map((child) => ORNAMENTS[child.localName]).find(Boolean)
  if (!kind) return undefined
  // A small accidental printed with the ornament overrides the key signature for its
  // neighbour: above the sign for the upper note, below it for the lower one. With no
  // placement it goes on the neighbour the ornament actually uses.
  let upperAlter: number | undefined
  let lowerAlter: number | undefined
  for (const child of group.children) {
    if (child.localName !== 'accidental-mark') continue
    const alter = ACCIDENTAL_MARK[child.textContent?.trim() ?? '']
    if (alter == null) continue
    const placement = child.getAttribute('placement')
    const below = placement ? placement === 'below' : kind === 'mordent' || kind === 'schleifer'
    if (below) lowerAlter = alter
    else upperAlter = alter
  }
  const element = findChild(note, 'pitch')
  const step = element ? directText(element, 'step') : null
  const octave = Number(element ? directText(element, 'octave') : Number.NaN)
  const written = step && Number.isFinite(octave) ? { step, octave } : undefined
  return {
    kind,
    upper: stepFrom(pitch, fifths, 1, written, upperAlter),
    lower: stepFrom(pitch, fifths, -1, written, lowerAlter),
  }
}

/** Number of slashes on a tremolo, which is also its speed. */
function tremoloStrokes(element: Element): number {
  const text = element.textContent?.trim()
  const parsed = Number(text)
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(4, Math.round(parsed)) : 3
}

/**
 * A tremolo printed on one note. `single` shakes the note against itself; `start`
 * and `stop` bracket the two written notes that take turns.
 */
function readTremolo(note: Element): { strokes: number; type: string } | undefined {
  const notations = findChild(note, 'notations')
  if (!notations) return undefined
  const group = findChild(notations, 'ornaments')
  if (!group) return undefined
  const tremolo = findChild(group, 'tremolo')
  if (!tremolo) return undefined
  return { strokes: tremoloStrokes(tremolo), type: tremolo.getAttribute('type') ?? 'single' }
}

/**
 * A wavy line that continues an ornament. A line that starts on this note runs to
 * wherever its `stop` lands, so the note needs the length of the whole line.
 */
function readWavyStart(note: Element): string | undefined {
  const notations = findChild(note, 'notations')
  if (!notations) return undefined
  const group = findChild(notations, 'ornaments')
  if (!group) return undefined
  for (const child of group.children) {
    if (child.localName !== 'wavy-line') continue
    if (child.getAttribute('type') === 'start') return child.getAttribute('number') ?? '1'
  }
  return undefined
}

function readWavyStop(note: Element): string | undefined {
  const notations = findChild(note, 'notations')
  if (!notations) return undefined
  const group = findChild(notations, 'ornaments')
  if (!group) return undefined
  for (const child of group.children) {
    if (child.localName !== 'wavy-line') continue
    if (child.getAttribute('type') === 'stop') return child.getAttribute('number') ?? '1'
  }
  return undefined
}

function handFor(staff: number | null, partIndex: number, partStaves: number): Hand {
  if (partStaves >= 2) return (staff ?? 1) <= 1 ? 'R' : 'L'
  if (staff != null && staff >= 2) return 'L'
  return partIndex === 0 ? 'R' : 'L'
}

/**
 * Printed dynamic symbols as MIDI velocity. The ladder is the one most
 * engravers use: ppp 16 … fff 126, with mf 80 sitting where a neutral
 * keystroke lands.
 */
const DYNAMIC_VELOCITY: Record<string, number> = {
  ppppp: 8,
  pppp: 12,
  ppp: 16,
  pp: 33,
  p: 49,
  mp: 64,
  mf: 80,
  f: 96,
  ff: 112,
  fff: 118,
  ffff: 123,
  fffff: 126,
  sf: 100,
  sfz: 104,
  fp: 96,
  rf: 100,
  rfz: 104,
  sffz: 110,
  fz: 104,
}

const ARTICULATIONS: Record<string, Articulation> = {
  staccato: 'staccato',
  staccatissimo: 'staccatissimo',
  tenuto: 'tenuto',
  accent: 'accent',
  // MusicXML spells these with a hyphen; older exporters dropped it, so keep both.
  'strong-accent': 'marcato',
  strongaccent: 'marcato',
  'detached-legato': 'portato',
  detachedlegato: 'portato',
  'soft-accent': 'soft-accent',
  softaccent: 'soft-accent',
}

/**
 * Which articulation wins when an engraver stacks two. A stack of staccato and
 * tenuto is the printed form of portato, and an accent on top of a length mark
 * keeps the accent because that is the part a listener hears.
 */
const ARTICULATION_RANK: Record<Articulation, number> = {
  marcato: 6,
  accent: 5,
  'soft-accent': 4,
  staccatissimo: 3,
  staccato: 3,
  portato: 2,
  tenuto: 1,
}

/** Printed articulation on one note, from `<notations><articulations>`. */
function readArticulation(note: Element): Articulation | undefined {
  const notations = findChild(note, 'notations')
  if (!notations) return undefined
  const group = findChild(notations, 'articulations')
  if (!group) return undefined
  const found = new Set<Articulation>()
  for (const child of group.children) {
    const kind = ARTICULATIONS[child.localName]
    if (kind) found.add(kind)
  }
  if (found.size === 0) return undefined
  // Staccato and tenuto printed together is the dot-and-line of portato.
  if (found.has('staccato') && found.has('tenuto')) return 'portato'
  let best: Articulation | undefined
  for (const kind of found) {
    if (!best || ARTICULATION_RANK[kind] > ARTICULATION_RANK[best]) best = kind
  }
  return best
}

/** A printed breath mark or caesura: the player lifts the key a hair early. */
function readBreath(note: Element): boolean {
  const notations = findChild(note, 'notations')
  if (!notations) return false
  for (const child of notations.children) {
    if (child.localName === 'breath-mark' || child.localName === 'caesura') return true
  }
  const group = findChild(notations, 'articulations')
  if (!group) return false
  for (const child of group.children) {
    if (child.localName === 'breath-mark' || child.localName === 'caesura') return true
  }
  return false
}

/**
 * Which position this note takes in a rolled chord. `<arpeggiate>` sits on every
 * chord tone, and the roll climbs from the lowest written pitch upward.
 */
function readArpeggio(note: Element): 'up' | 'down' | undefined {
  const notations = findChild(note, 'notations')
  if (!notations) return undefined
  const arpeggiate = findChild(notations, 'arpeggiate')
  if (!arpeggiate) return undefined
  return arpeggiate.getAttribute('direction') === 'down' ? 'down' : 'up'
}

function readFermata(note: Element): boolean {
  const notations = findChild(note, 'notations')
  if (!notations) return false
  for (const child of notations.children) {
    if (child.localName === 'fermata') return true
  }
  return false
}

/** Slur numbers that start and stop on this note. */
function slurEvents(note: Element): { starts: string[]; stops: string[] } {
  const starts: string[] = []
  const stops: string[] = []
  const notations = findChild(note, 'notations')
  if (!notations) return { starts, stops }
  for (const child of notations.children) {
    if (child.localName !== 'slur') continue
    const number = child.getAttribute('number') ?? '1'
    const type = child.getAttribute('type')
    if (type === 'start') starts.push(number)
    if (type === 'stop') stops.push(number)
  }
  return { starts, stops }
}

/**
 * Read one `<direction>`. A direction sits at the current cursor without
 * advancing it, so its beat is the measure start plus whatever is written so far,
 * nudged by the printed `<offset>` when the engraver wanted it later or earlier.
 */
function readDirection(
  direction: Element,
  beat: number,
  divisions: number,
  sink: { dynamics: DynamicMark[]; wedges: Wedge[]; pedals: PedalSpan[]; tempos: TempoMark[]; words: WordMark[] },
  openWedges: Map<string, Wedge>,
  openPedals: Map<string, PedalSpan>,
  openDashes: Map<string, WordMark>,
): void {
  const offsetText = directText(direction, 'offset')
  const offset = offsetText ? (Number(offsetText) || 0) / divisions : 0
  const at = beat + offset
  const staffText = directText(direction, 'staff')
  const staff = staffText ? Number(staffText) : undefined

  // Words such as "rit." or "cresc.", with the dashed line that shows how far they reach.
  const text = [...direction.getElementsByTagName('words')].map((words) => words.textContent ?? '').join(' ')
  const meaning = text.trim() ? readWords(text) : null
  let word: WordMark | undefined
  if (meaning) {
    const tempoPrinted =
      direction.getElementsByTagName('metronome').length > 0 ||
      [...direction.getElementsByTagName('sound')].some((sound) => sound.hasAttribute('tempo'))
    word = { beat: at, meaning, end: null, tempoPrinted }
    if (staff != null) word.staff = staff
    sink.words.push(word)
  }
  for (const dashes of direction.getElementsByTagName('dashes')) {
    const key = dashes.getAttribute('number') ?? '1'
    const type = dashes.getAttribute('type')
    if (type === 'start' && word) openDashes.set(key, word)
    if (type === 'stop') {
      const open = openDashes.get(key)
      if (open && at > open.beat) open.end = at
      openDashes.delete(key)
    }
  }

  for (const sound of direction.getElementsByTagName('sound')) {
    const tempo = Number(sound.getAttribute('tempo'))
    if (Number.isFinite(tempo) && tempo > 0) sink.tempos.push({ beat: at, bpm: tempo })
    const dyn = Number(sound.getAttribute('dynamics'))
    // MusicXML measures sound dynamics against 90 = mf, which is velocity 80.
    if (Number.isFinite(dyn) && dyn > 0) {
      sink.dynamics.push({ beat: at, velocity: Math.round((dyn / 90) * 80), staff })
    }
  }

  for (const metronome of direction.getElementsByTagName('metronome')) {
    const perMinute = Number(directText(metronome, 'per-minute'))
    const unit = directText(metronome, 'beat-unit')
    if (!Number.isFinite(perMinute) || perMinute <= 0) continue
    // Convert to quarter notes per minute so the transport can use it directly.
    const factor = unit === 'half' ? 2 : unit === 'whole' ? 4 : unit === 'eighth' ? 0.5 : unit === '16th' ? 0.25 : 1
    sink.tempos.push({ beat: at, bpm: perMinute * factor })
  }

  for (const dynamics of direction.getElementsByTagName('dynamics')) {
    for (const child of dynamics.children) {
      const velocity = DYNAMIC_VELOCITY[child.localName]
      if (velocity != null) sink.dynamics.push({ beat: at, velocity, staff })
    }
  }

  for (const wedge of direction.getElementsByTagName('wedge')) {
    const type = wedge.getAttribute('type')
    const key = `${staff ?? ''}`
    if (type === 'crescendo' || type === 'diminuendo') {
      // Two hairpins can overlap on one staff (one per hand, or a printed pair). A new
      // start closes whatever was still open, at this beat, rather than leaving it dangling.
      const previous = openWedges.get(key)
      if (previous && at >= previous.startBeat) previous.endBeat = at
      const span: Wedge = { startBeat: at, endBeat: null, direction: type, staff }
      sink.wedges.push(span)
      openWedges.set(key, span)
    } else if (type === 'stop') {
      const open = openWedges.get(key)
      // Some engravers place the stop a hair before the start when two hairpins share a bar,
      // or write a stray stop. A stop can never end a hairpin that has not begun.
      if (open && at >= open.startBeat) {
        open.endBeat = at
        openWedges.delete(key)
      }
    }
  }

  for (const pedal of direction.getElementsByTagName('pedal')) {
    const type = pedal.getAttribute('type')
    const key = `${staff ?? ''}`
    if (type === 'start' || type === 'resume' || type === 'change') {
      // A change lifts the old pedal and presses again on the same beat. A press that a
      // backup places before the open one ends that one where it began, never before.
      const open = openPedals.get(key)
      if (open) {
        open.upBeat = Math.max(at, open.downBeat)
        openPedals.delete(key)
      }
      const span: PedalSpan = { downBeat: at, upBeat: null }
      if (staff != null) span.staff = staff
      sink.pedals.push(span)
      openPedals.set(key, span)
    } else if (type === 'stop') {
      const open = openPedals.get(key)
      // As with hairpins, a lift written after a backup can belong to an earlier pedal and
      // land before the open press; it cannot end a pedal that has not gone down yet.
      if (open && at >= open.downBeat) {
        open.upBeat = at
        openPedals.delete(key)
      }
    }
  }
}

function readTitle(root: Element): string {
  const work = findChild(root, 'work')
  const fromWork = work ? directText(work, 'work-title') : null
  if (fromWork) return fromWork
  const movement = directText(root, 'movement-title')
  return movement ?? 'Untitled'
}

interface MeasureShape {
  /** End of written content within the bar, in quarter-note beats. */
  contentEnd: number
  /** Signature length of the bar, in quarter-note beats. */
  signatureBeats: number
  implicit: boolean
}

/**
 * Measure lengths of one part: how far its written content reaches, and how
 * long its time signature says the bar is.
 */
function measureShapes(part: Element): MeasureShape[] {
  let divisions = 1
  let signature: TimeSignature = { beats: 4, beatType: 4 }
  const measures = [...part.children].filter((element) => element.localName === 'measure')
  return measures.map((measure) => {
    let cursor = 0
    let contentEnd = 0
    for (const element of measure.children) {
      if (element.localName === 'attributes') {
        const divisionText = directText(element, 'divisions')
        if (divisionText) divisions = Number(divisionText) || 1
        const time = findChild(element, 'time')
        if (time) {
          signature = {
            beats: Number(directText(time, 'beats') ?? 4) || 4,
            beatType: Number(directText(time, 'beat-type') ?? 4) || 4,
          }
        }
        continue
      }
      // A backup rewinds to the start of the measure, so the next voice's notes
      // advance the same cursor. The measure's content end is the furthest any
      // voice reaches, not the sum of every voice.
      if (element.localName === 'backup') {
        cursor -= Number(directText(element, 'duration') ?? 0) / divisions
        if (cursor < 0) cursor = 0
        continue
      }
      if (element.localName === 'forward') {
        cursor += Number(directText(element, 'duration') ?? 0) / divisions
        contentEnd = Math.max(contentEnd, cursor)
        continue
      }
      if (element.localName !== 'note') continue
      if (hasChild(element, 'grace')) continue
      if (hasChild(element, 'chord')) continue
      cursor += Number(directText(element, 'duration') ?? 0) / divisions
      contentEnd = Math.max(contentEnd, cursor)
    }
    return {
      contentEnd,
      signatureBeats: signature.beats * (4 / signature.beatType),
      implicit: measure.getAttribute('implicit') === 'yes',
    }
  })
}

/**
 * Partwise MusicXML → note model.
 * Rests are skipped, tied continuations extend the first note, staff 1 is the
 * right hand and staff 2 is the left. This is the only MusicXML reader; OSMD
 * is used later just to draw the page.
 *
 * OSMD engraves every part on one shared measure timeline: a bar is as long as
 * the longest part's bar. The parser mirrors that so a part whose bar content
 * differs (a pickup, an overfull bar) cannot drift its beats away from the
 * cursor's clock. Drift is what made eighth-note onsets land on the previous
 * beat in scores where the hands disagreed about a bar.
 */
export function parseMusicXml(xml: string): ParsedScore {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.querySelector('parsererror')) {
    throw new Error('That file is not valid XML.')
  }
  const root = doc.documentElement
  if (root.localName === 'score-timewise') {
    throw new Error('Timewise MusicXML is not supported. Export a partwise .musicxml file.')
  }
  if (root.localName !== 'score-partwise') {
    throw new Error('Choose a MusicXML score (.musicxml, .xml, or .mxl).')
  }

  const title = readTitle(root)
  const notes: ScoreNote[] = []
  const dynamics: DynamicMark[] = []
  const wedges: Wedge[] = []
  const pedals: PedalSpan[] = []
  const tempos: TempoMark[] = []
  const words: WordMark[] = []
  let nextId = 1
  let timeSignature: TimeSignature = { beats: 4, beatType: 4 }
  const timeSignatures: TimeSignatureChange[] = []
  let sawTime = false
  let totalBeats = 0
  let nextSlur = 1

  const parts = [...root.children].filter((element) => element.localName === 'part')
  const shapesByPart = parts.map((part) => measureShapes(part))

  // Shared bar starts: each bar is as long as the longest part's bar, and a bar
  // any part marks implicit is treated as a pickup (its written content only).
  const barCount = shapesByPart.reduce((max, list) => Math.max(max, list.length), 0)
  const barLengths: number[] = []
  const sharedStarts: number[] = []
  for (let index = 0; index < barCount; index += 1) {
    barLengths.push(barLength(shapesByPart, index))
    sharedStarts.push(index === 0 ? 0 : sharedStarts[index - 1] + barLengths[index - 1])
  }
  totalBeats = barCount === 0 ? 0 : sharedStarts[barCount - 1] + barLengths[barCount - 1]

  /** Hairpins and pedals left open per part, closed at the end of the score. */
  const openByPart: { wedges: Map<string, Wedge>; pedals: Map<string, PedalSpan> }[] = []

  parts.forEach((part, partIndex) => {
    let divisions = 1
    let partStaves = 1
    let signature: TimeSignature = { beats: 4, beatType: 4 }
    /** Sharps (positive) or flats (negative) in force, so ornaments stay diatonic. */
    let fifths = 0
    /**
     * Attacks waiting for their tie stop, keyed by staff, voice and pitch. One key can hold several
     * notes: an engraver may tie the same pitch twice in a bar and only close the first, and a stop then
     * belongs to the note it follows, not to whichever start was written last.
     */
    const openTies = new Map<string, ScoreNote[]>()
    const openSlurs = new Map<string, number>()
    const openWedges = new Map<string, Wedge>()
    const openPedals = new Map<string, PedalSpan>()
    const openDashes = new Map<string, WordMark>()
    openByPart.push({ wedges: openWedges, pedals: openPedals })
    /** Grace pitches waiting for the next real note, keyed by staff and voice. */
    const pendingGraces = new Map<string, { pitches: number[]; steps: number[] }>()
    /** Tremolo marks waiting to be paired with the note on the other side of the shake. */
    const tremoloMarks: { note: ScoreNote; strokes: number; type: string }[] = []
    /** Notes a `<arpeggiate>` printed on, grouped into rolls once the part is read. */
    const arpeggioMarks: { note: ScoreNote; direction: 'up' | 'down' }[] = []
    /** Wavy lines still running, keyed by staff, voice and line number. */
    const openWavy = new Map<string, { note: ScoreNote; beat: number }>()
    const measures = [...part.children].filter((element) => element.localName === 'measure')
    /** Where this part's notes begin in the shared list, so rolls only gather this part's notes. */
    const partNoteStart = notes.length
    const firstRaw = measures[0]?.getAttribute('number')
    const firstNumber = firstRaw == null ? Number.NaN : Number(firstRaw)
    const endingOffset = Number.isFinite(firstNumber) && firstNumber === 0 ? 0 : 1

    measures.forEach((measure, measureIndex) => {
      let local = 0
      let lastStart = 0
      const rawNumber = measure.getAttribute('number')
      const parsedNumber = rawNumber == null ? Number.NaN : Number(rawNumber)
      // "X1" is an alternate ending. OSMD numbers that bar by its position, not by a printed number.
      const measureNumber = Number.isFinite(parsedNumber) ? parsedNumber : measureIndex + endingOffset
      const measureStart = sharedStarts[measureIndex] ?? 0
      const sink = { dynamics, wedges, pedals, tempos, words }

      for (const element of measure.children) {
        if (element.localName === 'attributes') {
          const divisionText = directText(element, 'divisions')
          if (divisionText) divisions = Number(divisionText) || 1
          const stavesText = directText(element, 'staves')
          if (stavesText) partStaves = Number(stavesText) || 1
          const key = findChild(element, 'key')
          if (key) {
            const fifthsText = directText(key, 'fifths')
            if (fifthsText != null) {
              const parsed = Number(fifthsText)
              if (Number.isFinite(parsed)) fifths = parsed
            }
          }
          const time = findChild(element, 'time')
          if (time) {
            signature = {
              beats: Number(directText(time, 'beats') ?? 4) || 4,
              beatType: Number(directText(time, 'beat-type') ?? 4) || 4,
            }
            if (!sawTime) {
              timeSignature = signature
              sawTime = true
            }
            // A metre change is printed where it takes over, so the click and the
            // count-in can follow the piece instead of assuming one metre throughout.
            if (partIndex === 0) {
              const previous = timeSignatures[timeSignatures.length - 1]
              if (
                !previous ||
                previous.beats !== signature.beats ||
                previous.beatType !== signature.beatType ||
                previous.beat < measureStart - 1e-6
              ) {
                timeSignatures.push({ ...signature, beat: measureStart })
              }
            }
          }
          continue
        }

        if (element.localName === 'direction') {
          readDirection(element, measureStart + local, divisions, sink, openWedges, openPedals, openDashes)
          continue
        }

        if (element.localName === 'backup') {
          local -= Number(directText(element, 'duration') ?? 0) / divisions
          if (local < 0) local = 0
          continue
        }

        if (element.localName === 'forward') {
          local += Number(directText(element, 'duration') ?? 0) / divisions
          continue
        }

        if (element.localName !== 'note') continue

        const staffText = directText(element, 'staff')
        const staff = staffText ? Number(staffText) : null
        const voice = directText(element, 'voice') ?? '1'
        const grace = hasChild(element, 'grace')

        if (grace) {
          // A grace note has no duration and does not move the cursor. Collect it
          // so the next real attack can play it just ahead of its beat.
          if (hasChild(element, 'rest') || hasChild(element, 'unpitched') || hasChild(element, 'cue')) continue
          const gracePitch = readPitch(element)
          if (gracePitch == null) continue
          const key = `${staff ?? partIndex}|${voice}`
          const list = pendingGraces.get(key) ?? { pitches: [], steps: [] }
          // A grace with <chord/> sounds together with the grace before it, so it shares that strike.
          const last = list.steps[list.steps.length - 1]
          list.steps.push(last == null ? 0 : hasChild(element, 'chord') ? last : last + 1)
          list.pitches.push(gracePitch)
          pendingGraces.set(key, list)
          continue
        }

        const chord = hasChild(element, 'chord')
        const duration = Number(directText(element, 'duration') ?? 0) / divisions
        const start = chord ? lastStart : local
        if (!chord) {
          lastStart = local
          local += duration
        }

        if (hasChild(element, 'rest') || hasChild(element, 'unpitched') || hasChild(element, 'cue')) {
          continue
        }

        const pitch = readPitch(element)
        if (pitch == null) continue
        const hand = handFor(staff, partIndex, partStaves)
        const ties = tieFlags(element)
        const staffKey = staff ?? (partIndex === 0 ? 1 : 2)
        const tieKey = `${staffKey}|${voice}|${pitch}`
        // A tie stop with no voice (or the wrong voice) still continues the open
        // attack of that pitch. It is not a new note the player has to strike.
        // A stop closes the earliest attack still waiting: the note it follows is written
        // before the stop, and taking the latest one would hand a later tie the wrong start.
        const openKey = ties.stop
          ? openTies.has(tieKey)
            ? tieKey
            : [...openTies.keys()].find((key) => key.endsWith(`|${pitch}`) && key.startsWith(`${staffKey}|`))
          : undefined

        if (ties.stop && openKey) {
          const waiting = openTies.get(openKey)
          const existing = waiting?.shift()
          if (existing) {
            existing.duration += duration
            // A tie continues the same sound, so it keeps the first attack's marks.
            if (readFermata(element)) existing.fermata = true
          }
          if (!ties.start) {
            if (waiting && waiting.length > 0) openTies.set(openKey, waiting)
            else openTies.delete(openKey)
          }
          continue
        }

        const slurs = slurEvents(element)
        const slurKey = `${staffKey}|${voice}`
        let slurId: number | undefined
        for (const number of slurs.starts) {
          slurId = nextSlur++
          openSlurs.set(`${slurKey}|${number}`, slurId)
        }
        for (const number of slurs.stops) {
          const key = `${slurKey}|${number}`
          const open = openSlurs.get(key)
          if (open != null) {
            slurId = open
            openSlurs.delete(key)
          }
        }

        const graceKey = `${staff ?? partIndex}|${voice}`
        const graces = pendingGraces.get(graceKey)
        if (graces && !chord) pendingGraces.delete(graceKey)

        const note: ScoreNote = {
          id: `n${nextId++}`,
          pitch,
          beat: measureStart + start,
          duration,
          hand,
          measure: measureNumber,
          voice,
          localBeat: start,
        }
        if (staff != null) note.staff = staff
        const articulation = readArticulation(element)
        if (articulation) note.articulation = articulation
        if (slurId != null) note.slur = slurId
        if (readFermata(element)) note.fermata = true
        if (readBreath(element)) note.breath = true
        if (graces && graces.pitches.length > 0 && !chord) {
          note.graces = [...graces.pitches]
          if (graces.steps.some((step, index) => step !== index)) note.graceSteps = [...graces.steps]
        }
        const ornament = readOrnament(element, pitch, fifths)
        if (ornament) note.ornament = ornament
        // A single note can carry its own loudness, which outranks the dynamic in force.
        const noteDynamics = Number(element.getAttribute('dynamics'))
        if (Number.isFinite(noteDynamics) && noteDynamics > 0) {
          // MusicXML measures a printed dynamics value against 90 = mf, which is velocity 80.
          note.dynamics = Math.min(127, Math.max(1, Math.round((noteDynamics / 90) * 80)))
        }
        const tremolo = readTremolo(element)
        notes.push(note)
        if (tremolo) tremoloMarks.push({ note, ...tremolo })
        const arpeggio = readArpeggio(element)
        if (arpeggio) arpeggioMarks.push({ note, direction: arpeggio })
        const wavyStart = readWavyStart(element)
        if (wavyStart) openWavy.set(`${staffKey}|${voice}|${wavyStart}`, { note, beat: measureStart + start })
        const wavyStop = readWavyStop(element)
        if (wavyStop) {
          const key = `${staffKey}|${voice}|${wavyStop}`
          const open = openWavy.get(key)
          if (open) {
            const length = measureStart + start - open.beat
            // A wavy line on its own note is the same as no line at all.
            if (length > 1e-3 && open.note.ornament) open.note.ornament.span = length
            openWavy.delete(key)
          }
        }
        if (ties.start) openTies.set(tieKey, [...(openTies.get(tieKey) ?? []), note])
      }
    })

    // A wavy line that never printed its stop runs to the end of the part.
    for (const open of openWavy.values()) {
      const length = totalBeats - open.beat
      if (length > 1e-3 && open.note.ornament) open.note.ornament.span = length
    }
    openWavy.clear()

    pairTremolos(tremoloMarks)
    assignArpeggios(arpeggioMarks, notes.slice(partNoteStart))
  })

  // A hairpin or pedal still open at the end holds to the last written beat.
  for (const part of openByPart) {
    for (const wedge of part.wedges.values()) wedge.endBeat = totalBeats
    for (const pedal of part.pedals.values()) pedal.upBeat = totalBeats
  }

  dynamics.sort((a, b) => a.beat - b.beat)
  wedges.push(...wordWedges(words, dynamics, wedges, totalBeats))
  wedges.sort((a, b) => a.startBeat - b.startBeat)
  pedals.sort((a, b) => a.downBeat - b.downBeat)
  const allTempos = wordTempos(words, tempos, totalBeats)

  return { title, notes, timeSignature, timeSignatures, totalBeats, dynamics, wedges, pedals, tempos: allTempos }
}

/**
 * Pair the two halves of a two-note tremolo. `<tremolo type="start">` sits on the
 * first written note and `type="stop"` on the second; the pair shakes for the sum
 * of their written lengths, and only the first one plays the shake.
 */
function pairTremolos(marks: { note: ScoreNote; strokes: number; type: string }[]): void {
  // Several tremolos with the same stroke count can be open at once, so each start
  // waits in a queue and a stop closes the earliest one.
  const open = new Map<number, { note: ScoreNote; strokes: number; type: string }[]>()
  for (const mark of marks) {
    if (mark.type === 'single') {
      mark.note.tremolo = { strokes: mark.strokes, kind: 'single' }
      continue
    }
    if (mark.type === 'start') {
      const queue = open.get(mark.strokes)
      if (queue) queue.push(mark)
      else open.set(mark.strokes, [mark])
      continue
    }
    if (mark.type !== 'stop') continue
    const queue = open.get(mark.strokes)
    const start = queue?.shift()
    if (!start) continue
    if (queue && queue.length === 0) open.delete(mark.strokes)
    const first = start.note
    const second = mark.note
    const span = Math.max(first.duration, second.beat + second.duration - first.beat)
    first.tremolo = {
      strokes: mark.strokes,
      kind: 'between',
      partner: second.pitch,
      span,
      role: 'primary',
    }
    // The partner's written attack is already one of the alternations, so it is not
    // a note of its own any more: the first note's shake covers it.
    second.tremolo = { strokes: mark.strokes, kind: 'between', partner: first.pitch, span, role: 'answer' }
  }
  // A start with no stop is still a shake; treat it as shaking its own pitch.
  for (const queue of open.values()) {
    for (const mark of queue) mark.note.tremolo = { strokes: mark.strokes, kind: 'single' }
  }
}

/**
 * Number the tones of each rolled chord. `<arpeggiate>` is usually printed on the
 * chord's first note only, so the roll is the run of notes that share its beat.
 */
function assignArpeggios(
  marks: { note: ScoreNote; direction: 'up' | 'down' }[],
  partNotes: readonly ScoreNote[],
): void {
  const byBeat = new Map<string, ScoreNote[]>()
  for (const note of partNotes) {
    const key = `${note.beat}|${note.staff ?? 0}|${note.voice ?? ''}`
    const list = byBeat.get(key)
    if (list) list.push(note)
    else byBeat.set(key, [note])
  }
  for (const mark of marks) {
    const key = `${mark.note.beat}|${mark.note.staff ?? 0}|${mark.note.voice ?? ''}`
    const group = byBeat.get(key) ?? [mark.note]
    // A mark on a single note is a stray: a roll needs at least two tones.
    if (group.length < 2) continue
    const ordered = [...group].sort((a, b) =>
      mark.direction === 'up' ? a.pitch - b.pitch : b.pitch - a.pitch,
    )
    ordered.forEach((note, index) => {
      note.arpeggio = { index, count: ordered.length, direction: mark.direction }
    })
  }
}

/** Length of the shared bar `index`, in quarter-note beats. */
function barLength(shapesByPart: MeasureShape[][], index: number): number {
  let content = 0
  let signature = 0
  let implicit = false
  for (const list of shapesByPart) {
    const shape = list[index]
    if (!shape) continue
    content = Math.max(content, shape.contentEnd)
    signature = Math.max(signature, shape.signatureBeats)
    implicit = implicit || shape.implicit
  }
  return implicit ? content : Math.max(content, signature)
}

export function quarterBeatsPerMeasure(time: TimeSignature): number {
  return time.beats * (4 / time.beatType)
}

/** Length of one bar at `beat`, following any printed metre change before it. */
export function quarterBeatsPerMeasureAt(
  changes: readonly TimeSignatureChange[],
  beat: number,
  fallback: TimeSignature,
): number {
  let found: TimeSignature = fallback
  for (const change of changes) {
    if (change.beat > beat + 1e-6) break
    found = change
  }
  return quarterBeatsPerMeasure(found)
}
