/** A rectangle as far as scrolling cares. */
interface Box {
  top: number
  bottom: number
  height: number
}

const EDGE = 8
/** Breathing room above the line being followed, so its marks do not hug the top. */
const GAP = 16

/**
 * How much of the frame's top edge is covered by bars that stick to it, such as the
 * score meta row. They stay pinned while the sheet scrolls, so a line scrolled to the
 * top of the frame would be hidden underneath them.
 */
export function stickyTopInset(frame: HTMLElement, view: Box): number {
  let inset = 0
  for (const child of Array.from(frame.children)) {
    if (!(child instanceof HTMLElement)) continue
    const position = getComputedStyle(child).position
    if (position !== 'sticky' && position !== 'fixed') continue
    const box = child.getBoundingClientRect()
    // A bar that has not reached the top yet does not cover anything.
    if (box.height <= 0 || box.top > view.top + 4) continue
    inset = Math.max(inset, box.bottom - view.top)
  }
  return inset
}

/** The nearest ancestor that actually scrolls the sheet vertically. */
function scrollParent(element: HTMLElement | null): HTMLElement | null {
  for (let frame = element?.parentElement ?? null; frame; frame = frame.parentElement) {
    const style = getComputedStyle(frame)
    if (/(auto|scroll)/.test(style.overflowY) && frame.scrollHeight > frame.clientHeight + 8) return frame
  }
  return null
}

/**
 * Every drawn system, top to bottom, as on-screen boxes. Systems are drawn as groups
 * named `osmd-staffline<system>-<staff>`; grouping them by the system index recovers
 * each full line, with the marks printed above and below its staves, without relying
 * on OSMD internals.
 */
export function systemBoxes(root: ParentNode): Box[] {
  const bySystem = new Map<string, { top: number; bottom: number }>()
  for (const group of Array.from(root.querySelectorAll<SVGGElement>('[id^="osmd-staffline"]'))) {
    const match = /^osmd-staffline(\d+)-/.exec(group.id)
    if (!match) continue
    const rect = group.getBoundingClientRect()
    if (rect.height <= 0) continue
    const current = bySystem.get(match[1]) ?? { top: Number.POSITIVE_INFINITY, bottom: Number.NEGATIVE_INFINITY }
    current.top = Math.min(current.top, rect.top)
    current.bottom = Math.max(current.bottom, rect.bottom)
    bySystem.set(match[1], current)
  }
  return [...bySystem.values()].map((line) => ({ ...line, height: line.bottom - line.top })).sort((a, b) => a.top - b.top)
}

/**
 * The whole system the cursor stands in: every staff of that line, plus the marks printed
 * above and below it (fingering, dynamics, slurs, ledger lines). OSMD's cursor element
 * only spans the staves themselves, so following it alone cuts those marks off.
 */
export function systemBox(cursor: HTMLElement): Box | null {
  const box = cursor.getBoundingClientRect()
  const root = cursor.closest('.score-host') ?? cursor.ownerDocument.body
  // The line being followed is the one that overlaps the cursor the most.
  let best: Box | null = null
  let overlapBest = 0
  for (const line of systemBoxes(root)) {
    const overlap = Math.min(line.bottom, box.bottom) - Math.max(line.top, box.top)
    if (overlap > overlapBest) {
      overlapBest = overlap
      best = line
    }
  }
  return best
}

/**
 * The height of a window that shows the line being played and the next one. It fits a
 * typical pair of neighbouring lines (the median), and never less than the tallest line,
 * since the line being played is pinned to the top and must always show whole. On an
 * unusually tall pair, the bottom of the next line may be cut until it is reached.
 */
export function twoLineHeight(lines: readonly Box[]): number {
  if (lines.length === 0) return 0
  const tallestLine = Math.max(...lines.map((line) => line.height))
  const pairs = lines.slice(1).map((line, index) => line.bottom - (lines[index]?.top ?? line.top)).sort((x, y) => x - y)
  const median = pairs.length > 0 ? (pairs[Math.floor((pairs.length - 1) / 2)] ?? 0) : 0
  return Math.max(tallestLine, median)
}

/**
 * Put the line being played at the top of the frame, so the line below it is always the
 * next one. Used where the frame only shows a couple of lines.
 */
export function pinLineToTop(cursor: HTMLElement): void {
  const frame = scrollParent(cursor)
  const line = systemBox(cursor)
  if (!frame || !line) return
  const shift = line.top - frame.getBoundingClientRect().top - PIN_GAP
  if (Math.abs(shift) > 2) frame.scrollTo({ top: Math.max(0, frame.scrollTop + shift), behavior: 'smooth' })
}

/** Room left above a pinned line. */
const PIN_GAP = 4

/**
 * Scroll the sheet so the line being played sits fully inside the frame. A line change jumps
 * the cursor to the next system, which lands below the visible area; the frame follows it,
 * keeping clear of the sticky bars.
 */
export function scrollCursorIntoView(cursor: HTMLElement): void {
  const frame = scrollParent(cursor)
  if (!frame) return
  const view = frame.getBoundingClientRect()
  const line = systemBox(cursor) ?? cursor.getBoundingClientRect()
  const top = view.top + stickyTopInset(frame, view)
  const bottom = view.bottom - EDGE
  // The line is already readable, so a note inside it must not drag the sheet around.
  if (line.top >= top + EDGE && line.bottom <= bottom) return
  const free = bottom - top
  // A line taller than the space available shows its top: the marks above the staves are
  // the ones a player reads first, and centring would cut them off.
  const gap = line.height + GAP > free ? 0 : GAP
  frame.scrollTop = Math.max(0, frame.scrollTop + line.top - top - gap)
}
