import { useEffect, useImperativeHandle, useRef, type Ref } from 'react'
import { GRADE_COLOR, HIT_STYLES, NOTE_STYLES, drawParticle, stepParticles, type HitStyleId, type NoteStyleId, type Particle } from '../game/skins'
import { GRADE_LABEL, type Grade } from '../game/tally'
import type { ScoreNote } from '../judge/types'
import { keyLane } from './Keyboard'
import type { ScoreHandle } from './ScoreView'

// ponytail: a fixed look-ahead in seconds. Make it a setting if players ask for a faster or slower fall.
const AHEAD_SECONDS = 2.4

export interface StageHandle extends ScoreHandle {
  /** Show the grade of one judged strike on its key. */
  judged(noteId: string | undefined, pitch: number, hand: 'L' | 'R', grade: Grade): void
  key(pitch: number, down: boolean): void
}

interface GameStageProps {
  notes: ScoreNote[]
  low: number
  high: number
  bpm: number
  noteStyle: NoteStyleId
  hitStyle: HitStyleId
  /** The score beat now, or null while no run is going. Negative during the count-in. */
  clock: () => number | null
  ref?: Ref<StageHandle>
}

/**
 * The falling-note stage of 游戏. A note reaches the bottom edge, where the keyboard
 * begins, on its beat. A hit note bursts and disappears. A missed one greys out and
 * falls past.
 */
export function GameStage({ notes, low, high, bpm, noteStyle, hitStyle, clock, ref }: GameStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const live = useRef({
    beat: 0,
    gone: new Set<string>(),
    missed: new Set<string>(),
    held: new Set<number>(),
    particles: [] as Particle[],
    /** Waiting to be spawned by the draw loop, which knows the canvas size. */
    queued: [] as { pitch: number; hand: 'L' | 'R'; grade: Grade }[],
  })
  const props = useRef({ notes, low, high, bpm, noteStyle, hitStyle, clock })
  useEffect(() => {
    props.current = { notes, low, high, bpm, noteStyle, hitStyle, clock }
  })

  useImperativeHandle(
    ref,
    () => ({
      prepare(_hands, beat) {
        const state = live.current
        state.beat = beat
        state.gone.clear()
        state.missed.clear()
        state.particles = []
        state.queued = []
      },
      setBeat() {
        // The stage reads the transport itself, so it also moves during the count-in.
      },
      colorNote() {},
      judged(noteId, pitch, hand, grade) {
        const state = live.current
        if (noteId && grade === 'miss') state.missed.add(noteId)
        else if (noteId && grade !== 'wrong') state.gone.add(noteId)
        state.queued.push({ pitch, hand, grade })
      },
      key(pitch, down) {
        if (down) live.current.held.add(pitch)
        else live.current.held.delete(pitch)
      },
    }),
    [],
  )

  useEffect(() => {
    let frame = 0
    let last = performance.now()
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw)
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const canvas = canvasRef.current
      const width = canvas?.clientWidth ?? 0
      const height = canvas?.clientHeight ?? 0
      const ctx = canvas?.getContext('2d')
      if (!canvas || !ctx || width === 0 || height === 0) return
      const ratio = window.devicePixelRatio || 1
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio)
        canvas.height = Math.round(height * ratio)
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)

      const { notes, low, high, bpm, noteStyle, hitStyle, clock } = props.current
      const style = NOTE_STYLES[noteStyle]
      const state = live.current
      const beat = clock() ?? state.beat
      state.beat = beat
      const ahead = (AHEAD_SECONDS * bpm) / 60
      const perBeat = height / ahead
      const y = (at: number) => height - (at - beat) * perBeat

      style.background(ctx, width, height, beat, now / 1000)

      // Guides: a line at every C, and one across at every beat.
      ctx.fillStyle = style.guide
      for (let pitch = low; pitch <= high; pitch += 1) {
        if (pitch % 12 === 0) ctx.fillRect(Math.round(keyLane(pitch, low, high).left * width), 0, 1, height)
      }
      for (let at = Math.ceil(beat); at <= beat + ahead; at += 1) ctx.fillRect(0, Math.round(y(at)), width, 1)

      // A held key lights its lane.
      for (const pitch of state.held) {
        const lane = keyLane(pitch, low, high)
        const glow = ctx.createLinearGradient(0, height * 0.55, 0, height)
        glow.addColorStop(0, 'rgba(255, 255, 255, 0)')
        glow.addColorStop(1, style.dark ? 'rgba(255, 255, 255, 0.22)' : 'rgba(36, 28, 22, 0.12)')
        ctx.fillStyle = glow
        ctx.fillRect(lane.left * width, height * 0.55, lane.width * width, height * 0.45)
      }

      // Black-key notes are drawn last so they sit on top, as the keys do.
      for (const black of [false, true]) {
        for (const note of notes) {
          if (state.gone.has(note.id)) continue
          const lane = keyLane(note.pitch, low, high)
          if (lane.black !== black) continue
          const bottom = y(note.beat)
          const top = y(note.beat + Math.max(note.duration, 0.125))
          if (top > height || bottom < 0) continue
          const w = Math.max(3, lane.width * width - 3)
          style.bar(ctx, {
            x: lane.left * width + 1.5,
            y: top + 1,
            w,
            h: Math.max(6, bottom - top - 2),
            hand: note.hand,
            black,
            missed: state.missed.has(note.id),
          })
        }
      }

      // The hit line pulses on every beat.
      const pulse = 1 - (((beat % 1) + 1) % 1)
      ctx.save()
      if (style.dark) {
        ctx.shadowColor = style.line
        ctx.shadowBlur = 10 + 14 * pulse
      }
      ctx.globalAlpha = 0.55 + 0.45 * pulse
      ctx.fillStyle = style.line
      ctx.fillRect(0, height - 3, width, 3)
      ctx.restore()

      for (const hit of state.queued) {
        const lane = keyLane(hit.pitch, low, high)
        const x = (lane.left + lane.width / 2) * width
        const laneWidth = lane.width * width
        const color = style.hand[hit.hand]
        if (hit.grade === 'miss' || hit.grade === 'wrong') {
          state.particles.push({ kind: 'lane', x, y: height, vx: 0, vy: 0, gravity: 0, life: 0.35, max: 0.35, size: laneWidth, color: GRADE_COLOR[hit.grade] })
        } else {
          state.particles.push(...HIT_STYLES[hitStyle].spawn(x, height - 2, laneWidth, color, hit.grade === 'perfect'))
        }
        state.particles.push({
          kind: 'text',
          x: Math.min(width - 50, Math.max(50, x)),
          y: height - 34,
          vx: 0,
          vy: -70,
          gravity: 0,
          life: 0.7,
          max: 0.7,
          size: hit.grade === 'perfect' ? 20 : 16,
          color: GRADE_COLOR[hit.grade],
          text: GRADE_LABEL[hit.grade],
        })
      }
      state.queued = []

      state.particles = stepParticles(state.particles, dt)
      ctx.globalCompositeOperation = style.dark ? 'lighter' : 'source-over'
      for (const p of state.particles) {
        if (p.kind === 'text') continue
        drawParticle(ctx, p, height)
      }
      ctx.globalCompositeOperation = 'source-over'
      for (const p of state.particles) if (p.kind === 'text') drawParticle(ctx, p, height)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [])

  return <canvas className="game-canvas" ref={canvasRef} aria-label="下落音符" />
}
