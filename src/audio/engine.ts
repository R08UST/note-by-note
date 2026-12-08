import { audioPrefs, gainDb, subscribeAudioPrefs } from './prefs'
import { buildWarp, pedalEvents, tempoPlanFor, velocityGain, DEFAULT_MIDI_VELOCITY } from './performance'
import type { ExtraAttack } from './performance'
import { beatAtReplayMs, pitchesAtReplayMs, type CompiledReplay } from './replay'
import { PIANO_SETS, SAMPLE_NOTES, layerMix, layerVelocity, sampleFile } from './layers'
import type { LayerSpec, PianoSet, PianoSetId } from './layers'
import type { PedalSpan, TempoMark } from '../score/parseMusicXml'

type ToneModule = typeof import('tone')
type Sampler = import('tone').Sampler

let tone: ToneModule | null = null
let piano: LayeredPiano | null = null
/** The player's own keys: the same recordings as `piano`, on samplers of their own. */
let keys: LayeredPiano | null = null
/** The set `piano` was built from. */
let pianoSet: PianoSetId | null = null
/** The pedal resonance every set plays into. */
let resonance: ConvolverNode | null = null
let pianoGain: import('tone').Gain | null = null
let loading: Promise<void> | null = null
let pedalDown = false
/** The score's own pedal, as playback schedules it. */
let scorePedal = false
/** Opens the sympathetic resonance while a pedal is down. */
let resonanceGain: import('tone').Gain | null = null
const fingers = new Set<number>()
const caught = new Set<number>()
let demoStop: (() => void) | null = null
let clickHigh: import('tone').Synth | null = null
let clickLow: import('tone').Synth | null = null

async function toneModule(): Promise<ToneModule> {
  if (!tone) tone = await import('tone')
  return tone
}

/**
 * Level of the pedal resonance. `scripts/build-resonance.mjs` prints the gain that puts the
 * register that blooms most 12 dB under the dry note; turn it up or down here to taste.
 */
const RESONANCE_IR_DB = -62.2
/** How fast the strings start to sing along once the dampers lift, and how fast the dampers stop them, in seconds. */
const RESONANCE_OPEN = 0.03
const RESONANCE_DAMP = 0.07

/**
 * One sampler per dynamic layer, played together with weights so a strike between two
 * recorded layers gets both the loudness and the timbre of an in-between strike.
 */
class LayeredPiano {
  readonly samplers: Sampler[]
  readonly layers: readonly LayerSpec[]

  constructor(samplers: Sampler[], layers: readonly LayerSpec[]) {
    this.samplers = samplers
    this.layers = layers
  }

  /**
   * Strike a key. `midi` picks the recording, `loudness` sets how hard the whole note
   * sounds; the two are separate so a quiet note keeps its soft timbre instead of
   * becoming a loud note turned down.
   */
  attack(pitch: number, time: number | undefined, midi: number, loudness: number): void {
    const note = nameOf(pitch)
    for (const entry of layerMix(midi, this.layers)) {
      const sampler = this.samplers[entry.index]
      if (!sampler) continue
      sampler.triggerAttack(note, time, layerVelocity(entry.gain, loudness))
    }
  }

  /** Strike and let go after `seconds`, for grace notes and ornaments. */
  attackRelease(pitch: number, seconds: number, time: number | undefined, midi: number, loudness: number): void {
    const note = nameOf(pitch)
    for (const entry of layerMix(midi, this.layers)) {
      const sampler = this.samplers[entry.index]
      if (!sampler) continue
      sampler.triggerAttackRelease(note, seconds, time, layerVelocity(entry.gain, loudness))
    }
  }

  release(pitch: number, time: number | undefined): void {
    const note = nameOf(pitch)
    // The key may have been struck on more than one layer, and a layer with nothing
    // sounding for this pitch ignores the release.
    for (const sampler of this.samplers) sampler.triggerRelease(note, time)
  }

  releaseAll(time?: number): void {
    for (const sampler of this.samplers) sampler.releaseAll(time)
  }

  dispose(): void {
    for (const sampler of this.samplers) sampler.dispose()
  }
}

