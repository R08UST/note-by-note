import type { Judgement } from '../judge/types'

export type Grade = 'perfect' | 'great' | 'good' | 'wrong' | 'miss'

export const GRADE_LABEL: Record<Grade, string> = {
  perfect: 'PERFECT',
  great: 'GREAT',
  good: 'GOOD',
  wrong: 'WRONG',
  miss: 'MISS',
}

const POINTS: Record<Grade, number> = { perfect: 300, great: 200, good: 100, wrong: 0, miss: 0 }
/** How much of a note each grade earns towards accuracy. */
const CREDIT: Record<Grade, number> = { perfect: 1, great: 0.7, good: 0.4, wrong: 0, miss: 0 }

/**
 * A hit inside the on-time band is perfect, inside twice that band is great, and any
 * other hit inside the window is good. A key with no note near it is not graded, so a
 * beginner's stray key does not break the combo.
 */
export function gradeOf(judgement: Judgement, perfectMs: number): Grade | null {
  if (judgement.result === 'miss') return 'miss'
  if (judgement.result === 'wrong') return 'wrong'
  if (judgement.result !== 'hit') return null
  const offset = Math.abs(judgement.offsetMs ?? 0)
  if (offset <= perfectMs) return 'perfect'
  if (offset <= perfectMs * 2) return 'great'
  return 'good'
}

export interface Tally {
  score: number
  combo: number
  maxCombo: number
  counts: Record<Grade, number>
  /** 0 to 1, from the grade of every note in the run. */
  accuracy: number
  rank: 'S' | 'A' | 'B' | 'C' | 'D'
}

/** The combo multiplies points, up to double at a 50-note combo. */
export function tally(judgements: readonly Judgement[], perfectMs: number, totalNotes: number): Tally {
  const counts: Record<Grade, number> = { perfect: 0, great: 0, good: 0, wrong: 0, miss: 0 }
  let score = 0
  let combo = 0
  let maxCombo = 0
  let credit = 0
  for (const judgement of judgements) {
    const grade = gradeOf(judgement, perfectMs)
    if (!grade) continue
    counts[grade] += 1
    if (grade === 'wrong' || grade === 'miss') {
      combo = 0
      continue
    }
    combo += 1
    maxCombo = Math.max(maxCombo, combo)
    score += Math.round(POINTS[grade] * (1 + Math.min(combo, 50) / 50))
    credit += CREDIT[grade]
  }
  const accuracy = totalNotes > 0 ? Math.min(1, credit / totalNotes) : 0
  const rank = accuracy >= 0.95 ? 'S' : accuracy >= 0.85 ? 'A' : accuracy >= 0.7 ? 'B' : accuracy >= 0.5 ? 'C' : 'D'
  return { score, combo, maxCombo, counts, accuracy, rank }
}
