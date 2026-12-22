import { describe, expect, it } from 'vitest'
import { acceptEase, EASE_START, noteTry, type EaseState, type EaseStep } from './easeTempo'

function play(state: EaseState, takes: [item: string, bpm: number, clean: boolean][]): EaseStep {
  let step: EaseStep = { state, offer: null, next: null }
  for (const [item, bpm, clean] of takes) step = noteTry(step.state, { item, bpm, clean })
  return step
}

describe('easing the tempo', () => {
  it('offers a slower tempo on the third miss in a row, and keeps offering', () => {
    const two = play(EASE_START, [['a', 100, false], ['a', 100, false]])
    expect(two.offer).toBeNull()
    const three = noteTry(two.state, { item: 'a', bpm: 100, clean: false })
    expect(three.offer).toBe(85)
    expect(noteTry(three.state, { item: 'a', bpm: 100, clean: false }).offer).toBe(85)
  })

  it('starts counting again on another item, another tempo, or a clean take', () => {
    expect(play(EASE_START, [['a', 100, false], ['a', 100, false], ['b', 100, false]]).offer).toBeNull()
    expect(play(EASE_START, [['a', 100, false], ['a', 100, false], ['a', 90, false]]).offer).toBeNull()
    expect(play(EASE_START, [['a', 100, false], ['a', 100, false], ['a', 100, true], ['a', 100, false]]).offer).toBeNull()
  })

  it('never offers a tempo below the slider', () => {
    expect(play(EASE_START, [['a', 42, false], ['a', 42, false], ['a', 42, false]]).offer).toBe(40)
    expect(play(EASE_START, [['a', 40, false], ['a', 40, false], ['a', 40, false]]).offer).toBeNull()
  })

  it('climbs back to the first tempo with clean takes, then leaves it alone', () => {
    const missed = play(EASE_START, [['a', 80, false], ['a', 80, false], ['a', 80, false]])
    expect(missed.offer).toBe(68)
    let step = noteTry(acceptEase(missed.state, 68), { item: 'a', bpm: 68, clean: true })
    expect(step.next).toBe(73)
    step = noteTry(step.state, { item: 'b', bpm: 73, clean: false })
    expect(step.next).toBeNull()
    step = noteTry(step.state, { item: 'b', bpm: 73, clean: true })
    expect(step.next).toBe(78)
    step = noteTry(step.state, { item: 'c', bpm: 78, clean: true })
    expect(step.next).toBe(80)
    expect(noteTry(step.state, { item: 'd', bpm: 80, clean: true }).next).toBeNull()
  })

  it('keeps the first tempo as the goal after a second step down', () => {
    const first = play(EASE_START, [['a', 100, false], ['a', 100, false], ['a', 100, false]])
    const second = play(acceptEase(first.state, 85), [['a', 85, false], ['a', 85, false], ['a', 85, false]])
    expect(second.offer).toBe(72)
    expect(acceptEase(second.state, 72).from).toBe(100)
  })

  it('stops climbing once the player sets the tempo by hand', () => {
    const missed = play(EASE_START, [['a', 100, false], ['a', 100, false], ['a', 100, false]])
    expect(noteTry(acceptEase(missed.state, 85), { item: 'a', bpm: 70, clean: true }).next).toBeNull()
  })
})
