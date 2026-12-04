import type { ScoreNote } from '../judge/types'

/**
 * Floor for the hit window. Below this the window is narrower than the jitter of
 * a real key press (and of the MIDI timestamp itself), so a correctly played
 * short note would be judged a miss just for being short.
 */
export const MIN_WINDOW_MS = 90

/**
 * Hit window: half the shortest note, capped at 250 ms (piano-trainer rhythm_checker),
 * and never below `MIN_WINDOW_MS` so 32nds stay playable.
 * On-time band: ±max(40 ms, 0.15 of a beat), tightened from 1.0 at level 1 to 0.6 at level 10
 * (RhythmTrainer's 0.15-beat press window).
 */
export function timingForExercise(notes: readonly ScoreNote[], bpm: number, level = 1): { earlyMs: number; lateMs: number; perfectMs: number } {
  const shortest = notes.reduce((min, note) => Math.min(min, note.duration), 1)
  const beatMs = 60_000 / bpm
  const window = Math.min(Math.max((shortest * beatMs) / 2, MIN_WINDOW_MS), 250)
  const factor = 1 - Math.min(9, Math.max(0, level - 1)) * (0.4 / 9)
  const perfect = Math.max(40, 0.15 * beatMs) * factor
  return { earlyMs: window, lateMs: window, perfectMs: perfect }
}

/** Solfege rhythmtapping: an interval passes when it is within ±ratio of the expected IOI. */
export function ioiRatio(expectedMs: readonly number[], playedMs: readonly number[], ratio = 0.1): number {
  if (expectedMs.length === 0 || playedMs.length === 0) return 0
  const count = Math.min(expectedMs.length, playedMs.length)
  let passed = 0
  for (let index = 0; index < count; index += 1) {
    const expected = expectedMs[index] ?? 0
    const played = playedMs[index] ?? 0
    if (expected <= 0) continue
    if (Math.abs(played - expected) <= expected * ratio) passed += 1
  }
  return passed / count
}

/** Above this sample spread, calibration taps drifted too far apart to trust without a warning. */
export const CALIBRATION_MAX_SPREAD_MS = 35

export interface CalibrationResult {
  offsetMs: number
  /** Sample standard deviation of the tap offsets, rounded to ms. */
  spreadMs: number
  /** True when the player tapped steadily enough around the beat. */
  stable: boolean
}

/** Median tap-minus-click offset. Positive means the tap arrived after the click. */
export function medianOffset(samples: readonly number[]): number {
  if (samples.length === 0) return 0
  const sorted = [...samples].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 === 1 ? sorted[mid]! : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
  return Math.round(median)
}

/** Summarize calibration taps with both the robust median offset and the sample spread. */
export function summarizeCalibration(samples: readonly number[]): CalibrationResult {
  const offsetMs = medianOffset(samples)
  if (samples.length < 2) return { offsetMs, spreadMs: 0, stable: true }
  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length
  const variance = samples.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (samples.length - 1)
  const spreadMs = Math.round(Math.sqrt(variance))
  return { offsetMs, spreadMs, stable: spreadMs <= CALIBRATION_MAX_SPREAD_MS }
}

/**
 * Signed offset of a calibration tap against the nearest metronome beat, in
 * `[-beatMs / 2, +beatMs / 2]`. An early tap before beat N is negative instead of
 * wrapping around to almost +beatMs against beat N - 1.
 */
export function nearestBeatSample(
  transportMs: number,
  beatMs: number,
): { beatIndex: number; offsetMs: number } | null {
  if (!(beatMs > 0) || transportMs < -beatMs / 2) return null
  const beatIndex = Math.round(transportMs / beatMs)
  return { beatIndex, offsetMs: transportMs - beatIndex * beatMs }
}