export function pianoReady(): boolean {
  return piano != null && pianoSet === audioPrefs.pianoSet
}

/**
 * The output every set plays into, built once: the volume, and the pedal resonance behind it.
 * With the pedal down every string rings along. The response is every string's own tone
 * summed, and a gain behind it stands in for the dampers. It loads on its own, so a missing
 * file costs the resonance and never the piano. The native node is used because Tone's
 * Convolver rebuilds its node on load and the rebuilt one normalizes the response, which
 * would undo the calibrated level.
 */
function ensureOutput(Tone: ToneModule): { gain: import('tone').Gain; resonance: ConvolverNode } {
  if (pianoGain && resonance) return { gain: pianoGain, resonance }
  const gain = new Tone.Gain(audioPrefs.muted ? 0 : audioPrefs.piano).toDestination()
  const node = Tone.getContext().createConvolver() as unknown as ConvolverNode
  node.normalize = false
  resonanceGain = new Tone.Gain(0).connect(gain)
  Tone.connect(node, resonanceGain)
  void Tone.ToneAudioBuffer.fromUrl(new URL('samples/piano/resonance.ogg', document.baseURI).href)
    .then((buffer) => {
      node.buffer = buffer.get() ?? null
    })
    .catch(() => {})
  pianoGain = gain
  resonance = node
  return { gain, resonance: node }
}

/**
 * Every layer of one set, resolved once all its recordings are decoded. Playback and the
 * player's keys get separate samplers over the same decoded recordings, because a sampler's
 * release stops every voice of that pitch: letting go of a key would cut the song's held note.
 */
async function loadSet(Tone: ToneModule, set: PianoSet): Promise<{ song: LayeredPiano; keys: LayeredPiano }> {
  const baseUrl = new URL(`samples/${set.dir}/`, document.baseURI).href
  const buffers: import('tone').ToneAudioBuffers[] = []
  const loads = set.layers.map(
    (layer) =>
      new Promise<void>((resolve, reject) => {
        const urls = Object.fromEntries(SAMPLE_NOTES.map((note) => [note, `${layer.id}/${sampleFile(note)}.ogg`]))
        buffers.push(new Tone.ToneAudioBuffers({ urls, baseUrl, onload: resolve, onerror: reject }))
      }),
  )
  try {
    await Promise.all(loads)
  } catch (error) {
    for (const layer of buffers) layer.dispose()
    throw error
  }
  const samplers = (): Sampler[] =>
    buffers.map((layer) => new Tone.Sampler({ urls: Object.fromEntries(SAMPLE_NOTES.map((note) => [note, layer.get(note)])), release: 0.6 }))
  return { song: new LayeredPiano(samplers(), set.layers), keys: new LayeredPiano(samplers(), set.layers) }
}

/**
 * Load the local Salamander samples of the chosen set. Call this from a click or a key, not
 * at startup. Switching sets loads the new one while the old one keeps playing, and swaps
 * them once it is ready; if the new one fails to load, the old one stays.
 */
export function ensurePiano(): Promise<void> {
  if (piano && pianoSet === audioPrefs.pianoSet) return Promise.resolve()
  if (loading) return loading
  const wanted = audioPrefs.pianoSet
  loading = (async () => {
    const Tone = await toneModule()
    await Tone.start()
    const output = ensureOutput(Tone)
    const next = await loadSet(Tone, PIANO_SETS[wanted])
    for (const sampler of [...next.song.samplers, ...next.keys.samplers]) {
      sampler.connect(output.gain)
      sampler.connect(output.resonance)
    }
    const old = [piano, keys]
    piano = next.song
    keys = next.keys
    pianoSet = wanted
    for (const set of old) {
      set?.releaseAll()
      set?.dispose()
    }
    applyPianoGain()
  })().finally(() => {
    loading = null
    // The choice changed again while this set loaded, so go on to the newest one.
    if (piano && pianoSet !== audioPrefs.pianoSet) void ensurePiano().catch(() => {})
  })
  return loading
}

