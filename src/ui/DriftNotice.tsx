interface DriftNoticeProps {
  /** Lean of the recent takes in ms. Positive is late. */
  driftMs: number
  onDismiss: () => void
  /** Opens the calibration. Left out where it is already on screen. */
  onCalibrate?: () => void
}

/**
 * Recent timed takes all lean one way. That is either a stale calibration or the way the player keeps
 * time, and only tapping along to the click tells them apart, so this offers no number to apply.
 */
export function DriftNotice({ driftMs, onDismiss, onCalibrate }: DriftNoticeProps) {
  return (
    <div className="drift-notice" role="status">
      <p className="device-note">
        最近的跟拍整体偏{driftMs > 0 ? '晚' : '早'}约 {Math.abs(driftMs)} ms：可能是延迟校准不准了，也可能是弹的时候{driftMs > 0 ? '拖拍' : '抢拍'}。重新校准一次就能分清。
      </p>
      <div className="omr-actions">
        {onCalibrate && <button type="button" className="button" onClick={onCalibrate}>去校准</button>}
        <button type="button" className="button ghost" onClick={onDismiss}>先不管</button>
      </div>
    </div>
  )
}
