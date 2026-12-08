import type { PlayedEvent, ScoreNote } from '../judge/types'

export interface PedalClarityReport {
  /** Number of pedal lifts recorded during the take. */
  changes: number
  /** Measures where the pedal stayed held down across the barline without lifting. */
  blurryMeasures: number[]
  tip: string
}

export interface ExpressionReport {
  /** Median MIDI velocity (1–127) for right-hand strikes, or null without enough data. */
  rightVelocity: number | null
  /** Median MIDI velocity (1–127) for left-hand strikes, or null without enough data. */
  leftVelocity: number | null
  /** Spread between soft (p10) and loud (p90) strikes in MIDI velocity units. */
  dynamicRange: number | null
  /** Short Chinese advice about hand balance, when both hands played. */
  balanceTip: string | null
  /** Pedal change cleanliness across barlines, when sustain pedal events were recorded. */
  pedal?: PedalClarityReport
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  const index = (sorted.length - 1) * p
  const low = Math.floor(index)
  const high = Math.ceil(index)
  if (low === high) return sorted[low]!
  return sorted[low]! + (sorted[high]! - sorted[low]!) * (index - low)
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return Math.round(percentile(sorted, 0.5))
}

function pedalDownAt(sortedPedal: readonly { timeMs: number; down: boolean }[], timeMs: number): boolean {
  let down = false
  for (const event of sortedPedal) {
    if (event.timeMs <= timeMs) down = event.down
    else break
  }
  return down
}

function lastLiftBefore(sortedPedal: readonly { timeMs: number; down: boolean }[], timeMs: number): number | null {
  let last: number | null = null
  for (const event of sortedPedal) {
    if (event.timeMs > timeMs) break
    if (!event.down) last = event.timeMs
  }
  return last
}

/**
 * Evaluates hand velocity balance, dynamic range, and sustain-pedal cleanliness across
 * barlines from a finished take's MIDI events and pedal log.
 */
export function analyzeExpression(options: {
  notes: readonly ScoreNote[]
  events: readonly PlayedEvent[]
  pedal?: readonly { timeMs: number; down: boolean }[]
  /** Earliest strike time per measure on the same clock as `pedal`. */
  measureTimes?: ReadonlyMap<number, number>
}): ExpressionReport | undefined {
  const { notes, events, pedal = [], measureTimes } = options
  const ons = events.filter((event) => event.type === 'on' && event.velocity > 0)
  const hasRealVelocity =
    ons.length > 0 && (ons.some((event) => event.source === 'midi') || new Set(ons.map((event) => event.velocity)).size > 1)

  let rightVelocity: number | null = null
  let leftVelocity: number | null = null
  let dynamicRange: number | null = null
  let balanceTip: string | null = null

  if (hasRealVelocity) {
    const rightPitches = new Set(notes.filter((note) => note.hand === 'R').map((note) => note.pitch))
    const leftPitches = new Set(notes.filter((note) => note.hand === 'L').map((note) => note.pitch))
    const onlyRight = rightPitches.size > 0 && leftPitches.size === 0
    const onlyLeft = leftPitches.size > 0 && rightPitches.size === 0

    const rh: number[] = []
    const lh: number[] = []
    for (const event of ons) {
      if (onlyRight) {
        rh.push(event.velocity)
      } else if (onlyLeft) {
        lh.push(event.velocity)
      } else {
        const inR = rightPitches.has(event.pitch)
        const inL = leftPitches.has(event.pitch)
        if (inR && !inL) rh.push(event.velocity)
        else if (inL && !inR) lh.push(event.velocity)
        else if (event.pitch >= 60) rh.push(event.velocity)
        else lh.push(event.velocity)
      }
    }
    if (rh.length >= 3) rightVelocity = median(rh)
    if (lh.length >= 3) leftVelocity = median(lh)
    if (ons.length >= 8) {
      const sorted = ons.map((event) => event.velocity).sort((a, b) => a - b)
      dynamicRange = Math.round(percentile(sorted, 0.9) - percentile(sorted, 0.1))
    }
    if (rightVelocity != null && leftVelocity != null) {
      const diff = rightVelocity - leftVelocity
      if (diff <= -5) balanceTip = '左手比右手更响，试着把左手轻一点，让右手旋律浮出来。'
      else if (diff < 5) balanceTip = '左右手几乎一样响，左手可以再收轻一点，突出右手旋律。'
      else if (diff > 32) balanceTip = '左手偏弱，低音支撑可以再稳一点。'
      else balanceTip = '左右手音量分层清楚。'
    }
  }

  let pedalReport: PedalClarityReport | undefined
  if (pedal.length >= 2 && measureTimes && measureTimes.size >= 2) {
    const sortedPedal = [...pedal].sort((a, b) => a.timeMs - b.timeMs)
    const bars = [...measureTimes.entries()].sort((a, b) => a[0] - b[0])
    const blurryMeasures: number[] = []
    for (let index = 1; index < bars.length; index += 1) {
      const [measure, t0] = bars[index]!
      const heldBefore = pedalDownAt(sortedPedal, t0 - 140)
      if (!heldBefore) continue
      const prevLift = lastLiftBefore(sortedPedal, t0 - 140)
      // Only flag when the pedal was already holding resonance from earlier in the previous bar.
      if (prevLift != null && t0 - prevLift < 220) continue
      const liftedAroundBarline = sortedPedal.some(
        (event) => !event.down && event.timeMs >= t0 - 140 && event.timeMs <= t0 + 450,
      )
      if (!liftedAroundBarline) blurryMeasures.push(measure)
    }
    const changes = sortedPedal.filter((event) => !event.down).length
    const shown = blurryMeasures.slice(0, 5).join('、')
    const tip =
      blurryMeasures.length === 0
        ? '换小节时踏板换得比较干净。'
        : `第 ${shown}${blurryMeasures.length > 5 ? ' 等' : ''} 小节换小节时踏板没松开，声音容易混在一起。`
    pedalReport = { changes, blurryMeasures, tip }
  }

  if (rightVelocity == null && leftVelocity == null && dynamicRange == null && !pedalReport) {
    return undefined
  }
  return {
    rightVelocity,
    leftVelocity,
    dynamicRange,
    balanceTip,
    ...(pedalReport && { pedal: pedalReport }),
  }
}
