/**
 * Where a key that was played by mistake sits on the staff, so the sheet can show it as a
 * faint notehead next to the note that was asked for.
 *
 * Lines follow VexFlow's notehead lines: the five staff lines are 1 (bottom) to 5 (top), and
 * each letter step moves half a line.
 */

/** Semitone of each letter C D E F G A B above C. */
const LETTER_SEMITONE = [0, 2, 4, 5, 7, 9, 11] as const

/** Letter steps from C-1, for a pitch spelled with this letter (0 = C ... 6 = B). */
export function letterStep(pitch: number, letter: number): number {
  // Rounding keeps an altered spelling in its letter's octave: C flat 4 (59) and B sharp 3 (60).
  return Math.round((pitch - LETTER_SEMITONE[letter]) / 12) * 7 + letter
}

/**
 * The letter a played key is read as. A white key is its own letter. A black key reads as a
 * sharp in a key with sharps (or none) and as a flat in a key with flats.
 */
export function spellLetter(pitch: number, fifths: number): number {
  const semitone = ((pitch % 12) + 12) % 12
  const natural = LETTER_SEMITONE.indexOf(semitone as (typeof LETTER_SEMITONE)[number])
  if (natural >= 0) return natural
  const letter = fifths < 0 ? semitone + 1 : semitone - 1
  return LETTER_SEMITONE.indexOf(letter as (typeof LETTER_SEMITONE)[number])
}

/** A drawn note to measure from: its staff line, MIDI pitch, and printed letter. */
export interface DrawnAnchor {
  line: number
  pitch: number
  letter: number
}

/** The staff line of a played pitch, counted from a drawn note on the same staff. */
export function lineFor(anchor: DrawnAnchor, pitch: number, fifths: number): number {
  const steps = letterStep(pitch, spellLetter(pitch, fifths)) - letterStep(anchor.pitch, anchor.letter)
  return anchor.line + steps / 2
}

/** The ledger lines a head on this line needs between it and the staff. */
export function ledgerLines(line: number): number[] {
  const lines: number[] = []
  for (let ledger = 6; ledger <= line; ledger += 1) lines.push(ledger)
  for (let ledger = 0; ledger >= line; ledger -= 1) lines.push(ledger)
  return lines
}
