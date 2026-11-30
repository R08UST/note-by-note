#!/usr/bin/env node
/**
 * Build the velocity-layered piano samples from the Salamander Grand Piano V3 Ogg
 * Vorbis archive.
 *
 * The app ships several dynamic layers so soft playing sounds soft — duller, rounder,
 * less hammer — instead of merely quieter. The light set has three, the full set six
 * with longer tails (`PIANO_SETS` in `src/audio/layers.ts`). Within one pitch the layers are
 * brought to the same RMS, so at runtime the velocity curve alone decides loudness and
 * the layer decides timbre. The pitch-to-pitch balance of the middle layer is left
 * alone, so the keyboard keeps the piano's natural roll-off from bass to treble.
 *
 * Usage: node scripts/build-piano-layers.mjs <extracted-ogg-dir> [--set light|full] [--out dir]
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { PIANO_SETS, SAMPLE_NOTES, sampleFile } from '../src/audio/layers.ts'

/** Pitches the runtime interpolates from, read from the module that defines them. */
const NOTES = SAMPLE_NOTES

const setIndex = process.argv.indexOf('--set')
const SET = PIANO_SETS[setIndex >= 0 ? process.argv[setIndex + 1] : 'light']
if (!SET) throw new Error('--set must be light or full')
/** The strikes that become layers, each with its Salamander layer (1-16). */
const LAYERS = SET.layers
/** Salamander's layer 10, a plain mezzo-forte, is the level the others are matched to. */
const REFERENCE_SOURCE = 10

/** Never lift a soft strike by more than this, or its noise floor rises with it. */
const MAX_BOOST_DB = 12
/** Never let a sample peak above this, so a full chord keeps headroom. */
const PEAK_CEILING_DB = -1
/** Bitrate per sample. 80k Vorbis is transparent enough for a piano; the full set spends a little more. */
const BITRATE = SET.id === 'full' ? '96k' : '80k'
/** Extra seconds of tail the full set keeps, so pedalled bass and middle notes ring on. */
const EXTRA_TAIL = SET.id === 'full' ? { low: 2, high: 1 } : { low: 0, high: 0 }

/**
 * How long each sample is kept. Bass strings ring longest, but past a few seconds the
 * tail is masked by the rest of the music, and every extra second costs decoded memory
 * in the browser.
 */
function keepSeconds(note) {
  const octave = Number(note.replace(/[A-G]#?/, ''))
  if (octave <= 1) return 7 + EXTRA_TAIL.low
  if (octave <= 2) return 6 + EXTRA_TAIL.low
  if (octave <= 4) return 5 + EXTRA_TAIL.low
  return 3.5 + EXTRA_TAIL.high
}

/**
 * RMS and peak of the first stretch of a file, in dBFS. volumedetect reports on stderr
 * and ffmpeg exits 0 even when it prints a warning, so stderr is read directly.
 */
function measure(file, seconds) {
  const run = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-i', file, '-t', String(seconds), '-af', 'volumedetect', '-f', 'null', '-'],
    { encoding: 'utf8' },
  )
  const text = String(run.stderr ?? '')
  const mean = Number(/mean_volume: (-?[\d.]+) dB/.exec(text)?.[1])
  const peak = Number(/max_volume: (-?[\d.]+) dB/.exec(text)?.[1])
  if (!Number.isFinite(mean) || !Number.isFinite(peak)) throw new Error(`cannot measure ${file}`)
  return { mean, peak }
}

function encode(input, target, keep, gainDb) {
  const fadeStart = Math.max(0, keep - 1)
  execFileSync('ffmpeg', [
    '-hide_banner', '-v', 'error', '-y',
    '-i', input,
    '-t', String(keep),
    '-af', `volume=${gainDb.toFixed(2)}dB,afade=t=out:st=${fadeStart.toFixed(2)}:d=1`,
    '-c:a', 'libvorbis', '-b:a', BITRATE,
    target,
  ])
}

function main() {
  const source = process.argv[2]
  if (!source) throw new Error('usage: build-piano-layers.mjs <extracted-ogg-dir> [--out dir]')
  const outIndex = process.argv.indexOf('--out')
  const out = outIndex >= 0 ? process.argv[outIndex + 1] : `public/samples/${SET.dir}`

  for (const layer of LAYERS) mkdirSync(join(out, layer.id), { recursive: true })

  let bytes = 0
  let seconds = 0
  const skipped = []
  for (const note of NOTES) {
    const keep = keepSeconds(note)
    const window = Math.min(2, keep)
    // The middle layer keeps its natural level; it is what the ear expects of this key.
    const reference = measure(join(source, `${note}v${REFERENCE_SOURCE}.ogg`), window)
    for (const layer of LAYERS) {
      const input = join(source, `${note}v${layer.source}.ogg`)
      const { mean, peak } = measure(input, window)
      let gain = reference.mean - mean
      // A boost that would clip is traded for a lower peak; the sample stays usable.
      if (gain > MAX_BOOST_DB) {
        skipped.push(`${note}/${layer.id} wanted +${gain.toFixed(1)}dB, capped at +${MAX_BOOST_DB}`)
        gain = MAX_BOOST_DB
      }
      gain = Math.min(gain, PEAK_CEILING_DB - peak)
      const target = join(out, layer.id, `${sampleFile(note)}.ogg`)
      encode(input, target, keep, gain)
      bytes += statSync(target).size
      seconds += keep
    }
  }

  if (skipped.length > 0) console.log(`capped:\n  ${skipped.join('\n  ')}`)
  console.log(`${LAYERS.length} layers x ${NOTES.length} notes = ${LAYERS.length * NOTES.length} files`)
  console.log(`ogg ${(bytes / 1048576).toFixed(1)} MB`)
  console.log(`decoded ${((seconds * 48000 * 2 * 4) / 1048576).toFixed(0)} MB`)
}

main()
