import type { PerformedNote } from '../audio/performance'
import type { HandSelection } from '../modes/hands'

/** `full` plays the whole piece, `other` only the hand not being played. */
export type MusicMode = 'full' | 'other' | 'off'

export const MUSIC_MODES: readonly MusicMode[] = ['full', 'other', 'off']

/** How loud the player's own hand plays in `full`, so their keys stand out on top of it. */
export const OWN_HAND_GAIN = 0.55

/**
 * The notes the game plays by itself during a run. As in a rhythm game, the song keeps
 * going whether the player hits or misses, so it does not wait on any judgement.
 */
export function songNotes(performed: readonly PerformedNote[], hands: HandSelection, mode: MusicMode): PerformedNote[] {
  if (mode === 'off') return []
  const own = (note: PerformedNote) => hands === 'both' || note.hand === hands
  if (mode === 'other') return performed.filter((note) => !own(note))
  return performed.map((note) => (own(note) ? { ...note, velocity: note.velocity * OWN_HAND_GAIN } : note))
}