/** Lift or drop the dampers at `time`: open while the score's pedal or the player's monitored pedal is down. */
function applyResonance(time: number): void {
  if (!resonanceGain || !tone) return
  const open = scorePedal || (audioPrefs.monitor && pedalDown)
  const gain = resonanceGain.gain
  gain.cancelAndHoldAtTime(time)
  gain.setTargetAtTime(open ? tone.dbToGain(RESONANCE_IR_DB) : 0, time, open ? RESONANCE_OPEN : RESONANCE_DAMP)
}

function setScorePedal(down: boolean, time?: number): void {
  scorePedal = down
  applyResonance(time ?? tone?.now() ?? 0)
}

function applyPianoGain(): void {
  if (!pianoGain || !tone) return
  pianoGain.gain.value = audioPrefs.muted ? 0 : audioPrefs.piano
}

subscribeAudioPrefs(() => {
  applyPianoGain()
  // A piano already in use moves to the newly chosen set at once; an unused one waits for its first note.
  if (piano && pianoSet !== audioPrefs.pianoSet) void ensurePiano().catch(() => {})
})

function nameOf(pitch: number): string {
  return tone?.Frequency(pitch, 'midi').toNote() ?? 'C4'
}

/** Sound a key the player pressed. The caller decides whether keys should sound at all. */
export async function monitorNote(pitch: number, velocity: number, on: boolean): Promise<void> {
  if (audioPrefs.muted) return
  // While another set loads, keys keep sounding on the one already here.
  if (!keys) await ensurePiano()
  if (!keys) return
  const Tone = await toneModule()
  if (on) {
    fingers.add(pitch)
    caught.delete(pitch)
    const midi = Math.min(127, Math.max(1, velocity))
    // A real key strike is both the timbre and the loudness of that velocity.
    keys.attack(pitch, Tone.now(), midi, velocityGain(midi))
    return
  }
  fingers.delete(pitch)
  if (pedalDown) {
    caught.add(pitch)
    return
  }
  keys.release(pitch, Tone.now())
}

export async function monitorPedal(down: boolean): Promise<void> {
  if (!audioPrefs.monitor) return
  pedalDown = down
  if (!keys) return
  const Tone = await toneModule()
  applyResonance(Tone.now())
  if (down) return
  for (const pitch of caught) {
    if (!fingers.has(pitch)) keys.release(pitch, Tone.now())
  }
  caught.clear()
}

export interface DemoNote {
  pitch: number
  beat: number
  duration: number
  hand: 'L' | 'R'
  /** Sampler gain, 0–1. Absent plays a neutral `mf`. */
  velocity?: number
  /** MIDI velocity the printed marks asked for. Absent falls back to `mf`. */
  midi?: number
  /** How long the key is held, in beats. Absent holds the written value. */
  gate?: number
  /** Beats to delay the strike, so a rolled chord climbs instead of landing flat. */
  offset?: number
  /** Grace notes and played-out ornaments, each offset in beats from the attack. */
  extras?: readonly ExtraAttack[]
  /** Another note's attacks already sound this pitch, so do not strike it again. */
  silent?: boolean
}

export function notesSounding(notes: readonly DemoNote[], beat: number): DemoNote[] {
  return notes.filter((note) => beat >= note.beat - 1e-3 && beat < note.beat + note.duration - 1e-3)
}

/** Quarter-note offset as Tone transport time in bar:beat:sixteenth, keeping fractions so notes between sixteenths (triplets, 32nds) don't get snapped. */
export function musicalTime(quarters: number): string {
  const sixteenths = Math.max(0, quarters * 4)
  const bars = Math.floor(sixteenths / 16)
  const beats = Math.floor((sixteenths % 16) / 4)
  const six = sixteenths % 4
  const sixString = Number.isInteger(six) ? String(six) : String(Math.round(six * 1000) / 1000)
  return `${bars}:${beats}:${sixString}`
}

/** Neutral velocity used when the score prints no dynamic. */
const NEUTRAL_VELOCITY = velocityGain(DEFAULT_MIDI_VELOCITY)

