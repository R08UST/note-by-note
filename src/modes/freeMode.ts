import type { Judgement, PlayedEvent, ScoreNote } from '../judge/types'

/** Optional ornament/tremolo strikes stay out of `groups`. Printed grace notes join `groups` like wait mode, but remain optional to skip. */
function isOptionalMark(note: ScoreNote): boolean {
  return Boolean(note.optional) && !note.fromGrace
}

function isGraceGroup(group: readonly ScoreNote[] | undefined): boolean {
  return Boolean(group && group.length > 0 && group.every((note) => Boolean(note.fromGrace)))
}

function groupByOnset(notes: ScoreNote[]): ScoreNote[][] {
  const sorted = [...notes].sort(
    (a, b) =>
      (a.anchorBeat ?? a.beat) - (b.anchorBeat ?? b.beat) ||
      a.beat - b.beat ||
      a.pitch - b.pitch ||
      a.id.localeCompare(b.id),
  )
  const groups: ScoreNote[][] = []
  for (const note of sorted) {
    const last = groups[groups.length - 1]
    if (!last || Math.abs(note.beat - last[0].beat) > 1e-3 || note.measure !== last[0].measure) groups.push([note])
    else last.push(note)
  }
  return groups
}

/** Short window inside which a repeated press of an already-hit chord tone is treated as bounce. */
const BOUNCE_MS = 80
/** Window inside which a stray key on a partially hit chord stays on the chord instead of advancing. */
const CHORD_SETTLE_MS = 60
/** Window after completing a chord in which a lingering re-strike of its tone is ignored. */
const PREV_CHORD_BOUNCE_MS = 120
/** Window after the cursor skips ahead in which a key matching a skipped note is that chord landing late. */
const LATE_TONE_MS = 150
/** Maximum number of attacks ahead that score following may jump to recover from slips. */
const MAX_LOOKAHEAD = 4
/** Beats ahead a two-key confirmation may jump to: one 4/4 bar of sixteenths. */
const RESYNC_BEATS = 4
/** Attacks ahead a longer confirmation may jump to when the player skipped whole bars. */
const RESYNC_FAR_AHEAD = 32
/** Latest keys that must follow the score, and fit nowhere within `RESYNC_BEATS` of the cursor, to jump
 * further. Two keys are not enough there: a phrase repeated a few bars on can match a slip plus one correct note. */
const RESYNC_FAR_KEYS = 4

type Key = { pitch: number; timeMs: number; judgement?: Judgement }

/**
 * Free-tempo mode: the player sets their own pace with no fixed clock or metronome.
 * Unlike wait mode, a slip or missed chord tone does not freeze the cursor: playing
 * an upcoming attack advances past the missed notes and keeps recording real timestamps
 * so fluency and proportional rhythm stability can be evaluated afterwards.
 */
export class FreeMode {
  private readonly groups: ScoreNote[][]
  private readonly optionalMarks: ScoreNote[]
  private index = 0
  private readonly hit = new Set<string>()
  private readonly _hitTimes = new Map<string, number>()
  private readonly _judgements: Judgement[] = []
  private wrongsAtCurrent = 0
  /** The wrong key just before this one, kept so the next key can confirm a jump ahead. */
  private lastWrong: Key | null = null
  /** The keys just before this one, whatever they were judged, for confirming a jump over whole bars. */
  private recent: Key[] = []
  /** The attacks the cursor last skipped over and when, so their tones may still land late. */
  private skipped: { from: number; to: number; timeMs: number } | null = null

  constructor(notes: ScoreNote[]) {
    const playable: ScoreNote[] = []
    const optional: ScoreNote[] = []
    for (const note of notes) {
      if (isOptionalMark(note)) optional.push(note)
      else playable.push(note)
    }
    this.groups = groupByOnset(playable)
    this.optionalMarks = optional.sort((a, b) => a.beat - b.beat || a.pitch - b.pitch || a.id.localeCompare(b.id))
  }

