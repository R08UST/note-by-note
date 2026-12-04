/**
 * Guardrail against false tuplets caused by italic measure numbers in vector PDFs.
 *
 * Some engravers (notably Finale / Sibelius) print italic measure numbers above
 * odd or system-start bars. Upstream `scoredit` can misread those digits (3, 5,
 * 7, 9, 11, 13...) as tuplet ratios (`3/2`, `5/4`, `11/8`...) and shrink the
 * surrounding notes' durations, breaking bar lengths and rhythm grading.
 *
 * A tuplet group is stripped ONLY when:
 * 1. Its `<actual-notes>` equals the current measure's number (and is >= 3), AND
 * 2. With the tuplet applied, the voice's written duration does NOT match the
 *    bar's time signature, whereas removing `<time-modification>` and restoring
 *    each note's plain written length (`<type>` + `<dot/>`) makes the voice fit
 *    the time signature exactly.
 *
 * Genuine tuplets (such as a real triplet in measure 3) already sum to the bar
 * length with `<time-modification>` intact, so they are never touched.
 */

const TYPE_QUARTERS: Record<string, number> = {
  maxima: 32,
  long: 16,
  breve: 8,
  whole: 4,
  half: 2,
  quarter: 1,
  eighth: 0.5,
  '16th': 0.25,
  '32nd': 0.125,
  '64th': 0.0625,
  '128th': 0.03125,
  '256th': 0.015625,
}

export interface FalseTupletResult {
  xml: string
  /** 1-based measure numbers where a false measure-number tuplet was stripped. */
  stripped: number[]
}

function childNamed(parent: Element, name: string): Element | null {
  for (const child of parent.children) {
    if (child.localName === name) return child
  }
  return null
}

function childrenNamed(parent: Element, name: string): Element[] {
  return [...parent.children].filter((child) => child.localName === name)
}

function directNumber(parent: Element, name: string): number | null {
  const text = childNamed(parent, name)?.textContent?.trim()
  if (!text) return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}

function plainWrittenDuration(note: Element, divisions: number): number | null {
  const type = childNamed(note, 'type')?.textContent?.trim()
  if (!type) return null
  const base = TYPE_QUARTERS[type]
  if (base == null) return null
  const dots = childrenNamed(note, 'dot').length
  let factor = 1
  let add = 0.5
  for (let i = 0; i < dots; i += 1) {
    factor += add
    add *= 0.5
  }
  const exact = base * factor * divisions
  if (!Number.isFinite(exact) || exact <= 0) return null
  const rounded = Math.round(exact)
  if (Math.abs(exact - rounded) > 1e-4) return null
  return rounded
}

function tupletActual(note: Element): number | null {
  const mod = childNamed(note, 'time-modification')
  if (!mod) return null
  return directNumber(mod, 'actual-notes')
}

function removeTupletMarkup(note: Element): void {
  for (const mod of childrenNamed(note, 'time-modification')) mod.remove()
  for (const notations of childrenNamed(note, 'notations')) {
    for (const tuplet of childrenNamed(notations, 'tuplet')) tuplet.remove()
    if (notations.children.length === 0 && !notations.textContent?.trim()) notations.remove()
  }
}

/**
 * Strip false measure-number tuplets from MusicXML when restoring plain written
 * durations makes the affected voice match the measure's time signature exactly.
 */
