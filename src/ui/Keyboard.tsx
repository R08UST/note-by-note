import type { CSSProperties, PointerEvent } from 'react'
import type { PlayedEvent, ScoreNote } from '../judge/types'
import { keyLabel } from '../midi/keyboardMap'
import { noteName } from '../score/pitch'

const BLACK = new Set([1, 3, 6, 8, 10])

function isBlack(pitch: number): boolean {
  return BLACK.has(((pitch % 12) + 12) % 12)
}

export function keyboardBounds(notes: ScoreNote[]): { low: number; high: number } {
  let low = 48
  let high = 84
  for (const note of notes) {
    low = Math.min(low, note.pitch)
    high = Math.max(high, note.pitch)
  }
  low -= ((low % 12) + 12) % 12
  if (((high % 12) + 12) % 12 !== 0) high += 12 - (((high % 12) + 12) % 12)
  return { low, high }
}

/** Widen a range so both ends are white keys. A black key at the end would hang over the edge of the keybed. */
export function whiteEdges(low: number, high: number): { low: number; high: number } {
  return { low: isBlack(low) ? low - 1 : low, high: isBlack(high) ? high + 1 : high }
}

/**
 * Where a key sits on the keybed, as fractions of its width. White keys share the row
 * evenly, and a black key is centred on the edge after the white key below it.
 */
export function keyLane(pitch: number, low: number, high: number): { left: number; width: number; black: boolean } {
  let whites = 0
  let below = -1
  for (let key = low; key <= high; key += 1) {
    if (isBlack(key)) continue
    if (key <= pitch) below = whites
    whites += 1
  }
  if (!isBlack(pitch)) return { left: below / whites, width: 1 / whites, black: false }
  const width = 0.58 / whites
  return { left: (below + 1) / whites - width / 2, width, black: true }
}

interface KeyboardProps {
  low: number
  high: number
  pressed: ReadonlySet<number>
  flashes: Readonly<Record<number, 'hit' | 'wrong' | 'miss' | 'extra'>>
  targets: readonly number[]
  hints: readonly number[]
  /** Pitches currently sounding in listen mode, coloured by hand. */
  hands?: Readonly<Record<number, 'L' | 'R'>>
  /** The computer key printed on each key. */
  labels?: (pitch: number) => string | undefined
  onEvent: (event: PlayedEvent) => void
}

export function Keyboard({ low, high, pressed, flashes, targets, hints, hands = {}, labels = keyLabel, onEvent }: KeyboardProps) {
  const pitches: number[] = []
  for (let pitch = low; pitch <= high; pitch += 1) pitches.push(pitch)
  const whites = pitches.filter((pitch) => !isBlack(pitch))
  const blacks = pitches.filter((pitch) => isBlack(pitch))
  const targetSet = new Set(targets)
  const hintSet = new Set(hints)

  const emit = (pitch: number, type: 'on' | 'off') => {
    onEvent({ pitch, velocity: type === 'on' ? 100 : 0, timeMs: performance.now(), type, source: 'screen' })
  }

  const press = (pitch: number, event: PointerEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    emit(pitch, 'on')
  }
  const release = (pitch: number, event: PointerEvent<HTMLButtonElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    emit(pitch, 'off')
  }

  const classFor = (pitch: number, black: boolean) => {
    const names = [black ? 'key black' : 'key white']
    if (pressed.has(pitch)) names.push('is-down')
    if (hands[pitch] === 'R') names.push('is-hand-r')
    if (hands[pitch] === 'L') names.push('is-hand-l')
    if (targetSet.has(pitch)) names.push('is-target')
    else if (hintSet.has(pitch)) names.push('is-hint')
    const flash = flashes[pitch]
    if (flash) names.push(`flash-${flash}`)
    return names.join(' ')
  }

  return (
    <div className="keybed" style={{ '--white-count': whites.length } as CSSProperties}>
      <div className="white-row">
        {whites.map((pitch) => (
          <button
            key={pitch}
            type="button"
            className={classFor(pitch, false)}
            data-note={noteName(pitch)}
            aria-label={noteName(pitch)}
            onPointerDown={(event) => press(pitch, event)}
            onPointerUp={(event) => release(pitch, event)}
            onPointerCancel={(event) => release(pitch, event)}
          >
            <span className={pitch % 12 === 0 ? 'key-name is-c' : 'key-name'}>{noteName(pitch)}</span>
            {labels(pitch) && <kbd>{labels(pitch)}</kbd>}
          </button>
        ))}
      </div>
      {blacks.map((pitch) => {
        const lane = keyLane(pitch, low, high)
        const center = (lane.left + lane.width / 2) * 100
        return (
          <button
            key={pitch}
            type="button"
            className={classFor(pitch, true)}
            data-note={noteName(pitch)}
            aria-label={noteName(pitch)}
            style={{ left: `${center}%` }}
            onPointerDown={(event) => press(pitch, event)}
            onPointerUp={(event) => release(pitch, event)}
            onPointerCancel={(event) => release(pitch, event)}
          >
            {labels(pitch) && <kbd>{labels(pitch)}</kbd>}
          </button>
        )
      })}
    </div>
  )
}
