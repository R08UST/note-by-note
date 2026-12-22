export type Hand = 'L' | 'R'

/** A printed articulation. Accent and marcato also raise the loudness. */
export type Articulation =
  | 'staccato'
  | 'staccatissimo'
  | 'tenuto'
  | 'accent'
  | 'marcato'
  | 'portato'
  | 'soft-accent'

export type OrnamentKind = 'trill' | 'mordent' | 'inverted-mordent' | 'turn' | 'inverted-turn' | 'schleifer'

/** A printed ornament, with the neighbours the key signature makes diatonic. */
export interface Ornament {
  kind: OrnamentKind
  /** Scale step above the written pitch. */
  upper: number
  /** Scale step below the written pitch. */
  lower: number
  /**
   * Beats the ornament keeps going after its own note, when a wavy line
   * continues it. Absent means it stops with the written note.
   */
  span?: number
}

/**
 * A printed tremolo. `single` shakes one written pitch against itself; `between`
 * shakes two written notes against each other.
 */
export interface Tremolo {
  /** Slashes on the stem: 1 is eighths, 2 sixteenths, 3 thirty-seconds, 4 sixty-fourths. */
  strokes: number
  kind: 'single' | 'between'
  /** The other written pitch of a `between` tremolo. */
  partner?: number
  /** Beats the shake lasts, from this note's beat. Absent means this note's own length. */
  span?: number
  /**
   * `answer` is the second written note of a two-note tremolo. The first note's shake
   * already strikes it, so it lights up the score without sounding a second time.
   */
  role?: 'primary' | 'answer'
}

/** A note the player is expected to strike. Time is in quarter-note beats from the start. */
export interface ScoreNote {
  id: string
  /** MIDI note number. Middle C (C4) is 60. */
  pitch: number
  beat: number
  /** Sounding length in quarter-note beats. Tied continuations are already merged in. */
  duration: number
  hand: Hand
  measure: number
  /** MusicXML voice number. Empty when the file did not say. */
  voice?: string
  /** MusicXML staff number, so a dynamic printed on one staff can stay on it. */
  staff?: number
  /** Quarter notes from the start of this measure. */
  localBeat?: number
  /** Printed articulation. Playback shortens staccato and lifts accent. */
  articulation?: Articulation
  /** Id of the slur this note sits under, so a slurred note can be held to the next. */
  slur?: number
  /** Printed fermata: the demo holds the note past its written value. */
  fermata?: boolean
  /** Grace notes printed just before this one, low to high. Expanded into optional `fromGrace` strikes by `markNotes`. */
  graces?: number[]
  /** Strike index of each grace when some are printed as a grace chord. Absent when every grace is its own strike. */
  graceSteps?: number[]
  /** Printed ornament. The demo plays it out; judging ignores it. */
  ornament?: Ornament
  /** Printed tremolo. The demo shakes it; judging ignores it. */
  tremolo?: Tremolo
  /**
   * The chord this note belongs to is rolled, and this is the position it takes
   * in the roll: 0 is the lowest, and it climbs by one per chord tone.
   */
  arpeggio?: { index: number; count: number; direction: 'up' | 'down' }
  /** Printed breath mark or caesura. The demo lifts the key a hair before it. */
  breath?: boolean
  /** Loudness printed on this single note, as MIDI velocity. Overrides the dynamic in force. */
  dynamics?: number
  /** Printed fingering, 1 is the thumb. Technique drills use it to find thumb crossings. */
  finger?: number
  /**
   * A strike a printed mark implies rather than a notehead of its own, such as a
   * grace note or a trill's alternation. It is only present when the player asked
   * practice to honour printed marks. Matching it scores a hit; skipping it is
   * never a miss, so the toggle can only help.
   */
  optional?: boolean
  /**
   * A grace note turned into a strike of its own. Unlike the other optional marks,
   * wait mode holds the cursor on it: a grace note is printed as a notehead the
   * player is meant to read, so it is the one optional strike that is waited for.
   */
  fromGrace?: boolean
  /**
   * Where the cursor should stand while waiting for this strike. A grace note is
   * printed just before its written note but shares that note's measure position,
   * so the line holds on the written notehead instead of stepping to the note before.
   */
  anchorBeat?: number
}

export interface PlayedEvent {
  pitch: number
  velocity: number
  /** Milliseconds on the transport / score clock, not the moment the handler ran. */
  timeMs: number
  type: 'on' | 'off'
  /** Where the key came from. The computer and on-screen keyboards have no real velocity or touch. */
  source?: 'midi' | 'keys' | 'screen'
}

export type JudgementResult = 'hit' | 'wrong' | 'miss' | 'extra'

export interface Judgement {
  noteId?: string
  /** Played pitch for hit, wrong, and extra. Expected pitch for a miss. */
  pitch: number
  result: JudgementResult
  /** Played time minus expected time. Negative is early, positive is late. */
  offsetMs?: number
  /** Bar a wrong key belongs to when it took no written note (wait mode), so the report can place it. */
  measure?: number
  /** The written note a wrong key was most likely meant for: the nearest one the cursor was waiting on (wait mode). */
  wantedId?: string
}

/** Beginner timing defaults used by the judge and the rhythm-mode copy. */
export const BEGINNER_TOLERANCE = {
  earlyMs: 200,
  lateMs: 250,
  perfectMs: 80,
  chordSpreadMs: 50,
  neighborFraction: 0.4,
} as const

export interface JudgeOptions {
  bpm: number
  earlyMs?: number
  lateMs?: number
  chordSpreadMs?: number
  neighborFraction?: number
  /** Subtracted from played event times. Positive means "the device timestamp arrives late". */
  latencyOffsetMs?: number
}
