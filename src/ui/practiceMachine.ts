export type PracticeStatus = 'idle' | 'countin' | 'playing' | 'finished'
export type PracticeRunMode = 'wait' | 'free' | 'rhythm'

export type PracticeEvent =
  | { type: 'start'; mode: PracticeRunMode }
  | { type: 'seek'; mode: PracticeRunMode }
  | { type: 'loop'; mode: PracticeRunMode }
  | { type: 'countin-done' }
  | { type: 'finish' }
  /** Stopped before anything was played: there is no result to show. */
  | { type: 'cancel' }

/**
 * Seeking and looping stay inside the run.
 * They never pass through idle, so the control bar does not flash back to Start.
 */
export function practiceTransition(status: PracticeStatus, event: PracticeEvent): PracticeStatus {
  if (event.type === 'seek' || event.type === 'loop') {
    if (status !== 'playing' && status !== 'countin') return status
    return event.mode === 'rhythm' ? 'countin' : 'playing'
  }
  if (event.type === 'start') {
    if (status === 'playing' || status === 'countin') return status
    return event.mode === 'rhythm' ? 'countin' : 'playing'
  }
  if (event.type === 'countin-done') return status === 'countin' ? 'playing' : status
  if (event.type === 'cancel') return 'idle'
  if (event.type === 'finish') {
    if (status === 'idle' || status === 'finished') return status
    return 'finished'
  }
  return status
}
