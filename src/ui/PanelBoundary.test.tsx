import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isLoadFailure, PanelBoundary } from './PanelBoundary'

function Broken({ message }: { message: string }): never {
  throw new Error(message)
}

describe('PanelBoundary', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.restoreAllMocks()
  })

  it('shows a reload button in place of the broken part and leaves the rest alone', () => {
    act(() => root.render(<><nav>导航</nav><PanelBoundary name="识谱"><Broken message="Failed to fetch dynamically imported module: x.js" /></PanelBoundary></>))
    expect(host.textContent).toContain('导航')
    expect(host.textContent).toContain('「识谱」没能打开')
    expect(host.textContent).toContain('网站刚更新过')
    expect(host.querySelector('button')?.textContent).toBe('重新载入')
  })

  it('tells a failed download from another error', () => {
    expect(isLoadFailure(new TypeError('Failed to fetch dynamically imported module: a.js'))).toBe(true)
    expect(isLoadFailure(new Error('x is undefined'))).toBe(false)
  })
})
