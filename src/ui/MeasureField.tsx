import { useState } from 'react'

interface MeasureFieldProps {
  label: string
  title: string
  value: number
  min: number
  max: number
  onCommit: (measure: number) => void
}

/** A bar number that takes effect on Enter or when the field is left, so typing 12 does not jump to bar 1 on the way. */
export function MeasureField({ label, title, value, min, max, onCommit }: MeasureFieldProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = (text: string | null) => {
    setDraft(null)
    const typed = Number(text)
    if (!text?.trim() || Number.isNaN(typed)) return
    const measure = Math.max(min, Math.min(max, Math.round(typed)))
    if (measure !== value) onCommit(measure)
  }
  return (
    <label className="field measure-field" title={title}>
      <span>{label}</span>
      <input
        type="text"
        inputMode="numeric"
        value={draft ?? String(value)}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => commit(draft)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
          else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            commit(String(value + (event.key === 'ArrowUp' ? 1 : -1)))
          }
        }}
      />
    </label>
  )
}