/** The layer-picking velocity for a note, matching the loudness it was compiled with. */
function midiOf(note: DemoNote): number {
  if (note.midi != null) return note.midi
  // A note built without a MIDI velocity still has to pick a sensible recording, so
  // invert the gain curve at its loudness.
  const loudness = Math.min(1, Math.max(0.02, note.velocity ?? NEUTRAL_VELOCITY))
  const ratio = (loudness - 0.08) / 0.92
  return Math.min(127, Math.max(1, Math.pow(Math.max(0, ratio), 1 / 1.25) * 127))
}

/**
 * Play the written notes with the expression the score asked for: per-note
 * loudness, articulation-shaped key length, and the score's own tempo changes.
 */
export async function startDemo(options: {
  notes: readonly DemoNote[]
  bpm: number
  startBeat: number
  endBeat: number
  loop: boolean
  countInBeats?: number
  /** Printed tempo changes. When present the score's own speed is followed. */
  tempos?: readonly TempoMark[]
  /** Sustain-pedal presses, which open the string resonance. */
  pedals?: readonly PedalSpan[]
  onBeat: (beat: number) => void
  onSounding?: (notes: readonly DemoNote[]) => void
  onEnded?: () => void
}): Promise<void> {
  await ensurePiano()
  const Tone = await toneModule()
  await Tone.start()
  stopDemo()
  const bpm = Math.max(40, options.bpm)
  const start = Math.min(options.startBeat, options.endBeat)
  const end = Math.max(options.startBeat, options.endBeat)
  const countIn = options.countInBeats ?? 0

  // Bake the score's tempo changes into the scheduling grid so the transport can
  // run at one constant tempo. Changing the transport tempo later then scales the
  // whole piece uniformly, which is what the slider should do.
  const plan = tempoPlanFor(options.tempos ?? [], bpm)
  const warp = buildWarp(plan, bpm)
  const origin = warp.toUnits(start)
  const at = (beat: number) => countIn + warp.toUnits(beat) - origin
  const spanUnits = Math.max(0.25, warp.toUnits(end) - origin)

  Tone.Transport.cancel()
  Tone.Transport.bpm.value = bpm
  Tone.Transport.position = 0
  Tone.Transport.loop = options.loop
  Tone.Transport.loopStart = 0
  Tone.Transport.loopEnd = musicalTime(countIn + spanUnits)
  if (!clickHigh || !clickLow) {
    clickHigh = new Tone.Synth({
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.001, decay: 0.08, sustain: 0, release: 0.02 },
    }).toDestination()
    clickLow = new Tone.Synth({
      oscillator: { type: 'sine' },
      envelope: { attack: 0.001, decay: 0.04, sustain: 0, release: 0.02 },
    }).toDestination()
  }
  const click = (downbeat: boolean, time: number) => {
    if (audioPrefs.muted || audioPrefs.metro <= 0.001) return
    const synth = downbeat ? clickHigh : clickLow
    if (!synth) return
    synth.volume.value = gainDb(audioPrefs.metro, false)
    synth.triggerAttackRelease(downbeat ? 'E5' : 'C5', '32n', time)
  }
  for (let beat = 0; beat < countIn; beat += 1) {
    // The count-in is exactly one bar, so the click's accent falls on its first beat.
    const downbeat = beat === 0
    Tone.Transport.schedule((time) => click(downbeat, time), musicalTime(beat))
  }
  // Extras are measured in beats; the sampler wants seconds, and the transport
  // runs at one constant tempo because the score's tempo changes are baked into
  // the grid, so a plain quarter-note conversion is exact here.
  const quarter = 60 / bpm
  for (const note of options.notes) {
    if (note.beat < start - 1e-3) continue
    const loudness = Math.min(1, Math.max(0.02, note.velocity ?? NEUTRAL_VELOCITY))
    const midi = midiOf(note)
    const gate = note.gate ?? note.duration
    if (note.extras && note.extras.length > 0) {
      // Grace notes and ornament turns are scheduled alongside the main note and
      // nudged by their own beat offset, so they never drift apart under a
      // tempo change and always land before the beat they decorate.
      for (const extra of note.extras) {
        const startBeat = Math.max(0, note.beat + extra.offset)
        // The length is measured through the same warp as the attack, so an
        // ornament under a tempo change stays proportional to its note.
        const seconds = Math.max(0.02, (at(startBeat + extra.gate) - at(startBeat)) * quarter)
        Tone.Transport.schedule((time) => {
          piano?.attackRelease(extra.pitch, seconds, time, midi, loudness * 0.85)
        }, musicalTime(Math.max(0, at(startBeat))))
      }
    }
    // Attack and release are scheduled separately on the score's beat axis, so a
    // tempo change in the middle of a note still lands the release correctly.
    // The release is pulled back to the end of the span so nothing is left hanging
    // when the transport loops or stops.
    if (note.silent) continue
    // A rolled chord's tones sit a hair apart, but the release stays on the written
    // beat axis so the chord still ends together. A roll that starts after the written
    // gate would otherwise never let go, so the release follows its own strike.
    const strikeAt = note.beat + (note.offset ?? 0)
    const releaseAt = Math.max(strikeAt + 0.02, Math.min(note.beat + gate, end))
    Tone.Transport.schedule((time) => {
      piano?.attack(note.pitch, time, midi, loudness)
    }, musicalTime(Math.max(0, at(strikeAt))))
    Tone.Transport.schedule((time) => {
      piano?.release(note.pitch, time)
    }, musicalTime(Math.max(0, at(releaseAt))))
  }
  for (const event of pedalEvents(options.pedals ?? [], start, end)) {
    Tone.Transport.schedule((time) => setScorePedal(event.down, time), musicalTime(Math.max(0, at(event.beat))))
  }
  const cursor = Tone.Transport.scheduleRepeat(() => {
    const units = Tone.Transport.ticks / Tone.Transport.PPQ
    const beat = warp.toBeat(units - countIn + origin)
    const clamped = Math.min(end, Math.max(start, beat))
    options.onBeat(clamped)
    options.onSounding?.(notesSounding(options.notes, clamped))
  }, '32n')
  const endId = Tone.Transport.scheduleOnce(() => {
    if (!options.loop) {
      options.onBeat(end)
      options.onSounding?.([])
      options.onEnded?.()
      stopDemo()
    }
  }, musicalTime(countIn + spanUnits))
  if (options.loop) {
    // The transport jumps back before anything scheduled exactly on the loop end
    // can fire, so let go of the last chord just before the wrap.
    Tone.Transport.schedule((time) => {
      piano?.releaseAll()
      setScorePedal(false, time)
    }, musicalTime(Math.max(0, countIn + spanUnits - 0.02)))
  }
  Tone.Transport.start()
  demoStop = () => {
    Tone.Transport.clear(cursor)
    Tone.Transport.clear(endId)
    Tone.Transport.loop = false
    if (Tone.Transport.state !== 'stopped') Tone.Transport.stop()
    Tone.Transport.cancel()
    // Stopping the transport drops the scheduled releases, so anything still
    // ringing has to be let go by hand.
    piano?.releaseAll()
    setScorePedal(false)
    demoStop = null
  }
}

