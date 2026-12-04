import { useCallback, useEffect, useRef, useState } from 'react'
import type { PlayedEvent } from '../judge/types'
import { mapPerformanceToTransportMs } from '../transport/clock'
import { startMetronome, stopMetronome, transportSeconds } from '../transport/metronome'
import { nearestBeatSample, summarizeCalibration, type CalibrationResult } from '../train/timing'

interface LatencyCalibratorProps {
  value: number
  onChange: (offsetMs: number) => void
  bind: (push: ((event: PlayedEvent) => void) | null) => void
}

const CALIBRATE_BPM = 75
const BEAT_MS = 60_000 / CALIBRATE_BPM
const TARGET_TAPS = 8

/**
 * Clicks steadily on the real metronome until the player taps eight distinct beats.
 * Missing beats at the start never cuts the run short, and each tap is measured against
 * the nearest beat so early taps stay negative.
 */
export function LatencyCalibrator({ value, onChange, bind }: LatencyCalibratorProps) {
  const [running, setRunning] = useState(false)
  const [tapCount, setTapCount] = useState(0)
  const [lastOffset, setLastOffset] = useState<number | null>(null)
  const [doneResult, setDoneResult] = useState<CalibrationResult | null>(null)
  const [flash, setFlash] = useState(false)
  const taps = useRef<number[]>([])
  const lastBeat = useRef(-1)
  const ready = useRef(false)
  const raf = useRef(0)
  const flashTimer = useRef(0)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  const stop = useCallback(() => {
    ready.current = false
    if (raf.current) cancelAnimationFrame(raf.current)
    raf.current = 0
    if (flashTimer.current) window.clearTimeout(flashTimer.current)
    flashTimer.current = 0
    stopMetronome()
    setFlash(false)
    setRunning(false)
  }, [])

  const recordTap = useCallback(
    (eventPerformanceMs: number) => {
      if (!ready.current) return
      const transportMs = mapPerformanceToTransportMs({
        eventPerformanceMs,
        performanceNowMs: performance.now(),
        transportSeconds: transportSeconds(),
      })
      const sample = nearestBeatSample(transportMs, BEAT_MS)
      if (!sample || sample.beatIndex === lastBeat.current) return
      lastBeat.current = sample.beatIndex
      taps.current.push(sample.offsetMs)
      setTapCount(taps.current.length)
      setLastOffset(Math.round(sample.offsetMs))
      if (taps.current.length >= TARGET_TAPS) {
        const result = summarizeCalibration(taps.current)
        onChangeRef.current(result.offsetMs)
        setDoneResult(result)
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
    ready.current = false
    setTapCount(0)
    setLastOffset(null)
    setDoneResult(null)

    bind((event) => {
      if (event.type !== 'on') return
      recordTap(event.timeMs)
    })

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)) return
      if (event.code !== 'Space') return
      event.preventDefault()
      recordTap(performance.now())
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
        先听稳节拍器，准备好后跟着拍子在琴键上敲 {TARGET_TAPS} 下（也可以点圆点或按空格）。漏掉前面几拍没关系，系统会取 {TARGET_TAPS} 下偏移的中位数并自动应用。
      </p>
      <div className="omr-actions">
        <button
          type="button"
          className={running ? 'button stop' : 'button primary'}
          onClick={(event) => {
            event.currentTarget.blur()
            if (running) stop()
            else setRunning(true)
          }}
        >
          {running ? '停止' : '开始校准'}
        </button>
        <button
          type="button"
          className={flash ? 'calibrator-dot is-on' : 'calibrator-dot'}
          onPointerDown={(event) => {
            if (!running) return
            event.preventDefault()
            recordTap(performance.now())
          }}
        >
          {running ? `${tapCount}/${TARGET_TAPS}` : '点这里'}
        </button>
        <span className="device-note">
          当前偏移 {value > 0 ? `+${value}` : value} ms
        </span>
        {value !== 0 && !running && (
          <button
            type="button"
            className="button ghost"
            onClick={() => {
              setDoneResult(null)
              onChange(0)
            }}
          >
            清零
          </button>
        )}
      </div>
      {running && (
        <p className="device-note" role="status" aria-live="polite">
          {tapCount === 0
            ? `先听稳拍子，准备好后敲任意琴键或空格（0 / ${TARGET_TAPS}）`
            : `已采 ${tapCount} / ${TARGET_TAPS} 拍${lastOffset != null ? ` · 上一下 ${lastOffset > 0 ? `+${lastOffset}` : lastOffset} ms` : ''}`}
        </p>
      )}
      {!running && doneResult != null && (
        <p className={doneResult.stable ? 'device-note' : 'device-note tone-warn'} role="status">
          {doneResult.stable
            ? `校准完成：中位数 ${doneResult.offsetMs > 0 ? `+${doneResult.offsetMs}` : doneResult.offsetMs} ms（离散度 ±${doneResult.spreadMs} ms，已应用）`
            : `校准完成：中位数 ${doneResult.offsetMs > 0 ? `+${doneResult.offsetMs}` : doneResult.offsetMs} ms（已应用），但敲击波动较大（±${doneResult.spreadMs} ms），建议听稳拍子重测一次。`}
        </p>
      )}
    </div>
  )
}
