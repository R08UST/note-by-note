import { describe, expect, it } from 'vitest'
import { dailyTotals, lastSession, measureProgress, planToday, practiceDay, type CoachRun } from './coach'
import type { SavedSpot } from './weakSpots'

const HOUR = 3_600_000
/** Noon on 2026-12-10, local time. */
const NOW = new Date(2026, 11, 10, 12).getTime()
const daysAgo = (days: number, hour = 12) => new Date(2026, 11, 10 - days, hour).getTime()

/** A run over measures 1–8 that reached every bar. */
function run(at: number, partial: Partial<CoachRun> = {}, spots: SavedSpot[] = []): CoachRun & { pieceId: string } {
  return {
    pieceId: 'p',
    createdAt: at,
    mode: 'wait',
    hitRate: 0.9,
    hands: 'both',
    measures: { start: 1, end: 8 },
    errorsPerMeasure: Array.from({ length: 8 }, (_, i) => ({ measure: i + 1, errors: 0, played: 4 })),
    spots,
    ...partial,
  }
}
const wrongL = (measure: number): SavedSpot => ({ measure, kind: 'wrong', hand: 'L' })
const bars = [1, 2, 3, 4, 5, 6, 7, 8]

describe('practiceDay', () => {
  it('counts a session after midnight as the evening before', () => {
    expect(practiceDay(daysAgo(1, 23))).toBe(practiceDay(daysAgo(0, 2)))
    expect(practiceDay(daysAgo(0, 5))).toBe(practiceDay(daysAgo(1, 23)) + 1)
  })
})

describe('measureProgress', () => {
  it('climbs a stage per mode played clean with both hands, and ignores bars a stopped run never reached', () => {
    const stopped = run(NOW - HOUR, {
      mode: 'rhythm',
      errorsPerMeasure: bars.map((measure) => ({ measure, errors: 0, played: measure <= 2 ? 4 : 0 })),
    })
    const runs = [stopped, run(NOW - 2 * HOUR, { mode: 'free' }), run(NOW - 3 * HOUR, { mode: 'free', hands: 'R' })]
    const progress = measureProgress(runs, bars, NOW)
    expect(progress[0].stage).toBe(4)
    expect(progress[3].stage).toBe(3)
  })

  it('marks a learned bar that went wrong again at an easier stage as slipped, and an idle one as due', () => {
    const runs = [run(daysAgo(6), { mode: 'wait' }, [wrongL(2)]), run(daysAgo(7), { mode: 'free' })]
    const progress = measureProgress(runs, bars, NOW)
    expect(progress[1]).toMatchObject({ stage: 3, slipped: true })
    expect(progress[0]).toMatchObject({ stage: 3, slipped: false, due: true, idleDays: 6 })
  })
})

describe('lastSession', () => {
  it('sums up the newest earlier day and notices what today fixed', () => {
    const runs = [
      run(NOW - HOUR),
      run(daysAgo(2), { hitRate: 0.7 }, [wrongL(5), { measure: 6, kind: 'stall', hand: null }]),
      run(daysAgo(2, 13), { hitRate: 0.8 }, [wrongL(5)]),
      run(daysAgo(4), { hitRate: 1 }),
    ]
    expect(lastSession(runs, NOW)).toEqual({
      daysAgo: 2,
      takes: 2,
      best: 0.8,
      troubles: [
        { measure: 5, times: 2, kind: 'wrong', hand: 'L' },
        { measure: 6, times: 1, kind: 'stall', hand: null },
      ],
      fixed: [5, 6],
    })
    expect(lastSession([run(NOW - HOUR)], NOW)).toBeNull()
  })
})

describe('planToday', () => {
  it('sends a recurring left-hand wrong-note passage to 等我 with the left hand alone', () => {
    const runs = [1, 2, 3].map((i) => run(daysAgo(i), {}, [wrongL(4), wrongL(5)]))
    expect(planToday(runs, bars, NOW)).toMatchObject({ start: 1, end: 8, hands: 'L', mode: 'wait', bpm: null, why: expect.stringContaining('第 4–5 小节') })
  })

  it('sends a timing problem to 跟拍 a little slower than it was played', () => {
    const runs = [1, 2].map((i) => run(daysAgo(i), { mode: 'rhythm', bpm: 80 }, [{ measure: 3, kind: 'timing', hand: null }]))
    expect(planToday(runs, bars, NOW)).toMatchObject({ start: 1, end: 4, mode: 'rhythm', bpm: 68 })
  })

  it('moves on through new bars, then up the stages, then faster', () => {
    const half = run(daysAgo(1), { errorsPerMeasure: bars.map((measure) => ({ measure, errors: 0, played: measure <= 4 ? 4 : 0 })) })
    expect(planToday([half], bars, NOW)).toMatchObject({ start: 5, end: 8, mode: 'wait' })
    expect(planToday([run(daysAgo(1))], bars, NOW)).toMatchObject({ start: 1, end: 8, mode: 'free' })
    expect(planToday([run(daysAgo(1), { mode: 'free' })], bars, NOW)).toMatchObject({ mode: 'rhythm', bpm: null })
    expect(planToday([run(daysAgo(1), { mode: 'rhythm', bpm: 70 })], bars, NOW)).toMatchObject({ start: 1, end: 8, mode: 'rhythm', bpm: 74 })
  })

  it('says nothing before the first run', () => {
    expect(planToday([], bars, NOW)).toBeNull()
  })
})

describe('dailyTotals', () => {
  it('groups takes by practice day, newest first', () => {
    const totals = dailyTotals([run(NOW - HOUR, { hitRate: 1 }), run(NOW - 2 * HOUR, { hitRate: 0.5 }), { ...run(daysAgo(1)), pieceId: 'q' }])
    expect(totals.map((day) => [day.date, day.takes, day.mean])).toEqual([
      ['12月10日', 2, 0.75],
      ['12月9日', 1, 0.9],
    ])
  })
})
