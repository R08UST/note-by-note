import { describe, expect, it } from 'vitest'
import type { ScoreNote } from '../judge/types'
import { LANE_PITCHES, laneChart, laneForCode } from './lanes'

const note = (id: string, hand: 'L' | 'R', beat: number, pitch: number): ScoreNote => ({ id, pitch, beat, duration: 1, hand, measure: 1 })
const R = LANE_PITCHES.R

describe('laneChart', () => {
  it('follows the melody: steps move one lane, leaps two, repeats stay, edges clamp', () => {
    const melody = [60, 62, 62, 67, 72, 71].map((pitch, i) => note(`n${i}`, 'R', i, pitch))
    expect(laneChart(melody).map((n) => n.pitch)).toEqual([R[2], R[3], R[3], R[3], R[3], R[2]])
  })

  it('keeps the top note of a right-hand chord and the bottom of a left-hand one', () => {
    const chart = laneChart([note('a', 'R', 0, 60), note('b', 'R', 0, 67), note('c', 'L', 0, 36), note('d', 'L', 0, 43)])
    expect(chart.map((n) => n.id).sort()).toEqual(['b', 'c'])
  })

  it('maps both key rows onto the same lane', () => {
    expect(laneForCode('KeyQ')).toBe(laneForCode('KeyA'))
    expect(laneForCode('KeyP')).toBe(laneForCode('Semicolon'))
    expect(laneForCode('KeyZ')).toBeUndefined()
  })
})