  get judgements(): readonly Judgement[] {
    return this._judgements
  }

  /** Real event timestamps (ms) recorded for each hit written note. */
  get hitTimes(): ReadonlyMap<string, number> {
    return this._hitTimes
  }

  done(): boolean {
    return this.index >= this.groups.length
  }

  cursorBeat(): number | null {
    const first = this.groups[this.index]?.[0]
    if (!first) return null
    return first.anchorBeat ?? first.beat
  }

  currentNotes(): ScoreNote[] {
    const group = this.groups[this.index]
    if (!group) return []
    return group.filter((note) => !this.hit.has(note.id))
  }

  private groupDone(group: ScoreNote[]): boolean {
    return group.every((note) => this.hit.has(note.id))
  }

  push(event: PlayedEvent): Judgement[] {
    if (event.type !== 'on') return []
    const prevWrong = this.lastWrong
    this.lastWrong = null
    const recent = this.recent
    const key: Key = { pitch: event.pitch, timeMs: event.timeMs }
    this.recent = [...recent, key].slice(1 - RESYNC_FAR_KEYS)
    if (this.done()) {
      const extra: Judgement = { pitch: event.pitch, result: 'extra' }
      this._judgements.push(extra)
      return [extra]
    }

    const currentGroup = this.groups[this.index]
    const currentBeat = currentGroup[0].anchorBeat ?? currentGroup[0].beat
    const onGrace = isGraceGroup(currentGroup)

    // 1. Prefer an unhit note on the current attack (including printed grace notes in order).
    const direct = this.matchIn(currentGroup, event.pitch)
    if (direct) {
      this.recordHit(direct, event.timeMs)
      const judgement: Judgement = { noteId: direct.id, pitch: event.pitch, result: 'hit' }
      this._judgements.push(judgement)
      this.advancePastFinished()
      return [judgement]
    }

    // 1b. While standing on printed grace notes, allow the written anchor beat to land too:
    // an accompaniment hand on the beat (e.g. LH bass under RH graces) is recorded in-place
    // while keeping the cursor on the grace notes, whereas the same hand playing the written
    // note skips the unplayed optional grace notes cleanly without marking them missed.
    if (onGrace) {
      const anchorIndex = this.anchorGroupIndex(this.index)
      const anchorGroup = anchorIndex == null ? undefined : this.groups[anchorIndex]
      const anchorMatch = this.matchIn(anchorGroup, event.pitch)
      if (anchorMatch && anchorIndex != null && anchorGroup) {
        const graceHand = currentGroup[0].hand
        this.recordHit(anchorMatch, event.timeMs)
        const judgement: Judgement = { noteId: anchorMatch.id, pitch: event.pitch, result: 'hit' }
        this._judgements.push(judgement)
        this.wrongsAtCurrent = 0
        if (anchorMatch.hand === graceHand || this.groupDone(anchorGroup)) {
          this.index = anchorIndex
          this.advancePastFinished()
        }
        return [judgement]
      }
    }

    // 2. Ignore an immediate key bounce of a pitch already hit in the current chord.
    if (this.recentHitIn(currentGroup, event.pitch, event.timeMs, BOUNCE_MS)) return []

    // 2b. A tone of a chord the cursor just skipped, landing a moment late, is a hit on that chord, not a slip.
    const late = this.lateTone(event)
    if (late) return [late]

    // 3. Optional ornament lead-in sitting at or before the current beat.
    const leadIn = this.matchOptional(event.pitch, currentBeat - 1.5, currentBeat + 0.25)
    if (leadIn) {
      this.hit.add(leadIn.id)
      const judgement: Judgement = { noteId: leadIn.id, pitch: event.pitch, result: 'hit' }
      this._judgements.push(judgement)
      return [judgement]
    }

    // 4. Non-blocking lookahead: allow advancing past a missed note or incomplete chord.
    // Printed grace groups are optional, so skipping them neither emits misses nor consumes lookahead budget.
    const inChordSettle = this.isSettlingChord(currentGroup, event.timeMs)
    if (!inChordSettle) {
      const maxWrittenSkips = Math.min(MAX_LOOKAHEAD, 1 + this.wrongsAtCurrent)
      let writtenSkips = isGraceGroup(currentGroup) ? 0 : 1
      for (let targetIndex = this.index + 1; targetIndex < this.groups.length; targetIndex += 1) {
        if (writtenSkips > maxWrittenSkips) break
        const targetGroup = this.groups[targetIndex]
        const ahead = this.matchIn(targetGroup, event.pitch)
        if (ahead) {
          const produced: Judgement[] = []
          // The wrong key just before may have been the first tone of this chord or of the attack before it.
          const credited =
            prevWrong &&
            (this.matchIn(targetGroup, prevWrong.pitch) ??
              (targetIndex - 1 > this.index ? this.matchIn(this.groups[targetIndex - 1], prevWrong.pitch) : undefined))
          if (prevWrong && credited) {
            const at = prevWrong.judgement ? this._judgements.indexOf(prevWrong.judgement) : -1
            if (at >= 0) this._judgements.splice(at, 1)
            this.recordHit(credited, prevWrong.timeMs)
            const hit: Judgement = { noteId: credited.id, pitch: prevWrong.pitch, result: 'hit' }
            this._judgements.push(hit)
            produced.push(hit)
          }
          for (let skipped = this.index; skipped < targetIndex; skipped += 1) {
            for (const missed of this.groups[skipped]) {
              if (this.hit.has(missed.id) || missed.optional) continue
              const miss: Judgement = { noteId: missed.id, pitch: missed.pitch, result: 'miss' }
              this._judgements.push(miss)
              produced.push(miss)
            }
          }
          this.skipped = { from: this.index, to: targetIndex, timeMs: event.timeMs }
          this.index = targetIndex
          this.wrongsAtCurrent = 0
          this.recordHit(ahead, event.timeMs)
          const hit: Judgement = { noteId: ahead.id, pitch: event.pitch, result: 'hit' }
          this._judgements.push(hit)
          produced.push(hit)
          this.advancePastFinished()
          return produced
        }
        if (!isGraceGroup(targetGroup)) writtenSkips += 1
      }
    }

    // 5. Ignore a lingering re-strike from the chord that was just completed or is being held.
    if (
      this.recentHitIn(currentGroup, event.pitch, event.timeMs, PREV_CHORD_BOUNCE_MS) ||
      this.recentHitIn(this.groups[this.index - 1], event.pitch, event.timeMs, PREV_CHORD_BOUNCE_MS)
    ) {
      return []
    }

    // 6. Trailing optional mark (e.g. trill alternation across the previous written note).
    const trailing = this.matchOptional(event.pitch, currentBeat - 4, currentBeat + 0.5)
    if (trailing) {
      this.hit.add(trailing.id)
      const judgement: Judgement = { noteId: trailing.id, pitch: event.pitch, result: 'hit' }
      this._judgements.push(judgement)
      return [judgement]
    }

    // 6b. One more trill or tremolo alternation than the strikes it was expanded into
    // is still the ornament, not a slip.
    if (this.optionalMarks.some((note) => note.pitch === event.pitch && note.beat >= currentBeat - 4 && note.beat <= currentBeat + 0.5)) {
      return []
    }

    // 7. Two keys in a row that follow the score further ahead mean the player dropped a run of
    // notes (typical in fast sixteenths): jump there instead of calling every later key wrong.
    const resynced = this.resync(prevWrong, recent, event)
    if (resynced) return resynced

    // 8. Otherwise flag a wrong key on the current measure without rewinding.
    const measure = currentGroup[0]?.measure
    const wrong: Judgement = { pitch: event.pitch, result: 'wrong', ...(measure != null && { measure }) }
    this._judgements.push(wrong)
    this.wrongsAtCurrent += 1
    key.judgement = wrong
    this.lastWrong = key
    return [wrong]
  }

