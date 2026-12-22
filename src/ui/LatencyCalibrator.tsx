import { useCallback, useEffect, useRef, useState } from 'react'
import type { PlayedEvent } from '../judge/types'
import { mapPerformanceToTransportMs } from '../transport/clock'
import { startMetronome, stopMetronome, transportSeconds } from '../transport/metronome'
import { audioPrefs } from '../audio/prefs'
import { CALIBRATION_TAPS, calibrationProgress, clampLatency, nearestBeatSample, type CalibrationResult } from '../train/timing'

interface LatencyCalibratorProps {
  /** The settings page is on screen. Leaving it ends a running calibration, which would go on taking the keys. */
  active: boolean
  value: number
  onChange: (offsetMs: number) => void
  bind: (push: ((event: PlayedEvent) => void) | null) => void
}

const CALIBRATE_BPM = 75
const BEAT_MS = 60_000 / CALIBRATE_BPM
/** Two calibrations this close agree. */
const SAME_MS = 15

const signed = (ms: number) => (ms > 0 ? `+${ms}` : `${ms}`)

interface Outcome extends CalibrationResult {
  /** The offset in use before this calibration, for the comparison and for undo. */
  before: number
  /** Tapped on the piano rather than on the space bar or the dot, whose latency differs. */
  onPiano: boolean
}

/**
 * Clicks steadily on the real metronome until the player's taps settle. Missing beats at the start
 * never cuts the run short, and each tap is measured against the nearest beat so early taps stay
 * negative. An unsteady result never replaces the offset in use by itself.
 */
