import { describe, expect, it } from 'vitest'
import { CALIBRATION_MAX_SPREAD_MS, MIN_WINDOW_MS, calibrationDrift, calibrationProgress, ioiRatio, medianOffset, nearestBeatSample, summarizeCalibration, timingForExercise } from './timing'
import type { ScoreNote } from '../judge/types'

const quarter: ScoreNote = { id: 'q', pitch: 60, beat: 0, duration: 1, hand: 'R', measure: 1 }
const eighth: ScoreNote = { id: 'e', pitch: 60, beat: 0, duration: 0.5, hand: 'R', measure: 1 }
const sixteenth: ScoreNote = { id: 's', pitch: 60, beat: 0, duration: 0.25, hand: 'R', measure: 1 }
const thirtySecond: ScoreNote = { id: 't', pitch: 60, beat: 0, duration: 0.125, hand: 'R', measure: 1 }

describe('timing windows', () => {
  it('caps half a quarter at 250 ms and shrinks for shorter notes', () => {
    expect(timingForExercise([quarter], 60, 1).earlyMs).toBe(250)
    // Half of an eighth at 120 bpm is 125 ms, which is still above the floor.
    expect(timingForExercise([eighth], 120, 10).earlyMs).toBeCloseTo(125)
    // Half of a sixteenth is 62.5 ms, under the floor, so the floor wins.
    expect(timingForExercise([sixteenth], 120, 10).earlyMs).toBe(MIN_WINDOW_MS)
    const fast = timingForExercise([sixteenth], 120, 10)
    expect(fast.perfectMs).toBeLessThan(timingForExercise([quarter], 120, 1).perfectMs)
  })

  it('keeps a floor on the window so a 32nd stays playable', () => {
    // Half of a 32nd at 120 bpm is 31 ms, which is under the jitter of a key press.
    const window = timingForExercise([thirtySecond], 120, 1)
    expect(window.earlyMs).toBe(MIN_WINDOW_MS)
    expect(window.lateMs).toBe(MIN_WINDOW_MS)
  })

  it('does not shrink the window because one short note sits in a slow piece', () => {
    const slow = [0, 1, 2, 3].map((beat) => ({ ...quarter, id: `q${beat}`, beat }))
    slow.push({ ...thirtySecond, beat: 3.875 })
    expect(timingForExercise(slow, 120, 1).earlyMs).toBe(MIN_WINDOW_MS)
  })

  it('accepts an inter-onset interval within 10 percent', () => {
    expect(ioiRatio([1000, 500], [1050, 500])).toBe(1)
    expect(ioiRatio([1000], [1200])).toBe(0)
  })

  it('stores the median tap offset', () => {
    expect(medianOffset([40, 10, 30, 80])).toBe(35)
    expect(medianOffset([20, 10, 30])).toBe(20)
  })

  it('measures calibration taps against the nearest beat so early taps stay negative', () => {
    expect(nearestBeatSample(2375, 800)).toEqual({ beatIndex: 3, offsetMs: -25 })
    expect(nearestBeatSample(2430, 800)).toEqual({ beatIndex: 3, offsetMs: 30 })
    expect(nearestBeatSample(-500, 800)).toBeNull()
  })

  it('flags unsteady calibration taps when sample spread exceeds the stability threshold', () => {
    const steady = summarizeCalibration([18, 22, 15, 25, 20, 19, 21, 24])
    expect(steady.offsetMs).toBe(21)
    expect(steady.spreadMs).toBeLessThanOrEqual(CALIBRATION_MAX_SPREAD_MS)
    expect(steady.stable).toBe(true)

    const shaky = summarizeCalibration([-60, 80, -35, 95, 10, -50, 70, 20])
    expect(shaky.spreadMs).toBeGreaterThan(CALIBRATION_MAX_SPREAD_MS)
    expect(shaky.stable).toBe(false)
  })

  it('leaves a single stray tap out of the calibration', () => {
    const result = summarizeCalibration([140, 145, 138, 380, 142, 150, 139, 144])
    expect(result.offsetMs).toBe(142)
    expect(result.stable).toBe(true)
  })

  it('ignores the warm-up taps and finishes after eight steady ones', () => {
    const steady = [140, 145, 138, 142, 150, 139, 144, 141]
    expect(calibrationProgress([-300])).toMatchObject({ warmingUp: true, counted: 0, result: null })
    expect(calibrationProgress([-300, 60, ...steady.slice(0, 7)])).toMatchObject({ warmingUp: false, counted: 7, result: null })
    expect(calibrationProgress([-300, 60, ...steady]).result).toMatchObject({ offsetMs: 142, stable: true })
  })

  it('gives an unsteady start more taps to settle, and gives up as unsteady in the end', () => {
    const shaky = [-60, 80, -35, 95, 10, -50, 70, 20]
    expect(calibrationProgress([0, 0, ...shaky]).result).toBeNull()
    expect(calibrationProgress([0, 0, ...shaky.slice(0, 4), 40, 42, 45, 38, 41, 44, 39, 43]).result).toMatchObject({ offsetMs: 42, stable: true })
    expect(calibrationProgress([0, 0, ...shaky, ...shaky]).result).toMatchObject({ stable: false })
  })

  it('notices when recent takes lean to one side under the calibration in use', () => {
    const run = (meanOffsetMs: number, index: number, latencyOffsetMs = 142) => ({ createdAt: index, scoredTiming: true, meanOffsetMs, latencyOffsetMs })
    const late = [40, 55, 20, 60, 45, 38, 70, 41, -5, 52]
    expect(calibrationDrift(late.map((value, i) => run(value, i)), 142)).toBe(43)
    // Takes played under another calibration say nothing about this one.
    expect(calibrationDrift(late.map((value, i) => run(value, i, 68)), 142)).toBeNull()
    expect(calibrationDrift(late.slice(0, 5).map((value, i) => run(value, i)), 142)).toBeNull()
    expect(calibrationDrift([60, -50, 70, -40, 55, -45, 80, 40].map((value, i) => run(value, i)), 142)).toBeNull()
  })
})
