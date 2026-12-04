import { useEffect, useRef, useState } from 'react'
import { normalizeForOsmd } from '../score/mxl'

interface ScoreProofreadEditorProps {
  /** Initial MusicXML loaded when opening the proofread editor. */
  initialXml: string
  /** Called whenever the user edits the score, with the updated MusicXML. */
  onChange: (xml: string) => void
  onError?: (message: string) => void
}

/**
 * Lightweight browser MusicXML proofread editor backed by `scoredit` (MIT).
 * Lazy-loads `scoredit` only when the musician opens proofreading mode.
 */
export function ScoreProofreadEditor({ initialXml, onChange, onError }: ScoreProofreadEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const onChangeRef = useRef(onChange)
  const onErrorRef = useRef(onError)

  useEffect(() => {
    onChangeRef.current = onChange
    onErrorRef.current = onError
  }, [onChange, onError])

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [errorText, setErrorText] = useState<string | null>(null)

  useEffect(() => {
    const container = hostRef.current
    if (!container) return
    let cancelled = false
    let destroy: (() => void) | null = null

    const mount = async () => {
      setStatus('loading')
      setErrorText(null)
      try {
        const { createScoreViewer, loadScore, setLocale } = await import('scoredit')
        if (cancelled) return
        setLocale('zh')
        const normalized = normalizeForOsmd(initialXml)
        const bytes = new TextEncoder().encode(normalized)
        const { score } = loadScore(bytes)
        if (cancelled) return
        const viewer = createScoreViewer(container, score, {
          editable: true,
          onChange: () => {
            try {
              onChangeRef.current(score.serialize())
            } catch (err) {
              const message = err instanceof Error ? err.message : '保存校对改动失败。'
              onErrorRef.current?.(message)
            }
          },
          onError: (err) => {
            const message = err instanceof Error ? err.message : '校对编辑器渲染失败。'
            setErrorText(message)
            onErrorRef.current?.(message)
          },
        })
        viewer.setEditing(true)
        destroy = () => viewer.destroy()
        setStatus('ready')
      } catch (err) {
        if (cancelled) return
        const message = err instanceof Error ? err.message : '打开校对编辑器失败。'
        setStatus('error')
        setErrorText(message)
        onErrorRef.current?.(message)
      }
    }

    void mount()
    return () => {
      cancelled = true
      destroy?.()
      container.replaceChildren()
    }
  }, [initialXml])

  return (
    <div className="omr-editor-wrap">
      {status === 'loading' && <p className="device-note">正在打开校对编辑器…</p>}
      {errorText && <p className="score-status error">{errorText}</p>}
      <div ref={hostRef} className="omr-editor-host" />
    </div>
  )
}
