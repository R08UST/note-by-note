#!/usr/bin/env node
/**
 * Build the sustain-pedal resonance impulse response from the shipped piano samples.
 *
 * With the pedal down every damper is off, so each string rings along with whatever is
 * played. A string answers the sound reaching it with its own decaying tone, so the
 * whole open piano answers with the sum of every string's tone. That sum, heard as an
 * impulse response, is what the engine convolves the piano with while the pedal is down.
 *
 * Each soft-layer recording stands in for its own string and the two semitones above it
 * (repitched), which covers the keyboard. The hammer is trimmed off so only the ringing
 * string is left. The file is stored peak-normalized, because Vorbis drops detail in a
 * very quiet file; the script prints the gain that puts the resonance RESONANCE_DB
 * below the dry note in the register that blooms most, and that number is `RESONANCE_IR_DB` in `src/audio/engine.ts`.
 *
 * Usage: node scripts/build-resonance.mjs [--out public/samples/piano/resonance.ogg]
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SAMPLE_NOTES, sampleFile } from '../src/audio/layers.ts'

const SOURCE = 'public/samples/piano/soft'
const RATE = 48000
/** Skip the hammer strike so only the ringing string is left in the response. */
const TRIM_SECONDS = 0.08
/** Length of the response. The bloom past this is masked by the music. */
const KEEP_SECONDS = 3
/** Where the loudest register's resonance sits against the dry note, in dB. */
const RESONANCE_DB = -12
/** Notes the level is checked on, bass to treble. */
const PROBES = ['A1', 'C3', 'C4', 'A4', 'C6']

/** RMS and peak in dBFS. `graph` is a filter_complex that volumedetect is appended to. */
function rmsDb(inputs, graph = '[0:a]anull') {
  const run = spawnSync('ffmpeg', ['-hide_banner', ...inputs, '-filter_complex', `${graph},volumedetect`, '-f', 'null', '-'], {
    encoding: 'utf8',
  })
  const text = String(run.stderr ?? '')
  const mean = Number(/mean_volume: (-?[\d.]+) dB/.exec(text)?.[1])
  const peak = Number(/max_volume: (-?[\d.]+) dB/.exec(text)?.[1])
  if (!Number.isFinite(mean)) throw new Error(`cannot measure:\n${text.slice(-800)}`)
  return { mean, peak }
}

function main() {
  const outIndex = process.argv.indexOf('--out')
  const out = outIndex >= 0 ? process.argv[outIndex + 1] : 'public/samples/piano/resonance.ogg'
  const work = mkdtempSync(join(tmpdir(), 'resonance-'))
  const raw = join(work, 'raw.wav')
  try {
    const inputs = []
    const chains = []
    let index = 0
    for (const note of SAMPLE_NOTES) {
      const file = join(SOURCE, `${sampleFile(note)}.ogg`)
      // Every string gets the same energy, or the long, loud bass strings would drown the rest.
      const level = rmsDb(['-ss', String(TRIM_SECONDS), '-t', '2', '-i', file]).mean
      for (const shift of [0, 1, 2]) {
        inputs.push('-i', file)
        const rate = Math.round(RATE * Math.pow(2, shift / 12))
        chains.push(
          `[${index}:a]asetrate=${rate},aresample=${RATE},atrim=start=${TRIM_SECONDS},asetpts=PTS-STARTPTS,` +
            `afade=t=in:d=0.01,atrim=end=${KEEP_SECONDS},apad=whole_dur=${KEEP_SECONDS},volume=${(-30 - level).toFixed(2)}dB[s${index}]`,
        )
        index += 1
      }
    }
    const mix = `${chains.join(';')};${Array.from({ length: index }, (_, i) => `[s${i}]`).join('')}` +
      `amix=inputs=${index}:normalize=0,volume=${(1 / index).toFixed(5)},` +
      `afade=t=out:st=${KEEP_SECONDS - 1.5}:d=1.5[out]`
    execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...inputs, '-filter_complex', mix, '-map', '[out]', '-c:a', 'pcm_f32le', raw])

    // Probe the keyboard with the layer most notes play on. The register that blooms most
    // is set to RESONANCE_DB; the rest sits below it.
    let gain = Infinity
    for (const note of PROBES) {
      const probe = join('public/samples/piano/mid', `${note}.ogg`)
      const dry = rmsDb(['-t', String(KEEP_SECONDS), '-i', probe])
      const wet = rmsDb(['-t', String(KEEP_SECONDS), '-i', probe, '-i', raw], '[0:a][1:a]afir=irnorm=-1')
      console.log(`${note}: resonance ${(wet.mean - dry.mean).toFixed(1)} dB against the dry note, before scaling`)
      gain = Math.min(gain, dry.mean + RESONANCE_DB - wet.mean)
    }
    const lift = -1 - rmsDb(['-i', raw]).peak

    execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-i', raw, '-af', `volume=${lift.toFixed(2)}dB`, '-c:a', 'libvorbis', '-b:a', '96k', out])
    console.log(`${index} strings, ${(statSync(out).size / 1024).toFixed(0)} KB -> ${out}`)
    console.log(`RESONANCE_IR_DB = ${(gain - lift).toFixed(1)}`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

main()
