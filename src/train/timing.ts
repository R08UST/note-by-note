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

/** A tap this far from the median was a stray or a lost beat, not a sample of the latency. */
const STRAY_TAP_MS = 120
/** The first taps are spent finding the beat, so they are not counted. */
export const WARMUP_TAPS = 2
/** Taps a result is taken from. */
export const CALIBRATION_TAPS = 8
/** Counted taps before an unsteady calibration gives up. */
export const CALIBRATION_MAX_TAPS = 16

export interface CalibrationProgress {
  warmingUp: boolean
  /** Counted taps so far. */
  counted: number
  /** Set once the taps are steady, or once there have been too many to go on. */
  result: CalibrationResult | null
}

/**
 * Where a calibration stands after these taps, oldest first. It looks at the latest eight, so a
 * player who starts unsteadily gets more taps to settle instead of a bad result.
 */
export function calibrationProgress(taps: readonly number[]): CalibrationProgress {
  const counted = taps.slice(WARMUP_TAPS)
  const latest = summarizeCalibration(counted.slice(-CALIBRATION_TAPS))
  const enough = counted.length >= CALIBRATION_TAPS && latest.stable
  return {
    warmingUp: taps.length < WARMUP_TAPS,
    counted: counted.length,
    result: enough || counted.length >= CALIBRATION_MAX_TAPS ? latest : null,
  }
}

/** Timed takes needed before their lean says anything about the calibration. */
const DRIFT_TAKES = 8
/** A lean smaller than this is ordinary playing. */
export const DRIFT_MS = 40

/**
 * How far recent timed takes lean to one side of the beat under the calibration in use, in ms, or
 * null when they do not. One take leans by tens of ms on its own, so it needs most of the latest ten
 * to agree. ponytail: this cannot tell a stale calibration from dragging, so it only ever suggests
 * calibrating again and never changes the offset.
 */
export function calibrationDrift(
  runs: readonly { createdAt: number; scoredTiming: boolean; meanOffsetMs: number | null; latencyOffsetMs?: number }[],
  currentMs: number,
): number | null {
  const means = runs
    .filter((run) => run.scoredTiming && run.latencyOffsetMs === currentMs && run.meanOffsetMs != null)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 10)
    .map((run) => run.meanOffsetMs as number)
  if (means.length < DRIFT_TAKES) return null
  const lean = medianOffset(means)
  if (Math.abs(lean) < DRIFT_MS) return null
  const agree = means.filter((value) => Math.sign(value) === Math.sign(lean)).length
  return agree / means.length >= 0.8 ? lean : null
}

/** The range the offset may take, wide enough for Bluetooth headphones. */
export function clampLatency(offsetMs: number): number {
  return Math.min(400, Math.max(-200, Math.round(offsetMs)))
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
  const center = medianOffset(samples)
  const kept = samples.filter((value) => Math.abs(value - center) <= STRAY_TAP_MS)
  const offsetMs = medianOffset(kept)
  if (kept.length < 2) return { offsetMs: center, spreadMs: 0, stable: samples.length < 2 }
  const mean = kept.reduce((sum, value) => sum + value, 0) / kept.length
  const variance = kept.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (kept.length - 1)
  const spreadMs = Math.round(Math.sqrt(variance))
  return { offsetMs, spreadMs, stable: spreadMs <= CALIBRATION_MAX_SPREAD_MS && kept.length >= samples.length * 0.75 }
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