  /**
   * Jump ahead when the player has dropped notes. Up to `RESYNC_BEATS`, the wrong key before plus this
   * one must follow the score; further, the last `RESYNC_FAR_KEYS` keys must, and fit nowhere near the cursor.
   */
  private resync(prevWrong: Key | null, recent: Key[], event: PlayedEvent): Judgement[] | null {
    const from = this.cursorBeat() ?? 0
    const beatOf = (index: number) => this.groups[index][0].anchorBeat ?? this.groups[index][0].beat
    if (prevWrong) {
      for (let a = this.index + 1; a < this.groups.length && beatOf(a) - from <= RESYNC_BEATS; a += 1) {
        if (this.follows(a, [prevWrong.pitch, event.pitch])) return this.jump(a, [prevWrong], event)
      }
    }
    // Keys that landed where the cursor is say the player is not lost, so most of them must be wrong.
    if (recent.length < RESYNC_FAR_KEYS - 1 || recent.filter((k) => k.judgement?.result === 'wrong').length < RESYNC_FAR_KEYS - 2) return null
    const pitches = [...recent.map((k) => k.pitch), event.pitch]
    for (let s = 0; s < this.groups.length; s += 1) {
      if (Math.abs(beatOf(s) - from) <= RESYNC_BEATS && this.follows(s, pitches, true)) return null
    }
    const end = Math.min(this.groups.length - 1, this.index + RESYNC_FAR_AHEAD)
    for (let a = this.index + 1; a <= end; a += 1) {
      if (this.follows(a, pitches)) return this.jump(a, recent, event)
    }
    return null
  }