export function stripFalseMeasureNumberTuplets(xml: string): FalseTupletResult {
  if (!xml.includes('<time-modification')) return { xml, stripped: [] }

  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const root = doc.documentElement
  if (root.localName !== 'score-partwise') return { xml, stripped: [] }

  const strippedSet = new Set<number>()
  let changed = false

  for (const part of childrenNamed(root, 'part')) {
    let divisions = 0
    let barQuarters = 0
    let seq = 0

    for (const measure of childrenNamed(part, 'measure')) {
      seq += 1
      for (const attrs of childrenNamed(measure, 'attributes')) {
        divisions = directNumber(attrs, 'divisions') ?? divisions
        const time = childNamed(attrs, 'time')
        if (time) {
          const beats = directNumber(time, 'beats')
          const beatType = directNumber(time, 'beat-type')
          if (beats && beatType) barQuarters = (beats * 4) / beatType
        }
      }

      const barNumber = Number.parseInt(measure.getAttribute('number') ?? '', 10) || seq
      const barDivisions = barQuarters * divisions
      if (barNumber < 3 || barDivisions <= 0 || divisions <= 0) continue

      const notes = childrenNamed(measure, 'note')
      const suspectByVoice = new Map<string, Element[]>()
      for (const note of notes) {
        if (childNamed(note, 'grace')) continue
        if (tupletActual(note) !== barNumber) continue
        const voice = childNamed(note, 'voice')?.textContent?.trim() || '1'
        const list = suspectByVoice.get(voice) ?? []
        list.push(note)
        suspectByVoice.set(voice, list)
      }
      if (suspectByVoice.size === 0) continue

      const voiceOldLength = new Map<string, number>()
      const voiceRestoredLength = new Map<string, number>()
      const voiceValid = new Map<string, boolean>()

      for (const note of notes) {
        if (childNamed(note, 'grace') || childNamed(note, 'chord')) continue
        const voice = childNamed(note, 'voice')?.textContent?.trim() || '1'
        const dur = directNumber(note, 'duration') ?? 0
        voiceOldLength.set(voice, (voiceOldLength.get(voice) ?? 0) + dur)
        if (tupletActual(note) === barNumber) {
          const plain = plainWrittenDuration(note, divisions)
          if (plain == null) {
            voiceValid.set(voice, false)
          } else {
            voiceRestoredLength.set(voice, (voiceRestoredLength.get(voice) ?? 0) + plain)
          }
        } else {
          voiceRestoredLength.set(voice, (voiceRestoredLength.get(voice) ?? 0) + dur)
        }
      }

      const oldToNewBackup = new Map<number, number>()
      let measureChanged = false

      for (const [voice, suspectNotes] of suspectByVoice) {
        if (voiceValid.get(voice) === false) continue
        const currentLen = voiceOldLength.get(voice) ?? 0
        const restoredLen = voiceRestoredLength.get(voice) ?? 0
        const tolCurrent = Math.max(2, divisions * 0.02)
        const alreadyFits = Math.abs(currentLen - barDivisions) <= tolCurrent
        const restoredFits = Math.abs(restoredLen - barDivisions) <= 2
        if (alreadyFits || !restoredFits) continue

        for (const note of suspectNotes) {
          const plain = plainWrittenDuration(note, divisions)
          if (plain == null) continue
          const durEl = childNamed(note, 'duration')
          if (durEl) durEl.textContent = String(plain)
          removeTupletMarkup(note)
        }
        oldToNewBackup.set(currentLen, restoredLen)
        measureChanged = true
      }

      if (measureChanged) {
        // Keep voice-to-voice `<backup>` aligned if it previously backed up by the corrupted length.
        for (const backup of childrenNamed(measure, 'backup')) {
          const durEl = childNamed(backup, 'duration')
          const val = durEl ? Number(durEl.textContent?.trim()) : NaN
          if (!Number.isFinite(val)) continue
          const replacement = oldToNewBackup.get(val)
          if (replacement != null && durEl) durEl.textContent = String(replacement)
        }
        strippedSet.add(barNumber)
        changed = true
      }
    }
  }

  if (!changed) return { xml, stripped: [] }
  const serialized = new XMLSerializer().serializeToString(root)
  const out = xml.trimStart().startsWith('<?xml')
    ? `<?xml version="1.0" encoding="UTF-8"?>\n${serialized}`
    : serialized
  return { xml: out, stripped: [...strippedSet].sort((a, b) => a - b) }
}
