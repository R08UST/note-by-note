import type { Hand } from '../judge/types'
import type { Grade } from './tally'

type Ctx = CanvasRenderingContext2D

/** One falling note, in canvas pixels. `y` is the top edge. */
export interface Bar {
  x: number
  y: number
  w: number
  h: number
  hand: Hand
  black: boolean
  missed: boolean
}

export interface NoteStyle {
  zh: string
  /** Light effects add up on a dark stage. On a light one they would wash out. */
  dark: boolean
  hand: Record<Hand, string>
  line: string
  /** Octave and beat guides. */
  guide: string
  background(ctx: Ctx, w: number, h: number, beat: number, seconds: number): void
  bar(ctx: Ctx, bar: Bar): void
}

function rounded(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2))
}

/** A fixed pseudo-random number for index `i`, so the star field does not jump between frames. */
function seeded(i: number): number {
  const s = Math.sin(i * 12.9898) * 43758.5453
  return s - Math.floor(s)
}

export const NOTE_STYLES = {
  neon: {
    zh: '霓虹',
    dark: true,
    hand: { R: '#ff4fd8', L: '#33e1ff' },
    line: '#ffffff',
    guide: 'rgba(160, 120, 255, 0.12)',
    background(ctx, w, h) {
      const sky = ctx.createLinearGradient(0, 0, 0, h)
      sky.addColorStop(0, '#05040c')
      sky.addColorStop(1, '#1a0b2e')
      ctx.fillStyle = sky
      ctx.fillRect(0, 0, w, h)
    },
    bar(ctx, bar) {
      const color = bar.missed ? '#4a4560' : this.hand[bar.hand]
      const body = ctx.createLinearGradient(0, bar.y, 0, bar.y + bar.h)
      body.addColorStop(0, `${color}22`)
      body.addColorStop(1, `${color}cc`)
      ctx.shadowColor = color
      ctx.shadowBlur = bar.missed ? 0 : 16
      rounded(ctx, bar.x, bar.y, bar.w, bar.h, 5)
      ctx.fillStyle = body
      ctx.fill()
      ctx.lineWidth = 2
      ctx.strokeStyle = color
      ctx.stroke()
      ctx.shadowBlur = 0
      if (!bar.missed) {
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(bar.x + 3, bar.y + bar.h - 4, bar.w - 6, 2)
      }
    },
  },
  galaxy: {
    zh: '星空',
    dark: true,
    hand: { R: '#ffd166', L: '#8ab4ff' },
    line: '#cfe0ff',
    guide: 'rgba(140, 170, 255, 0.08)',
    background(ctx, w, h, beat, seconds) {
      const sky = ctx.createRadialGradient(w / 2, h * 1.1, 0, w / 2, h * 1.1, h * 1.4)
      sky.addColorStop(0, '#1d2a5c')
      sky.addColorStop(1, '#03040d')
      ctx.fillStyle = sky
      ctx.fillRect(0, 0, w, h)
      // The stars drift down slowly with the music, behind the notes.
      for (let i = 0; i < 90; i += 1) {
        const x = seeded(i) * w
        const y = (((seeded(i + 500) * h + beat * 18 * (0.4 + seeded(i + 900))) % h) + h) % h
        const glow = 0.35 + 0.65 * Math.abs(Math.sin(seconds * (0.8 + seeded(i + 1300) * 2) + i))
        ctx.fillStyle = `rgba(255, 255, 255, ${(glow * 0.8).toFixed(2)})`
        ctx.fillRect(x, y, seeded(i + 1700) > 0.85 ? 2 : 1, seeded(i + 1700) > 0.85 ? 2 : 1)
      }
    },
    bar(ctx, bar) {
      const color = bar.missed ? '#3b4266' : this.hand[bar.hand]
      const core = bar.w * 0.62
      const x = bar.x + (bar.w - core) / 2
      // A comet: a bright head on the beat and a tail that fades upwards.
      const tail = ctx.createLinearGradient(0, bar.y, 0, bar.y + bar.h)
      tail.addColorStop(0, `${color}00`)
      tail.addColorStop(1, `${color}dd`)
      rounded(ctx, x, bar.y, core, bar.h, core / 2)
      ctx.fillStyle = tail
      ctx.fill()
      const r = bar.w / 2 - 1
      ctx.shadowColor = color
      ctx.shadowBlur = bar.missed ? 0 : 22
      ctx.beginPath()
      ctx.arc(bar.x + bar.w / 2, bar.y + bar.h - r, r, 0, Math.PI * 2)
      ctx.fillStyle = bar.missed ? color : '#ffffff'
      ctx.fill()
      ctx.shadowBlur = 0
      if (!bar.missed) {
        ctx.beginPath()
        ctx.arc(bar.x + bar.w / 2, bar.y + bar.h - r, r * 0.7, 0, Math.PI * 2)
        ctx.fillStyle = color
        ctx.fill()
      }
    },
  },
  candy: {
    zh: '糖果',
    dark: false,
    hand: { R: '#ff7aa8', L: '#4cc9a6' },
    line: '#ff7aa8',
    guide: 'rgba(120, 90, 160, 0.10)',
    background(ctx, w, h) {
      const sky = ctx.createLinearGradient(0, 0, 0, h)
      sky.addColorStop(0, '#fff0f7')
      sky.addColorStop(1, '#e6f3ff')
      ctx.fillStyle = sky
      ctx.fillRect(0, 0, w, h)
    },
    bar(ctx, bar) {
      const color = bar.missed ? '#d6cfd8' : this.hand[bar.hand]
      rounded(ctx, bar.x, bar.y, bar.w, bar.h, 10)
      ctx.fillStyle = color
      ctx.fill()
      ctx.lineWidth = 2
      ctx.strokeStyle = 'rgba(70, 30, 60, 0.25)'
      ctx.stroke()
      // A glossy stripe down the left side, like a sweet.
      if (bar.w > 8 && bar.h > 12) {
        rounded(ctx, bar.x + 3, bar.y + 4, bar.w * 0.28, bar.h - 8, 6)
        ctx.fillStyle = 'rgba(255, 255, 255, 0.5)'
        ctx.fill()
      }
    },
  },
  ink: {
    zh: '墨韵',
    dark: false,
    hand: { R: '#b5402a', L: '#2f6f62' },
    line: '#241c16',
    guide: 'rgba(36, 28, 22, 0.08)',
    background(ctx, w, h) {
      ctx.fillStyle = '#f4efe4'
      ctx.fillRect(0, 0, w, h)
    },
    bar(ctx, bar) {
      ctx.shadowColor = 'rgba(36, 28, 22, 0.35)'
      ctx.shadowBlur = bar.missed ? 0 : 6
      rounded(ctx, bar.x, bar.y, bar.w, bar.h, 3)
      ctx.fillStyle = bar.missed ? '#cbbfac' : '#241c16'
      ctx.fill()
      ctx.shadowBlur = 0
      // A seal at the head, in the colour of the hand.
      if (!bar.missed) {
        const size = Math.min(bar.w - 4, 10)
        ctx.fillStyle = this.hand[bar.hand]
        ctx.fillRect(bar.x + (bar.w - size) / 2, bar.y + bar.h - size - 2, size, size)
      }
    },
  },
} satisfies Record<string, NoteStyle>