  /** Move to attack `a`, marking what lies between missed, and replay the confirming keys there. */
  private jump(a: number, keys: Key[], event: PlayedEvent): Judgement[] {
    const produced: Judgement[] = []
    const replay = keys.filter((k) => k.judgement?.result === 'wrong')
    for (const k of replay) {
      const at = this._judgements.indexOf(k.judgement!)
      if (at >= 0) this._judgements.splice(at, 1)
    }
    for (let skipped = this.index; skipped < a; skipped += 1) {
      for (const missed of this.groups[skipped]) {
        if (this.hit.has(missed.id) || missed.optional) continue
        const miss: Judgement = { noteId: missed.id, pitch: missed.pitch, result: 'miss' }
        this._judgements.push(miss)
        produced.push(miss)
      }
    }
    this.skipped = { from: this.index, to: a, timeMs: event.timeMs }
    this.index = a
    this.wrongsAtCurrent = 0
    this.recent = []
    for (const k of replay) produced.push(...this.push({ type: 'on', pitch: k.pitch, velocity: 0, timeMs: k.timeMs }))
    return [...produced, ...this.push(event)]
  }

  /** True when `pitches` played in order follow the score from attack `a`: each key is another tone of
   * the same chord or lands on the next written attack (printed graces may be skipped). */
  private follows(a: number, pitches: number[], anyNote = false): boolean {
    const used = new Set<string>()
    let g = a
    for (const [i, pitch] of pitches.entries()) {
      const free = (index: number) =>
        this.groups[index].find((n) => (anyNote || !this.hit.has(n.id)) && !used.has(n.id) && n.pitch === pitch)
      let found = free(g)
      for (let b = g + 1; !found && i > 0 && b < this.groups.length; b += 1) {
        found = free(b)
        if (found) g = b
        else if (!isGraceGroup(this.groups[b])) break
      }
      if (!found) return false
      used.add(found.id)
    }
    return true
  }

