import { describe, expect, it, vi } from 'vitest'

/** Every sampler the engine builds, in order: the song's layers first, then the keys'. */
const samplers: { attacks: string[]; releases: string[] }[] = []

vi.mock('tone', () => {
  class Node {
    gain = { value: 1, cancelAndHoldAtTime() {}, setTargetAtTime() {} }
    toDestination() {
      return this
    }
    connect() {
      return this
    }
  }
  class ToneAudioBuffers {
    constructor(options: { urls: Record<string, string>; onload: () => void }) {
      this.urls = options.urls
      queueMicrotask(options.onload)
    }
    urls: Record<string, string>
    get(note: string) {
      return this.urls[note]
    }
    dispose() {}
  }
  class Sampler extends Node {
    log = { attacks: [] as string[], releases: [] as string[] }
    constructor() {
      super()
      samplers.push(this.log)
    }
    triggerAttack(note: string) {
      this.log.attacks.push(note)
    }
    triggerAttackRelease(note: string) {
      this.log.attacks.push(note)
      this.log.releases.push(note)
    }
    triggerRelease(note: string) {
      this.log.releases.push(note)
    }
    releaseAll() {}
    dispose() {}
  }
  return {
    start: async () => {},
    now: () => 0,
    Gain: Node,
    Sampler,
    ToneAudioBuffers,
    ToneAudioBuffer: { fromUrl: () => new Promise(() => {}) },
    getContext: () => ({ createConvolver: () => ({}) }),
    connect() {},
    dbToGain: () => 1,
    Frequency: (pitch: number) => ({ toNote: () => `m${pitch}` }),
    Transport: { schedule: (callback: (time: number) => void) => (callback(0), 1), clear() {} },
  }
})

describe('engine keys', () => {
  it('lets go of a key without cutting the song note of the same pitch', async () => {
    const engine = await import('./engine')
    await engine.scheduleAccompaniment([{ pitch: 74, beat: 0, duration: 4, hand: 'R', gate: 4 }], 60, 0, 0)
    await engine.monitorNote(74, 80, true)
    await engine.monitorNote(74, 0, false)
    const half = samplers.length / 2
    const song = samplers.slice(0, half)
    const keys = samplers.slice(half)
    // The song's own scheduled release is its only one; the key's release stays on the key samplers.
    expect(song.flatMap((s) => s.releases).length).toBe(song.flatMap((s) => s.attacks).length)
    expect(keys.flatMap((s) => s.releases)).toContain('m74')
  })
})