export type NoteStyleId = keyof typeof NOTE_STYLES

/** A short-lived piece of a hit effect. Times are in seconds, distances in pixels. */
export interface Particle {
  kind: 'dot' | 'ring' | 'beam' | 'chip' | 'lane' | 'text'
  x: number
  y: number
  vx: number
  vy: number
  gravity: number
  life: number
  max: number
  size: number
  color: string
  angle?: number
  spin?: number
  text?: string
}

function particle(kind: Particle['kind'], x: number, y: number, color: string, life: number, size: number, extra: Partial<Particle> = {}): Particle {
  return { kind, x, y, vx: 0, vy: 0, gravity: 0, life, max: life, size, color, ...extra }
}

/** A spray upwards from the hit line, inside a cone `spread` radians either side of straight up. */
function spray(count: number, x: number, y: number, color: string, spread: number, speed: [number, number], make: (vx: number, vy: number) => Partial<Particle>): Particle[] {
  const out: Particle[] = []
  for (let i = 0; i < count; i += 1) {
    const angle = -Math.PI / 2 + (Math.random() * 2 - 1) * spread
    const v = speed[0] + Math.random() * (speed[1] - speed[0])
    const extra = make(Math.cos(angle) * v, Math.sin(angle) * v)
    out.push(particle('dot', x, y, color, 0.6, 3, extra))
  }
  return out
}

const CONFETTI = ['#ff5d8f', '#ffd84d', '#5fd3ff', '#7ee08a', '#b28dff', '#ff9b5e']

export interface HitStyle {
  zh: string
  /** `lane` is the key's width. `big` is a perfect. */
  spawn(x: number, y: number, lane: number, color: string, big: boolean): Particle[]
}

