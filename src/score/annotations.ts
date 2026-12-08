/** User-written pencil markings for one score: custom fingerings and short bar notes. */
export interface SheetAnnotations {
  fingerings: Record<string, number>
  measureNotes: Record<number, string>
}

export const EMPTY_ANNOTATIONS: SheetAnnotations = {
  fingerings: {},
  measureNotes: {},
}

const MAX_NOTE_LENGTH = 28

/** Set or clear a note's custom fingering (1–5). Passing the same finger again toggles it off. */
export function setNoteFingering(
  current: SheetAnnotations,
  noteId: string,
  finger: number | null,
): SheetAnnotations {
  const next = { ...current.fingerings }
  if (finger == null || !Number.isInteger(finger) || finger < 1 || finger > 5 || next[noteId] === finger) {
    delete next[noteId]
  } else {
    next[noteId] = finger
  }
  return { ...current, fingerings: next }
}

/** Set or clear a short pencil note on a measure. Empty text removes it. */
export function setMeasureNote(
  current: SheetAnnotations,
  measure: number,
  text: string,
): SheetAnnotations {
  const next = { ...current.measureNotes }
  const cleaned = text.trim().slice(0, MAX_NOTE_LENGTH)
  if (!cleaned) delete next[measure]
  else next[measure] = cleaned
  return { ...current, measureNotes: next }
}

export function annotationCount(current: SheetAnnotations): number {
  return Object.keys(current.fingerings).length + Object.keys(current.measureNotes).length
}
