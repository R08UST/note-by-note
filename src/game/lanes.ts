import type { Hand, ScoreNote } from '../judge/types'

/**
 * Keyboard play in 游戏: each hand gets four lanes instead of the piano. The lanes are
 * drawn as white keys, so the stage and the keybed need no special case: C4 to F4 for
 * the left hand and G4 to C5 for the right.
 */
export const LANE_PITCHES: Record<Hand, readonly number[]> = { L: [60, 62, 64, 65], R: [67, 69, 71, 72] }

/** The top row and the home row both work, so a player can rest on F and J. */
const LANE_KEYS: [string, string, number][] = [
  ['KeyQ', 'KeyA', 60],
  ['KeyW', 'KeyS', 62],
  ['KeyE', 'KeyD', 64],
  ['KeyR', 'KeyF', 65],
  ['KeyU', 'KeyJ', 67],
  ['KeyI', 'KeyK', 69],
  ['KeyO', 'KeyL', 71],
  ['KeyP', 'Semicolon', 72],
]

const byCode = new Map(LANE_KEYS.flatMap(([top, home, pitch]) => [[top, pitch], [home, pitch]] as const))
const labels = new Map(LANE_KEYS.map(([top, , pitch]) => [pitch, top.slice(3)]))

export function laneForCode(code: string): number | undefined {
  return byCode.get(code)
}

export function laneLabel(pitch: number): string | undefined {
  return labels.get(pitch)
}

/** The keybed range that shows the lanes of the hands being played. */
export function laneBounds(hands: Hand | 'both'): { low: number; high: number } {
  const lanes = hands === 'both' ? [...LANE_PITCHES.L, ...LANE_PITCHES.R] : LANE_PITCHES[hands]
  return { low: lanes[0], high: lanes[lanes.length - 1] }
}

/**
 * Folds each hand onto its four lanes. A chord keeps one note, the top one in the right
 * hand and the bottom one in the left, so every attack is one key. The lane follows the
 * melody's direction: up a step moves one lane right, a leap of a fourth or more moves
 * two, and a repeated pitch stays put. Note ids are kept, so the sheet still colours.
 */
// ponytail: contour only, so a long scale piles up on the edge lane. Re-centre on phrase starts if that feels wrong.
export function laneChart(notes: readonly ScoreNote[]): ScoreNote[] {
  const out: ScoreNote[] = []
  for (const hand of ['L', 'R'] as const) {
    const lanes = LANE_PITCHES[hand]
    const sorted = notes
      .filter((note) => note.hand === hand)
      .sort((a, b) => a.beat - b.beat || (hand === 'R' ? b.pitch - a.pitch : a.pitch - b.pitch))
    let lane = lanes.length >> 1
    let prev: ScoreNote | undefined
    for (const note of sorted) {
      if (prev && Math.abs(note.beat - prev.beat) < 1e-3) continue
      if (prev) {
        const step = note.pitch - prev.pitch
        const move = Math.sign(step) * (Math.abs(step) >= 5 ? 2 : 1)
        lane = Math.min(lanes.length - 1, Math.max(0, lane + move))
      }
      out.push({ ...note, pitch: lanes[lane] })
      prev = note
    }
  }
  return out.sort((a, b) => a.beat - b.beat || a.pitch - b.pitch)
}
