import type { DynamicMark, TempoMark, Wedge } from './parseMusicXml'

/** What a printed word asks of the tempo. */
export type TempoWord = 'slower' | 'faster' | 'resume' | 'primo'

/** What a printed word such as "rit." or "cresc." means for playback. */
export interface WordMeaning {
  tempo?: TempoWord
  /** Tempo the ramp ends on, as a share of the tempo it starts from. */
  amount?: number
  dynamic?: 'crescendo' | 'diminuendo'
}

/** One printed word placed in the score. */
export interface WordMark {
  beat: number
  staff?: number
  meaning: WordMeaning
  /** Where its dashed line stops, when the engraver drew one. */
  end: number | null
  /** The same direction already carries a playback tempo, so the word adds nothing. */
  tempoPrinted: boolean
}

/** A ramp with no dashed line and no later tempo mark is spread over this many beats. */
const RAMP_BEATS = 4
/** A slowed or hurried tempo that no "a tempo" undoes snaps back this many beats after the ramp. */
const HOLD_BEATS = 8
/** Ramps move in steps this long, so the step-wise tempo plan can carry them. */
const RAMP_STEP = 0.5
/** A crescendo word that never reaches another dynamic runs this far. */
const SWELL_BEATS = 16
/** Reference tempo for a score that prints none. Playback rescales it to the player's tempo. */
const NOMINAL_BPM = 100

const SLOWER = /\b(rit|riten|ritard|rall|rallent|allarg|retenu|en retenant|cedez|slentando|calando|morendo|smorz|perdendosi)/
const FASTER = /\b(accel|string|stretto|incalzando|animando|en animant|en pressant|pressez|serrez)/
const PRIMO = /\btempo (i|1|primo)\b|\b1[°o]? ?tempo\b|\b(1er|premier) mouv/
const RESUME = /\b(a|in) tempo\b|\bau mouv/
const CRESC = /\b(cresc|en augmentant)/
const DIM = /\b(dim|decresc|morendo|smorz|calando|perdendosi)/

/** Read the tempo and dynamic a word asks for, or null when it asks for neither. */
export function readWords(text: string): WordMeaning | null {
  const words = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
  const meaning: WordMeaning = {}
  if (PRIMO.test(words)) meaning.tempo = 'primo'
  else if (RESUME.test(words)) meaning.tempo = 'resume'
  else if (SLOWER.test(words) || FASTER.test(words)) {
    const slower = SLOWER.test(words)
    const much = /\b(molto|tres|assai)\b/.test(words)
    const little = /\b(poco|un peu)\b/.test(words) && !/poco a poco/.test(words)
    const step = much ? 0.3 : little ? 0.12 : 0.2
    meaning.tempo = slower ? 'slower' : 'faster'
    meaning.amount = slower ? 1 - step : 1 + step
  }
  if (CRESC.test(words)) meaning.dynamic = 'crescendo'
  else if (DIM.test(words)) meaning.dynamic = 'diminuendo'
  return meaning.tempo || meaning.dynamic ? meaning : null
}

function staffMatches(a: number | undefined, b: number | undefined): boolean {
  return a == null || b == null || a === b
}

/**
 * Hairpins for "cresc." and "dim." words. Each runs to its dashed line's end, or
 * else to the next dynamic, hairpin or dynamic word on its staff. A word a
 * hairpin already draws is left out, so the swell is not counted twice.
 */
export function wordWedges(
  marks: readonly WordMark[],
  dynamics: readonly DynamicMark[],
  hairpins: readonly Wedge[],
  totalBeats: number,
): Wedge[] {
  const words = marks.filter((mark) => mark.meaning.dynamic)
  const out: Wedge[] = []
  for (const mark of words) {
    const beat = mark.beat
    const doubled = hairpins.some(
      (wedge) =>
        staffMatches(wedge.staff, mark.staff) &&
        wedge.startBeat <= beat + 1 &&
        (wedge.endBeat ?? Infinity) >= beat - 1e-3,
    )
    if (doubled) continue
    const later = [
      ...dynamics.filter((d) => staffMatches(d.staff, mark.staff)).map((d) => d.beat),
      ...hairpins.filter((w) => staffMatches(w.staff, mark.staff)).map((w) => w.startBeat),
      ...words.filter((w) => w !== mark && staffMatches(w.staff, mark.staff)).map((w) => w.beat),
    ].filter((at) => at > beat + 1e-3)
    // ponytail: with no dynamic ahead the swell stops after SWELL_BEATS and the old dynamic returns,
    // as an unresolved hairpin does; carry the reached level forward if that ever sounds wrong.
    const end = mark.end != null && mark.end > beat ? mark.end : Math.min(...later, beat + SWELL_BEATS, totalBeats)
    if (end <= beat + 1e-3) continue
    const wedge: Wedge = { startBeat: beat, endBeat: end, direction: mark.meaning.dynamic! }
    if (mark.staff != null) wedge.staff = mark.staff
    out.push(wedge)
  }
  return out
}

