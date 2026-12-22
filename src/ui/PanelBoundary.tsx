import { Component, type ReactNode } from 'react'

interface PanelBoundaryProps {
  /** What failed, as the player knows it, for example 训练. */
  name: string
  children: ReactNode
}

/** True when a part of the site could not be downloaded, which happens to a page left open across an update. */
export function isLoadFailure(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error)
  return /dynamically imported module|module script|preload|Failed to fetch|Load failed/i.test(text)
}

/** Keeps one broken part from blanking the whole page, and offers the reload that usually fixes it. */
export class PanelBoundary extends Component<PanelBoundaryProps, { error: unknown }> {
  state: { error: unknown } = { error: null }

  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? new Error('unknown') }
  }

  render() {
    const { error } = this.state
    if (error == null) return this.props.children
    return (
      <section className="panel panel-failed" role="alert">
        <h2>「{this.props.name}」没能打开</h2>
        <p>
          {isLoadFailure(error)
            ? '可能是网络断了，或者网站刚更新过。重新载入一般就好，练习记录不会丢。'
            : '这里出了点问题。重新载入再试一次，练习记录不会丢。'}
        </p>
        <button type="button" className="button primary" onClick={() => window.location.reload()}>重新载入</button>
      </section>
    )
  }
}