export function LatencyCalibrator({ active, value, onChange, bind }: LatencyCalibratorProps) {
  const [running, setRunning] = useState(false)
  const runningRef = useRef(running)
  runningRef.current = running
  const [tapCount, setTapCount] = useState(0)
  const [lastOffset, setLastOffset] = useState<number | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [warmingUp, setWarmingUp] = useState(true)
  const [silent, setSilent] = useState(false)
  const [flash, setFlash] = useState(false)
  const taps = useRef<number[]>([])
  const lastBeat = useRef(-1)
  /** Once a piano key is heard, only the piano counts, because the space bar has another latency. */
  const onPiano = useRef(false)
  const valueRef = useRef(value)
  valueRef.current = value
  const ready = useRef(false)
  const raf = useRef(0)
  const flashTimer = useRef(0)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  const stop = useCallback(() => {
    // Nothing is running, and the metronome may belong to another page.
    if (!runningRef.current) return
    ready.current = false
    if (raf.current) cancelAnimationFrame(raf.current)
    raf.current = 0
    if (flashTimer.current) window.clearTimeout(flashTimer.current)
    flashTimer.current = 0
    stopMetronome()
    setFlash(false)
    setRunning(false)
  }, [])

  useEffect(() => {
    if (!active) stop()
  }, [active, stop])

  const recordTap = useCallback(
    (eventPerformanceMs: number, piano: boolean) => {
      if (!ready.current || (onPiano.current && !piano)) return
      if (piano && !onPiano.current) {
        onPiano.current = true
        taps.current = []
        lastBeat.current = -1
      }
      const transportMs = mapPerformanceToTransportMs({
        eventPerformanceMs,
        performanceNowMs: performance.now(),
        transportSeconds: transportSeconds(),
      })
      const sample = nearestBeatSample(transportMs, BEAT_MS)
      if (!sample || sample.beatIndex === lastBeat.current) return
      lastBeat.current = sample.beatIndex
      taps.current.push(sample.offsetMs)
      const progress = calibrationProgress(taps.current)
      setTapCount(progress.counted)
      setWarmingUp(progress.warmingUp)
      setLastOffset(Math.round(sample.offsetMs))
      if (progress.result) {
        const result = { ...progress.result, offsetMs: clampLatency(progress.result.offsetMs) }
        setOutcome({ ...result, before: valueRef.current, onPiano: onPiano.current })
        if (result.stable) onChangeRef.current(result.offsetMs)
        stop()
      }
    },
    [stop],
  )

  useEffect(() => {
    if (!running) {
      bind(null)
      return
    }
    let cancelled = false
    taps.current = []
    lastBeat.current = -1
    onPiano.current = false
    ready.current = false
    setTapCount(0)
    setWarmingUp(true)
    setLastOffset(null)
    setOutcome(null)

    bind((event) => {
      if (event.type !== 'on') return
      recordTap(event.timeMs, true)
    })

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)) return
      if (event.code !== 'Space') return
      event.preventDefault()
      recordTap(event.timeStamp, false)
    }
    window.addEventListener('keydown', onKeyDown)

    void startMetronome(CALIBRATE_BPM, 4, true).then(() => {
      if (cancelled) {
        stopMetronome()
        return
      }
      ready.current = true
      let shownBeat = -1
      const tick = () => {
        if (cancelled || !ready.current) return
        const beatIndex = Math.floor((transportSeconds() * 1000) / BEAT_MS)
        if (beatIndex >= 0 && beatIndex !== shownBeat) {
          shownBeat = beatIndex
          setFlash(true)
          if (flashTimer.current) window.clearTimeout(flashTimer.current)
          flashTimer.current = window.setTimeout(() => setFlash(false), 120)
        }
        raf.current = requestAnimationFrame(tick)
      }
      raf.current = requestAnimationFrame(tick)
    })

    return () => {
      cancelled = true
      ready.current = false
      window.removeEventListener('keydown', onKeyDown)
      if (raf.current) cancelAnimationFrame(raf.current)
      raf.current = 0
      if (flashTimer.current) window.clearTimeout(flashTimer.current)
      flashTimer.current = 0
      stopMetronome()
      bind(null)
    }
  }, [running, bind, recordTap])

  return (
    <div className="calibrator">
      <p>
        先听稳节拍器，再跟着拍子一下一下敲同一个琴键。前两下是热身，不算；敲稳 {CALIBRATION_TAPS} 下就自动结束，不稳会多给你几下。换了耳机、音箱或电脑要重新校准。没有琴键时可以按空格或点圆点。
      </p>
      <div className="omr-actions">
        <button
          type="button"
          className={running ? 'button stop' : 'button primary'}
          onClick={(event) => {
            event.currentTarget.blur()
            if (running) {
              stop()
              return
            }
            // Without an audible click there is nothing to tap along to.
            const noClick = audioPrefs.muted || audioPrefs.metro <= 0.001
            setSilent(noClick)
            if (!noClick) setRunning(true)
          }}
        >
          {running ? '停止' : outcome ? '再测一次' : '开始校准'}
        </button>
        <button
          type="button"
          className={flash ? 'calibrator-dot is-on' : 'calibrator-dot'}
          onPointerDown={(event) => {
            if (!running) return
            event.preventDefault()
            recordTap(event.timeStamp, false)
          }}
        >
          {running ? (warmingUp ? '热身' : `${tapCount}/${Math.max(CALIBRATION_TAPS, tapCount)}`) : '点这里'}
        </button>
        <span className="device-note">
          当前偏移 {signed(value)} ms
        </span>
        {value !== 0 && !running && (
          <button
            type="button"
            className="button ghost"
            onClick={() => {
              setOutcome(null)
              onChange(0)
            }}
          >
            清零
          </button>
        )}
      </div>
      {running && (
        <p className="device-note" role="status" aria-live="polite">
          {warmingUp
            ? '先听稳拍子，再跟着敲。前两下是热身。'
            : tapCount <= CALIBRATION_TAPS
              ? `已采 ${tapCount} / ${CALIBRATION_TAPS} 下${lastOffset != null ? ` · 上一下 ${signed(lastOffset)} ms` : ''}`
              : '还不太稳，继续跟着拍子敲，稳下来就会结束。'}
        </p>
      )}
      {silent && !running && (
        <p className="device-note tone-warn" role="status">
          现在是静音，或者节拍器音量是 0，听不到拍子就没法校准。先在下面的「声音」里打开。
        </p>
      )}
      {!running && outcome != null && (
        <>
          <p className={outcome.stable ? 'device-note' : 'device-note tone-warn'} role="status">
            {outcomeText(outcome)}
            {!outcome.onPiano && ' 这次敲的不是琴键，弹琴时的延迟可能不同，最好用琴键再测一次。'}
          </p>
          <div className="omr-actions">
            {!outcome.stable && value !== outcome.offsetMs && (
              <button type="button" className="button ghost" onClick={() => onChange(outcome.offsetMs)}>
                仍然用 {signed(outcome.offsetMs)} ms
              </button>
            )}
            {value === outcome.offsetMs && value !== outcome.before && (
              <button type="button" className="button ghost" onClick={() => onChange(outcome.before)}>
                换回 {signed(outcome.before)} ms
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

/** What a finished calibration means next to the one before it. */
function outcomeText({ offsetMs, spreadMs, stable, before }: Outcome): string {
  if (!stable) return `敲得不够稳（波动 ±${spreadMs} ms），没有改动，仍用 ${signed(before)} ms。听稳拍子再测一次。`
  const change = Math.abs(offsetMs - before)
  if (change <= SAME_MS) return `校准完成：${signed(offsetMs)} ms，和原来几乎一样，说明校准是准的。`
  if (before === 0) return `校准完成：${signed(offsetMs)} ms，已应用。想确认的话再测一次，两次接近就准。`
  return `校准完成：${signed(before)} → ${signed(offsetMs)} ms，已应用。换过耳机、音箱或电脑就正常；没换过，请再测一次，两次接近才可信。`
}