  private lateTone(event: PlayedEvent): Judgement | null {
    const skip = this.skipped
    if (!skip || event.timeMs - skip.timeMs > LATE_TONE_MS) return null
    for (let g = skip.to - 1; g >= skip.from; g -= 1) {
      const note = this.matchIn(this.groups[g], event.pitch)
      if (!note) continue
      const at = this._judgements.findIndex((j) => j.noteId === note.id && j.result === 'miss')
      if (at >= 0) this._judgements.splice(at, 1)
      this.recordHit(note, event.timeMs)
      const hit: Judgement = { noteId: note.id, pitch: event.pitch, result: 'hit' }
      this._judgements.push(hit)
      return hit
    }
    return null
  }

  private recordHit(note: ScoreNote, timeMs: number): void {
    this.hit.add(note.id)
    if (!note.fromGrace && !note.optional) this._hitTimes.set(note.id, timeMs)
  }

  /** Written group that the grace group at `fromIndex` decorates. */
  private anchorGroupIndex(fromIndex: number): number | null {
    const first = this.groups[fromIndex]?.[0]
    if (!first?.fromGrace) return null
    const anchor = first.anchorBeat ?? first.beat
    for (let i = fromIndex + 1; i < this.groups.length; i += 1) {
      const group = this.groups[i]
      if (isGraceGroup(group)) continue
      if (Math.abs(group[0].beat - anchor) <= 1e-3 && group[0].measure === first.measure) return i
      break
    }
    return null
  }

  private matchIn(group: ScoreNote[] | undefined, pitch: number): ScoreNote | undefined {
    return group?.find((note) => !this.hit.has(note.id) && note.pitch === pitch)
  }

  private matchOptional(pitch: number, minBeat: number, maxBeat: number): ScoreNote | undefined {
    return this.optionalMarks.find(
      (note) => !this.hit.has(note.id) && note.pitch === pitch && note.beat >= minBeat && note.beat <= maxBeat,
    )
  }

  private recentHitIn(group: ScoreNote[] | undefined, pitch: number, timeMs: number, windowMs: number): boolean {
    if (!group) return false
    return group.some((note) => {
      if (note.pitch !== pitch || !this.hit.has(note.id)) return false
      const prev = this._hitTimes.get(note.id)
      return prev != null && Math.abs(timeMs - prev) < windowMs
    })
  }

  /** True when the player just struck part of a multi-note chord and is still landing the rest of it. */
  private isSettlingChord(group: ScoreNote[], timeMs: number): boolean {
    if (group.length <= 1) return false
    let latest = Number.NEGATIVE_INFINITY
    for (const note of group) {
      if (!this.hit.has(note.id)) continue
      const t = this._hitTimes.get(note.id)
      if (t != null && t > latest) latest = t
    }
    return latest !== Number.NEGATIVE_INFINITY && timeMs - latest < CHORD_SETTLE_MS
  }

  private advancePastFinished(): void {
    const start = this.index
    while (this.index < this.groups.length && this.groupDone(this.groups[this.index])) this.index += 1
    if (this.index !== start) this.wrongsAtCurrent = 0
  }

  advanceTo(_timeMs: number): Judgement[] {
    return []
  }

  /** Skip ahead one attack without marking the current one missed. */
  advance(): void {
    this.lastWrong = null
    this.recent = []
    if (this.index < this.groups.length - 1) {
      this.index += 1
      this.wrongsAtCurrent = 0
    }
    this.advancePastFinished()
  }

  /** Move to the previous attack and drop its hits and timestamps so the player can replay it. */
  retreat(): void {
    this.lastWrong = null
    this.recent = []
    const current = this.groups[this.index]
    if (this.index > 0 && current?.every((note) => !this.hit.has(note.id))) {
      this.index -= 1
    }
    const group = this.groups[this.index]
    if (!group) return
    this.wrongsAtCurrent = 0
    const ids = new Set(group.map((note) => note.id))
    for (const note of group) {
      this.hit.delete(note.id)
      this._hitTimes.delete(note.id)
    }
    for (let index = this._judgements.length - 1; index >= 0; index -= 1) {
      const item = this._judgements[index]
      if (item?.noteId && ids.has(item.noteId)) this._judgements.splice(index, 1)
    }
  }
}