export function stopDemo(): void {
  demoStop?.()
}

/** Play back a recorded take using the sampled piano, with its real velocities, pedal, and timing. */
export async function startReplay(
  replay: CompiledReplay,
  options: {
    onBeat?: (beat: number) => void
    onSounding?: (pitches: number[]) => void
    onEnded?: () => void
  } = {},
): Promise<void> {
  if (replay.notes.length === 0) {
    options.onEnded?.()
    return
  }
  await ensurePiano()
  const Tone = await toneModule()
  await Tone.start()
  stopDemo()

  Tone.Transport.cancel()
  Tone.Transport.loop = false
  Tone.Transport.bpm.value = 60
  Tone.Transport.position = 0

  for (const note of replay.notes) {
    const midi = Math.min(127, Math.max(1, note.velocity))
    const loudness = velocityGain(midi)
    Tone.Transport.schedule((time) => {
      piano?.attack(note.pitch, time, midi, loudness)
    }, note.startMs / 1000)
    Tone.Transport.schedule((time) => {
      piano?.release(note.pitch, time)
    }, note.endMs / 1000)
  }
  for (const event of replay.pedals) {
    Tone.Transport.schedule((time) => setScorePedal(event.down, time), event.timeMs / 1000)
  }

  let raf = 0
  let active = true
  const tick = () => {
    if (!active) return
    const elapsedMs = Tone.Transport.seconds * 1000
    options.onBeat?.(beatAtReplayMs(replay, elapsedMs))
    options.onSounding?.(pitchesAtReplayMs(replay, elapsedMs))
    raf = requestAnimationFrame(tick)
  }

  const endId = Tone.Transport.scheduleOnce(() => {
    options.onSounding?.([])
    options.onEnded?.()
    stopDemo()
  }, replay.durationMs / 1000)

  Tone.Transport.start()
  raf = requestAnimationFrame(tick)

  demoStop = () => {
    active = false
    if (raf) cancelAnimationFrame(raf)
    raf = 0
    Tone.Transport.clear(endId)
    Tone.Transport.loop = false
    if (Tone.Transport.state !== 'stopped') Tone.Transport.stop()
    Tone.Transport.cancel()
    piano?.releaseAll()
    setScorePedal(false)
    options.onSounding?.([])
    demoStop = null
  }
}

