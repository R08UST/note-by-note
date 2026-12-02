interface ContinueBarProps {
  continuous: boolean
  onContinuous: (value: boolean) => void
  onRetry: () => void
  onNext: () => void
  busy: boolean
  sessionDone: number
  sessionClean: number
  itemId?: string
  hold: number | null
  /** Continuous mode stayed on this exercise because the take did not pass. */
  stayed?: boolean
  nextHandLabel?: string
  offer: boolean
  /** The offer is to step back a level instead of up. */
  down?: boolean
  onAccept: () => void
  onStay: () => void
}

export function ContinueBar({
  continuous,
  onContinuous,
  onRetry,
  onNext,
  busy,
  sessionDone,
  sessionClean,
  itemId,
  hold,
  stayed = false,
  nextHandLabel,
  offer,
  down = false,
  onAccept,
  onStay,
}: ContinueBarProps) {
  return (
    <div className="continue-bar">
      <label className="check" title="通过后自动进入下一题，未通过会留在本题">
        <input type="checkbox" checked={continuous} onChange={(event) => onContinuous(event.target.checked)} />
        连续练习
      </label>
      <button type="button" className="button ghost" onClick={onRetry} disabled={busy}>再练一次本题</button>
      <button type="button" className="button ghost" onClick={onNext} disabled={busy}>下一题</button>
      <span className="device-note">
        本次已练 {sessionDone} 题 · 通过 {sessionClean}
        {itemId ? ` · ${itemId}` : ''}
      </span>
      {hold != null && hold > 0 && (
        <span className="result-hold">
          {hold} 秒后下一题{nextHandLabel ? `（${nextHandLabel}）` : ''}
        </span>
      )}
      {stayed && hold == null && (
        <span className="device-note">未通过，留在本题</span>
      )}
      {offer && (
        <div className="promote-offer" role="status">
          <p>{down ? '连续三题低于 80%，要回上一级巩固一下吗？' : '已达成升级条件，要进入下一级吗？'}</p>
          <button type="button" className="button primary" onClick={onAccept}>{down ? '回上一级' : '进入下一级'}</button>
          <button type="button" className="button ghost" onClick={onStay}>留在这一级</button>
        </div>
      )}
    </div>
  )
}