export const HIT_STYLES = {
  sparks: {
    zh: '火花',
    spawn(x, y, lane, color, big) {
      return [
        ...spray(big ? 28 : 16, x, y, color, 1.1, [180, big ? 620 : 460], () => ({
          gravity: 1100,
          life: 0.4 + Math.random() * 0.4,
          max: 0.8,
          size: 1.5 + Math.random() * 2.5,
        })),
        particle('ring', x, y, color, 0.3, lane * 1.4),
      ]
    },
  },
  ripple: {
    zh: '涟漪',
    spawn(x, y, lane, color, big) {
      const rings = big ? 3 : 2
      return [
        particle('dot', x, y, '#ffffff', 0.18, lane * 0.7),
        ...Array.from({ length: rings }, (_, i) => particle('ring', x, y, color, 0.35 + i * 0.15, lane * (1.6 + i * 0.9))),
      ]
    },
  },
  pillar: {
    zh: '光柱',
    spawn(x, y, lane, color, big) {
      return [
        particle('beam', x, y, color, big ? 0.55 : 0.4, lane),
        ...spray(big ? 10 : 6, x, y, color, 0.25, [120, 320], () => ({ life: 0.5, max: 0.5, size: 2 })),
      ]
    },
  },
  confetti: {
    zh: '彩纸',
    spawn(x, y, lane, _color, big) {
      return spray(big ? 24 : 14, x, y, '', 0.9, [260, big ? 720 : 560], () => ({
        kind: 'chip',
        color: CONFETTI[Math.floor(Math.random() * CONFETTI.length)] ?? '#ffd84d',
        gravity: 1200,
        life: 0.8 + Math.random() * 0.5,
        max: 1.3,
        size: Math.max(4, lane * 0.22),
        angle: Math.random() * Math.PI,
        spin: (Math.random() * 2 - 1) * 14,
      }))
    },
  },
} satisfies Record<string, HitStyle>

export type HitStyleId = keyof typeof HIT_STYLES

export const GRADE_COLOR: Record<Grade, string> = {
  perfect: '#ffd84d',
  great: '#5fd3ff',
  good: '#7ee08a',
  wrong: '#ff9b5e',
  miss: '#ff5d5d',
}

export function stepParticles(particles: Particle[], dt: number): Particle[] {
  for (const p of particles) {
    p.life -= dt
    p.vy += p.gravity * dt
    p.x += p.vx * dt
    p.y += p.vy * dt
    if (p.spin) p.angle = (p.angle ?? 0) + p.spin * dt
  }
  return particles.filter((p) => p.life > 0)
}

/** `top` is the canvas height above the hit line, for the beam and the lane flash. */
export function drawParticle(ctx: Ctx, p: Particle, top: number) {
  const left = Math.max(0, p.life / p.max)
  const done = 1 - left
  ctx.globalAlpha = left
  switch (p.kind) {
    case 'dot':
      ctx.fillStyle = p.color
      ctx.beginPath()
      ctx.arc(p.x, p.y, Math.max(0.5, p.size * (0.4 + 0.6 * left)), 0, Math.PI * 2)
      ctx.fill()
      break
    case 'ring':
      ctx.strokeStyle = p.color
      ctx.lineWidth = 1 + 3 * left
      ctx.beginPath()
      ctx.arc(p.x, p.y, p.size * (0.2 + 0.8 * done), 0, Math.PI * 2)
      ctx.stroke()
      break
    case 'beam': {
      const height = top * (0.35 + 0.65 * done)
      const glow = ctx.createLinearGradient(0, p.y - height, 0, p.y)
      glow.addColorStop(0, `${p.color}00`)
      glow.addColorStop(1, p.color)
      ctx.fillStyle = glow
      const w = p.size * (1.3 - 0.5 * done)
      ctx.fillRect(p.x - w / 2, p.y - height, w, height)
      break
    }
    case 'chip':
      ctx.save()
      ctx.translate(p.x, p.y)
      ctx.rotate(p.angle ?? 0)
      ctx.fillStyle = p.color
      ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2)
      ctx.restore()
      break
    case 'lane': {
      const glow = ctx.createLinearGradient(0, p.y - top * 0.5, 0, p.y)
      glow.addColorStop(0, `${p.color}00`)
      glow.addColorStop(1, `${p.color}88`)
      ctx.fillStyle = glow
      ctx.fillRect(p.x - p.size / 2, p.y - top * 0.5, p.size, top * 0.5)
      break
    }
    case 'text':
      ctx.font = `800 ${Math.round(p.size * (1 + 0.25 * Math.max(0, left - 0.75) * 4))}px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.lineWidth = 4
      ctx.strokeStyle = 'rgba(10, 8, 20, 0.75)'
      ctx.strokeText(p.text ?? '', p.x, p.y)
      ctx.fillStyle = p.color
      ctx.fillText(p.text ?? '', p.x, p.y)
      break
  }
  ctx.globalAlpha = 1
}