export function stopReplay(): void {
  stopDemo()
}

export function pauseDemo(): void {
  if (tone && tone.Transport.state === 'started') {
    tone.Transport.pause()
    // The transport clock stops, so scheduled releases never fire while paused.
    piano?.releaseAll()
    setScorePedal(false)
  }
}

export function resumeDemo(): void {
  if (tone && tone.Transport.state === 'paused') tone.Transport.start()
}

export function setDemoTempo(bpm: number): void {
  if (tone) tone.Transport.bpm.value = Math.max(40, bpm)
}

/** Notes for the hand the player is not practicing, scheduled on the already running transport. The caller decides whether to accompany. */
export async function scheduleAccompaniment(
  notes: readonly DemoNote[],
  bpm: number,
  countInBeats: number,
  startBeat: number,
  /** Sustain-pedal presses, which open the string resonance while these notes play. */
  pedals: readonly PedalSpan[] = [],
): Promise<() => void> {
  if (audioPrefs.muted || notes.length === 0) return () => {}
  await ensurePiano()
  const Tone = await toneModule()
  const quarter = 60 / bpm
  const ids: number[] = []
  for (const note of notes) {
    const loudness = Math.min(1, Math.max(0.02, note.velocity ?? NEUTRAL_VELOCITY))
    const midi = midiOf(note)
    if (note.silent) continue
    const strikeAt = countInBeats + note.beat + (note.offset ?? 0) - startBeat
    ids.push(
      Tone.Transport.schedule((time) => {
        piano?.attackRelease(note.pitch, Math.max(0.05, (note.gate ?? note.duration) * quarter), time, midi, loudness)
      }, Math.max(0, strikeAt * quarter)),
    )
    // Grace notes and ornaments belong to the hand that plays the written note,
    // so the accompaniment carries them too.
    for (const extra of note.extras ?? []) {
      ids.push(
        Tone.Transport.schedule((time) => {
          piano?.attackRelease(extra.pitch, Math.max(0.03, extra.gate * quarter), time, midi, loudness * 0.85)
        }, Math.max(0, (countInBeats + note.beat + extra.offset - startBeat) * quarter)),
      )
    }
  }
  const last = notes.reduce((end, note) => Math.max(end, note.beat + (note.gate ?? note.duration)), startBeat)
  for (const event of pedalEvents(pedals, startBeat, last)) {
    const at = (countInBeats + event.beat - startBeat) * quarter
    ids.push(Tone.Transport.schedule((time) => setScorePedal(event.down, time), Math.max(0, at)))
  }
  return () => {
    for (const id of ids) Tone.Transport.clear(id)
    setScorePedal(false)
  }
}