/**
 * The printed tempos with "rit.", "accel.", "a tempo" and "Tempo I" written into
 * them. A ramp steps from the tempo in force to its share of it, over its dashed
 * line or until the next tempo mark, and holds there until "a tempo" or a printed
 * tempo. Every added mark is `implied`, and a score with no printed tempo gets a
 * nominal one at beat 0 so playback can still scale the ramps to the player's tempo.
 */
export function wordTempos(marks: readonly WordMark[], printed: readonly TempoMark[], totalBeats: number): TempoMark[] {
  const words: WordMark[] = []
  for (const mark of [...marks].sort((a, b) => a.beat - b.beat)) {
    if (!mark.meaning.tempo || mark.tempoPrinted) continue
    // Several staves or parts often print the same word on the same beat.
    const twin = words.find((w) => w.meaning.tempo === mark.meaning.tempo && Math.abs(w.beat - mark.beat) < 0.5)
    if (!twin) words.push(mark)
  }
  const sortedPrinted = [...printed].sort((a, b) => a.beat - b.beat)
  if (words.length === 0) return sortedPrinted

  const primo = sortedPrinted[0]?.bpm ?? NOMINAL_BPM
  const out: TempoMark[] = sortedPrinted.map((mark) => ({ ...mark }))
  if (sortedPrinted.length === 0 || sortedPrinted[0].beat > 1e-6) out.push({ beat: 0, bpm: primo, implied: true })

  const eventBeats = [...sortedPrinted.map((m) => m.beat), ...words.map((w) => w.beat)].sort((a, b) => a - b)
  const nextEvent = (beat: number) => eventBeats.find((at) => at > beat + 1e-3)

  let printedIndex = 0
  let current = primo
  /** The tempo "a tempo" goes back to: the last one printed or restored. */
  let steady = primo
  for (const word of words) {
    while (printedIndex < sortedPrinted.length && sortedPrinted[printedIndex].beat <= word.beat + 1e-3) {
      current = steady = sortedPrinted[printedIndex].bpm
      printedIndex += 1
    }
    const beat = word.beat
    const kind = word.meaning.tempo
    if (kind === 'resume' || kind === 'primo') {
      if (kind === 'primo') steady = primo
      current = steady
      out.push({ beat, bpm: steady, implied: true })
      continue
    }
    const following = nextEvent(beat)
    const end =
      word.end != null && word.end > beat ? word.end : Math.min(following ?? Infinity, beat + RAMP_BEATS, totalBeats)
    if (end <= beat + 1e-3) continue
    const from = current
    const to = from * (word.meaning.amount ?? 1)
    const steps = Math.max(1, Math.ceil((end - beat) / RAMP_STEP))
    for (let i = 0; i < steps; i += 1) {
      out.push({ beat: beat + ((end - beat) * i) / steps, bpm: from + ((to - from) * (i + 1)) / steps, implied: true })
    }
    current = to
    // A rit. nobody undoes would leave the rest of the piece slow; play on in tempo after a while.
    const back = end + HOLD_BEATS
    const afterRamp = eventBeats.find((at) => at > end - 1e-3)
    if ((afterRamp == null || afterRamp > back) && back < totalBeats - 1e-3) {
      out.push({ beat: back, bpm: steady, implied: true })
      current = steady
    }
  }
  // On a shared beat the printed tempo goes last, so it is the one that holds.
  return out.sort((a, b) => a.beat - b.beat || Number(b.implied ?? false) - Number(a.implied ?? false))
}
