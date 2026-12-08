import { audioPrefs, gainDb } from '../audio/prefs'
import { heardContextTime } from './clock'

let accent: import('tone').Synth | null = null
let tick: import('tone').Synth | null = null
let subTick: import('tone').Synth | null = null
let tone: typeof import('tone') | null = null
let audioStarted = false

export type MetronomeMode = 'quarter' | 'eighth' | 'sixteenth' | 'offbeat'

export const METRONOME_MODES: { id: MetronomeMode; label: string }[] = [
  { id: 'quarter', label: '四分' },
  { id: 'eighth', label: '八分' },
  { id: 'sixteenth', label: '十六分' },
  { id: 'offbeat', label: '反拍' },
]

export type MetronomeSound = 'accent' | 'beat' | 'half' | 'sub' | null

/** Number of scheduled ticks per quarter beat for each click mode. */
export function stepsPerBeatFor(mode: MetronomeMode): 1 | 2 | 4 {
  if (mode === 'sixteenth') return 4
  if (mode === 'eighth' || mode === 'offbeat') return 2
  return 1
}

/**
 * Which sound to play on a sub-beat step.
 * Off-beat mode keeps the count-in on the beat so the entrance is clear, then clicks only on the `&`.
 */
export function metronomeStepSound(
  stepInBeat: number,
  mode: MetronomeMode,
  downbeat: boolean,
  inCountIn: boolean,
): MetronomeSound {
  if (mode === 'offbeat') {
    if (inCountIn) return stepInBeat === 0 ? (downbeat ? 'accent' : 'beat') : null
    return stepInBeat === 1 ? 'beat' : null
  }
  if (stepInBeat === 0) return downbeat ? 'accent' : 'beat'
  if (mode === 'eighth') return stepInBeat === 1 ? 'half' : null
  if (mode === 'sixteenth') return stepInBeat === 2 ? 'half' : 'sub'
  return null
}

async function loadTone(): Promise<typeof import('tone')> {
  if (!tone) tone = await import('tone')
  return tone
}

async function ensureSynths(): Promise<void> {
  if (accent && tick && subTick) return
  const Tone = await loadTone()
  accent = new Tone.Synth({
    oscillator: { type: 'triangle' },
    envelope: { attack: 0.001, decay: 0.09, sustain: 0, release: 0.03 },
    volume: -8,
  }).toDestination()
  tick = new Tone.Synth({
    oscillator: { type: 'sine' },
    envelope: { attack: 0.001, decay: 0.05, sustain: 0, release: 0.02 },
    volume: -14,
  }).toDestination()
  subTick = new Tone.Synth({
    oscillator: { type: 'sine' },
    envelope: { attack: 0.001, decay: 0.035, sustain: 0, release: 0.015 },
    volume: -20,
  }).toDestination()
}

/** One printed metre, and how many quarter notes its bar holds. */
export interface MetreChange {
  /** Quarter-note beats from the start of the piece. */
  beat: number
  quarterBeats: number
}

/** How the click should follow a piece that changes metre partway through. */
export interface MetreMap {
  changes: readonly MetreChange[]
  /** Score beat the count-in ends on, which is where the piece begins. */
  originBeat: number
  countInBeats: number
}

/** Length of the bar that starts at `beat`, in quarter notes. */
function barLengthAt(map: MetreMap, beat: number, fallback: number): number {
  let found = fallback
  for (const change of map.changes) {
    if (change.beat > beat + 1e-6) break
    found = change.quarterBeats
  }
  return Math.max(1, found)
}

/** The click is a small synth, created the first time sound is needed. No sample library is fetched. */
export async function startMetronome(
  bpm: number,
  quarterBeatsPerMeasure: number,
  audible = true,
  metres?: MetreMap,
  mode: MetronomeMode = 'quarter',
  countInBeats = metres?.countInBeats ?? 0,
): Promise<void> {
  const Tone = await loadTone()
  await Tone.start()
  audioStarted = true
  await ensureSynths()
  stopMetronome()
  Tone.Transport.bpm.value = bpm
  Tone.Transport.position = 0
  const stepsPerBeat = stepsPerBeatFor(mode)
  const interval = stepsPerBeat === 4 ? '16n' : stepsPerBeat === 2 ? '8n' : '4n'
  let step = 0
  // Where the bar being clicked began, on the score's own beat axis. A piece that
  // changes metre partway through then accents the right beat after the change.
  let barStart = metres ? metres.originBeat - metres.countInBeats : 0
  let perMeasure = metres
    ? barLengthAt(metres, metres.originBeat, quarterBeatsPerMeasure)
    : Math.max(1, Math.round(quarterBeatsPerMeasure))
  Tone.Transport.scheduleRepeat((time) => {
    const stepIndex = step
    step += 1
    const beatIndex = Math.floor(stepIndex / stepsPerBeat)
    const stepInBeat = stepIndex % stepsPerBeat
    let downbeat = false
    if (stepInBeat === 0) {
      if (metres) {
        const scoreBeat = beatIndex - metres.countInBeats + metres.originBeat
        if (scoreBeat >= barStart + perMeasure - 1e-3) {
          barStart += perMeasure
          perMeasure = barLengthAt(metres, barStart, quarterBeatsPerMeasure)
        }
        downbeat = Math.abs(scoreBeat - barStart) < 1e-3
      } else {
        downbeat = beatIndex % perMeasure === 0
      }
    }
    if (!audible || audioPrefs.muted) return
    const sound = metronomeStepSound(stepInBeat, mode, downbeat, beatIndex < countInBeats)
    if (!sound) return
    const baseDb = gainDb(audioPrefs.metro, false)
    if (sound === 'accent' && accent) {
      accent.volume.value = baseDb
      accent.triggerAttackRelease('E5', '32n', time)
    } else if (sound === 'beat' && tick) {
      tick.volume.value = baseDb
      tick.triggerAttackRelease('C5', '32n', time)
    } else if (sound === 'half' && subTick) {
      subTick.volume.value = baseDb - 5
      subTick.triggerAttackRelease('A4', '64n', time)
    } else if (sound === 'sub' && subTick) {
      subTick.volume.value = baseDb - 9
      subTick.triggerAttackRelease('G4', '64n', time)
    }
  }, interval)
  Tone.Transport.start()
}

export function stopMetronome(): void {
  if (!audioStarted || !tone) return
  try {
    if (tone.Transport.state !== 'stopped') tone.Transport.stop()
    tone.Transport.cancel()
    tone.Transport.position = 0
  } catch {
    // The audio context has not been started yet.
  }
}

/** Transport position of the sound coming out of the speakers now, so judging lines up with the heard click. */
export function transportSeconds(): number {
  if (!tone) return 0
  const raw = tone.getContext().rawContext as AudioContext
  const heard = heardContextTime({
    stamp: raw.getOutputTimestamp?.(),
    nowMs: performance.now(),
    currentTime: raw.currentTime,
    outputLatency: raw.outputLatency ?? raw.baseLatency ?? 0,
  })
  return tone.Transport.getSecondsAtTime(Math.max(0, heard))
}
