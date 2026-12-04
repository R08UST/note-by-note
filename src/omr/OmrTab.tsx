import { useEffect, useMemo, useRef, useState } from 'react'
import { parseMusicXml } from '../score/parseMusicXml'
import { saveUserScore } from '../storage/db'
import { ScoreView } from '../ui/ScoreView'
import { explainRecognitionFailure } from './errors'
import { mergeMusicXml, pageRange } from './mergeMusicXml'
import { backendAdvice } from './models'
import { overfullMeasures } from './overfullMeasures'
import { ScoreProofreadEditor } from './ScoreProofreadEditor'
import { openSession, readFile, type ModelTimings, type Session } from './session'
import {
  countPageMeasures,
  cropForMeasure,
  shiftSourceCrops,
  type SystemSourceCrop,
} from './sourceCrops'
import { isPdfFile, probeOmrFile, tryReadVectorPdf, type FileChannelProbe, type OmrChannel } from './vectorPdf'

interface OmrTabProps {
  onPractice: (xml: string, title: string) => void
  onSaved: () => void
}

interface SheetPage {
  key: string
  label: string
  file: File
  selected: boolean
  thumbUrl: string
  isObjectUrl: boolean
  probe: FileChannelProbe | null
  /** Optional 1-based page range for multi-page PDFs (empty means all pages). */
  pdfRange: string
}

interface PageTiming {
  label: string
  note: string
  status: 'ok' | 'failed'
}

function channelBadge(probe: FileChannelProbe | null, pdf: boolean): { text: string; kind: OmrChannel | 'pending' } {
  if (!probe) return { text: pdf ? '正在检测通道…' : '视觉识谱', kind: pdf ? 'pending' : 'visual-scan' }
  if (probe.channel === 'vector-score') {
    return {
      text: probe.app ? `矢量直解 · ${probe.app}` : '矢量直解 · 免模型',
      kind: 'vector-score',
    }
  }
  if (probe.channel === 'pdf-text-hybrid') {
    return { text: '文本直提 · 免文字模型', kind: 'pdf-text-hybrid' }
  }
  return { text: '视觉识谱', kind: 'visual-scan' }
}

export default function OmrTab({ onPractice, onSaved }: OmrTabProps) {
  const [pages, setPages] = useState<SheetPage[]>([])
  const [range, setRange] = useState('')
  const [phase, setPhase] = useState('先选择图片或 PDF。')
  const [download, setDownload] = useState({ loaded: 0, total: 0 })
  const [stage, setStage] = useState('')
  const [ocr, setOcr] = useState(true)
  const [timings, setTimings] = useState<ModelTimings | null>(null)
  const [pageTimings, setPageTimings] = useState<PageTiming[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [log, setLog] = useState('')
  const [xml, setXml] = useState<string | null>(null)
  const [renderError, setRenderError] = useState<string | null>(null)
  const [usedVector, setUsedVector] = useState(false)
  const [strippedTuplets, setStrippedTuplets] = useState<number[]>([])
  const [sourceCrops, setSourceCrops] = useState<SystemSourceCrop[]>([])
  const [activeSuspectBar, setActiveSuspectBar] = useState<number | null>(null)
  const [editing, setEditing] = useState(false)
  const [editorSeedXml, setEditorSeedXml] = useState<string | null>(null)
  const [saveTitle, setSaveTitle] = useState('')
  const [saveNote, setSaveNote] = useState<string | null>(null)
  const cancelRef = useRef<AbortController | null>(null)
  const probeCancelRef = useRef<AbortController | null>(null)
  const objectUrls = useRef<string[]>([])

  useEffect(() => {
    return () => {
      cancelRef.current?.abort()
      probeCancelRef.current?.abort()
      for (const url of objectUrls.current) URL.revokeObjectURL(url)
    }
  }, [])

  const parsed = useMemo(() => {
    if (!xml) return null
    try {
      return parseMusicXml(xml)
    } catch (err) {
      return err instanceof Error ? err.message : '读不了这份 MusicXML。'
    }
  }, [xml])
  const suspectBars = useMemo(() => (xml ? overfullMeasures(xml) : []), [xml])
  const notes = parsed && typeof parsed !== 'string' ? parsed.notes : []
  const foundTitle = parsed && typeof parsed !== 'string' && parsed.title !== 'Untitled' ? parsed.title.trim() : ''
  const title = foundTitle || saveTitle || '识别结果'
  const selectedPages = useMemo(() => pages.filter((page) => page.selected), [pages])
  const selectedCount = selectedPages.length
  const advice = timings ? backendAdvice(timings.backend, timings.backendReason) : null

  const activeCrop = useMemo(() => {
    if (sourceCrops.length === 0) return null
    const target = activeSuspectBar ?? suspectBars[0] ?? null
    if (target == null) return null
    return cropForMeasure(sourceCrops, target)
  }, [sourceCrops, activeSuspectBar, suspectBars])

  const channelHint = useMemo(() => {
    if (selectedPages.length > 0 && selectedPages.every((p) => p.probe?.channel === 'vector-score')) {
      return '选中的均为矢量乐谱 PDF：将零模型毫秒直解，不需要下载视觉模型或文字模型。'
    }
    if (
      selectedPages.length > 0 &&
      selectedPages.every((p) => p.probe?.channel === 'vector-score' || p.probe?.channel === 'pdf-text-hybrid')
    ) {
      return '检测到 PDF 含原生矢量文本层：标题、速度与力度将直接零模型读取，无需下载 32 MB 文字模型。'
    }
    return ocr
      ? '扫描件或照片会多下载约 32 MB 的文字模型，每页多几秒；曲名、力度、速度与表情词记进谱里。'
      : '不读文字：扫描件与照片的曲名留空（矢量 PDF 仍会自动保留文字）。'
  }, [selectedPages, ocr])

  const replacePages = (next: SheetPage[]) => {
    probeCancelRef.current?.abort()
    for (const url of objectUrls.current) URL.revokeObjectURL(url)
    objectUrls.current = next.filter((page) => page.isObjectUrl).map((page) => page.thumbUrl)
    setPages(next)
    setRange('')
    setXml(null)
    setRenderError(null)
    setUsedVector(false)
    setStrippedTuplets([])
    setSourceCrops([])
    setActiveSuspectBar(null)
    setEditing(false)
    setEditorSeedXml(null)
    setPageTimings([])
    setError(null)
    setLog('')
  }

  const onFiles = (list: FileList | null) => {
    if (!list || list.length === 0) return
    const next: SheetPage[] = [...list].map((file, index) => {
      const pdf = isPdfFile(file)
      return {
        key: `${file.name}-${file.lastModified}-${index}`,
        label: list.length > 1 ? `${index + 1}. ${file.name}` : file.name,
        file,
        selected: true,
        thumbUrl: pdf ? '' : URL.createObjectURL(file),
        isObjectUrl: !pdf,
        probe: pdf
          ? null
          : {
              channel: 'visual-scan',
              app: null,
              pageCount: 1,
              hasTextLayer: false,
              thumbUrl: null,
            },
        pdfRange: '',
      }
    })
    replacePages(next)
    setPhase(next.length > 1 ? `已准备 ${next.length} 个文件。可以取消不需要的，再开始识别。` : '已准备 1 个文件。')
    if (!saveTitle) setSaveTitle(list[0]?.name.replace(/\.[^.]+$/, '') ?? '')

    const pdfItems = next.filter((item) => isPdfFile(item.file))
    if (pdfItems.length > 0) {
      const controller = new AbortController()
      probeCancelRef.current = controller
      void (async () => {
        for (const item of pdfItems) {
          if (controller.signal.aborted) break
          try {
            const probe = await probeOmrFile(item.file, { signal: controller.signal })
            if (controller.signal.aborted) break
            setPages((current) =>
              current.map((entry) =>
                entry.key === item.key
                  ? { ...entry, probe, thumbUrl: probe.thumbUrl ?? entry.thumbUrl }
                  : entry,
              ),
            )
          } catch {
            if (controller.signal.aborted) break
          }
        }
      })()
    }
  }

  const applyRange = () => {
    const chosen = new Set(pageRange(range, pages.length))
    setPages((current) => current.map((page, index) => ({ ...page, selected: chosen.has(index + 1) })))
  }

  const run = async (runOptions: { skipVector?: boolean } = {}) => {
    const chosen = pages.filter((page) => page.selected)
    if (chosen.length === 0) return
    const controller = new AbortController()
    cancelRef.current = controller
    setBusy(true)
    setError(null)
    setXml(null)
    setRenderError(null)
    setUsedVector(false)
    setStrippedTuplets([])
    setSourceCrops([])
    setActiveSuspectBar(null)
    setEditing(false)
    setEditorSeedXml(null)
    setLog('')
    setStage('')
    setPageTimings([])
    setDownload({ loaded: 0, total: 0 })

    // Only download the 32 MB RapidOCR models when OCR is enabled and at least one
    // file going to homr lacks a native PDF text layer.
    const needsVisualOcr =
      ocr &&
      chosen.some((page) => {
        if (!runOptions.skipVector && page.probe?.channel === 'vector-score') return false
        return page.probe?.channel !== 'pdf-text-hybrid'
      })

    let session = null as Session | null // assigned inside ensureSession, which TS cannot see
    const ensureSession = async (): Promise<Session> => {
      if (session) return session
      setPhase('正在确认视觉识谱模型…')
      const opened = await openSession(
        { ocr: needsVisualOcr },
        (loaded, total) => setDownload({ loaded, total }),
        controller.signal,
      )
      session = opened
      setTimings(opened.timings)
      setPhase(needsVisualOcr ? '模型就绪，开始识别（含文字）…' : '模型就绪，开始识别（免下载文字模型）…')
      return opened
    }

    try {
      const done: PageTiming[] = []
      const failed: string[] = []
      const parts: { label: string; xml: string }[] = []
      const allCrops: SystemSourceCrop[] = []
      const allStripped: number[] = []
      let measureOffset = 0
      let anyVector = false

      for (let index = 0; index < chosen.length; index += 1) {
        const page = chosen[index]
        if (!page) continue
        if (controller.signal.aborted) break
        setPhase(`正在处理第 ${index + 1} / ${chosen.length} 个文件：${page.file.name}`)
        try {
          const vector = runOptions.skipVector
            ? null
            : await tryReadVectorPdf(page.file, {
                signal: controller.signal,
                onFallback: (reason) => setStage(reason),
              })
          if (vector) {
            anyVector = true
            parts.push({ label: page.label, xml: vector.musicXml })
            for (const bar of vector.strippedTuplets) allStripped.push(bar + measureOffset)
            measureOffset += countPageMeasures(vector.musicXml)
            const source = vector.app ? `${vector.app} · ` : ''
            const repaired =
              vector.strippedTuplets.length > 0 ? ` · 已清理 ${vector.strippedTuplets.length} 处假连音` : ''
            done.push({
              label: page.file.name,
              note: `通道 A 矢量直解（${source}${vector.elapsedMs} ms，免下载模型${repaired}）`,
              status: 'ok',
            })
            setPageTimings([...done])
            continue
          }

          const active = await ensureSession()
          setPhase(`正在视觉识别第 ${index + 1} / ${chosen.length} 个文件：${page.file.name}`)
          const selectedPdfPages =
            isPdfFile(page.file) && page.pdfRange.trim() && page.probe
              ? pageRange(page.pdfRange, page.probe.pageCount)
              : undefined
          const result = await readFile(active.recognizer, page.file, {
            ocr: needsVisualOcr,
            pages: selectedPdfPages,
            onProgress: (progress) => setStage(`${progress.stage} ${progress.done}/${progress.pages} 页`),
            signal: controller.signal,
          })
          parts.push({ label: page.label, xml: result.musicXml })
          allCrops.push(...shiftSourceCrops(result.sourceCrops, measureOffset))
          measureOffset += countPageMeasures(result.musicXml)
          const modeLabel = result.usedTextLayer
            ? '通道 B 矢量文本直提 + 视觉识谱'
            : '通道 C 视觉模型'
          done.push({
            label: page.file.name,
            note:
              result.failed.length === 0
                ? `已识别（${modeLabel}，${result.pages} 页）`
                : `部分页未收入：${result.failed.join('；')}`,
            status: result.failed.length === 0 ? 'ok' : 'failed',
          })
          failed.push(...result.failed)
        } catch (err) {
          if (controller.signal.aborted) throw err
          const message = err instanceof Error ? err.message : '识别失败。'
          done.push({ label: page.file.name, note: explainRecognitionFailure(message, ''), status: 'failed' })
          failed.push(`${page.file.name}：${message}`)
        }
        setPageTimings([...done])
      }

      if (parts.length === 0) {
        setPhase('没有一页识别成功。')
        setError(failed[0] ?? '没有可用的结果。')
        return
      }
      const mergedXml = parts.length === 1 ? (parts[0]?.xml ?? '') : mergeMusicXml(parts)
      setXml(mergedXml)
      setUsedVector(anyVector)
      setStrippedTuplets(allStripped)
      setSourceCrops(allCrops)
      const bars = overfullMeasures(mergedXml)
      setActiveSuspectBar(bars[0] ?? null)
      setLog(failed.join('\n'))
      setPhase(
        failed.length === 0
          ? `已识别 ${parts.length} 个文件。`
          : `已识别 ${parts.length} 个文件，${failed.length} 页未收入。`,
      )
    } catch (err) {
      if (controller.signal.aborted) setPhase('已停止。')
      else {
        setPhase('识别失败。')
        setError(err instanceof Error ? err.message : '识别失败。')
      }
    } finally {
      cancelRef.current = null
      if (session) await session.dispose()
      setBusy(false)
    }
  }

  const toggleProofread = () => {
    if (!xml) return
    if (!editing) {
      setEditorSeedXml(xml)
      setEditing(true)
    } else {
      setEditing(false)
      setEditorSeedXml(null)
    }
  }

  const downloadXml = () => {
    if (!xml) return
    const blob = new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${saveTitle || 'score'}.musicxml`
    link.click()
    URL.revokeObjectURL(url)
  }

  const saveToLibrary = async () => {
    if (!xml) return
    const id = await saveUserScore(title, xml)
    if (id == null) {
      setSaveNote('没有写进本机曲库。')
      return
    }
    setSaveNote(`已保存到曲库：${title}`)
    onSaved()
  }

  return (
    <section className="panel omr">
      <h2>识谱</h2>
      <p className="lede">在这台电脑上把乐谱照片或 PDF 认成 MusicXML。图片不会上传。</p>
      <div className="omr-actions">
        <label className="button ghost file-label">
          选择图片或 PDF
          <input
            id="omr-file"
            type="file"
            multiple
            accept="image/png,image/jpeg,.png,.jpg,.jpeg,application/pdf,.pdf"
            onChange={(event) => {
              onFiles(event.target.files)
              event.target.value = ''
            }}
          />
        </label>
        <button type="button" className="button primary" disabled={selectedCount === 0 || busy} onClick={() => void run()}>
          {busy ? '识别中…' : `识别选中的 ${selectedCount} 个文件`}
        </button>
        {busy && (
          <button
            type="button"
            className="button stop"
            onClick={() => {
              cancelRef.current?.abort()
              setPhase('正在取消…')
            }}
          >
            取消
          </button>
        )}
        <label className="check">
          <input type="checkbox" checked={ocr} disabled={busy} onChange={(event) => setOcr(event.target.checked)} />
          读和弦、标题与力度文字
        </label>
      </div>
      <p className="device-note">{channelHint}</p>
      {pages.length > 0 && (
        <>
          {pages.length > 1 && (
            <div className="omr-actions">
              <button type="button" className="button ghost" onClick={() => setPages((current) => current.map((page) => ({ ...page, selected: true })))}>
                全选
              </button>
              <button type="button" className="button ghost" onClick={() => setPages((current) => current.map((page) => ({ ...page, selected: false })))}>
                全不选
              </button>
              <label className="field search">
                <span>序号</span>
                <input value={range} placeholder="例如 1-3, 5" onChange={(event) => setRange(event.target.value)} />
              </label>
              <button type="button" className="button ghost" onClick={applyRange}>
                应用序号
              </button>
            </div>
          )}
          <ul className="page-thumbs">
            {pages.map((page, index) => {
              const pdf = isPdfFile(page.file)
              const badge = channelBadge(page.probe, pdf)
              const showPdfPageRange =
                pdf && page.probe != null && page.probe.pageCount > 1 && page.probe.channel !== 'vector-score'
              return (
                <li key={page.key} className="omr-thumb-card">
                  <label>
                    {page.thumbUrl ? (
                      <img src={page.thumbUrl} alt={page.label} />
                    ) : (
                      <div className="omr-thumb-placeholder">{pdf ? 'PDF 预览加载中…' : '无预览'}</div>
                    )}
                    <span className={`omr-badge is-${badge.kind}`}>{badge.text}</span>
                    <span>
                      <input
                        type="checkbox"
                        checked={page.selected}
                        disabled={busy}
                        onChange={(event) => {
                          const selected = event.target.checked
                          setPages((current) => current.map((item, itemIndex) => (itemIndex === index ? { ...item, selected } : item)))
                        }}
                      />
                      {index + 1}. {page.file.name}
                      {pdf && page.probe && page.probe.pageCount > 1 ? `（${page.probe.pageCount} 页）` : ''}
                    </span>
                  </label>
                  {showPdfPageRange && (
                    <label className="omr-pdf-pages">
                      <span>识别页码</span>
                      <input
                        value={page.pdfRange}
                        disabled={busy}
                        placeholder={`全部 1-${page.probe?.pageCount ?? 1}`}
                        onChange={(event) => {
                          const pdfRange = event.target.value
                          setPages((current) =>
                            current.map((item, itemIndex) => (itemIndex === index ? { ...item, pdfRange } : item)),
                          )
                        }}
                      />
                    </label>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      )}
      <p className="phase">{phase}</p>
      {download.total > 0 && (
        <div className="meter" aria-label="模型下载">
          <span className="meter-perfect" style={{ left: 0, width: `${Math.min(100, (download.loaded / download.total) * 100)}%` }} />
        </div>
      )}
      {stage && <p className="device-note">{stage}</p>}
      <details className="settings-more">
        <summary>技术信息</summary>
        <dl className="timings">
          <div>
            <dt>后端</dt>
            <dd>{timings?.backend ?? '—'}</dd>
          </div>
          <div>
            <dt>线程</dt>
            <dd>{timings?.threads ?? '—'}</dd>
          </div>
          <div>
            <dt>缓存</dt>
            <dd>{timings == null ? '—' : timings.cacheHit ? '命中' : '已下载'}</dd>
          </div>
          <div>
            <dt>下载</dt>
            <dd>{timings == null ? '—' : `${timings.downloadMs} ms`}</dd>
          </div>
          <div>
            <dt>初始化</dt>
            <dd>{timings == null ? '—' : `${timings.initMs} ms`}</dd>
          </div>
        </dl>
        {pageTimings.length > 0 && (
          <ul className="page-times">
            {pageTimings.map((item) => (
              <li key={item.label} className={item.status === 'ok' ? 'tone-good' : 'tone-bad'}>
                {item.label} · {item.note}
              </li>
            ))}
          </ul>
        )}
        {timings?.backendReason && <p className="device-note">{timings.backendReason}</p>}
        {log && <pre className="omr-log">{log}</pre>}
      </details>
      {advice && <p className="device-note warn">{advice}</p>}
      {error && <p className="score-status error">{error}</p>}
      {xml && (
        <div className="omr-result">
          <div className="omr-actions">
            <button type="button" className="button ghost" onClick={downloadXml}>
              下载 .musicxml
            </button>
            <button type="button" className="button primary" disabled={typeof parsed === 'string'} onClick={() => onPractice(xml, title)}>
              用这首练习
            </button>
            <button
              type="button"
              className={editing ? 'button primary' : 'button ghost'}
              disabled={typeof parsed === 'string'}
              onClick={toggleProofread}
            >
              {editing ? '完成校对' : '校对编辑'}
            </button>
            {usedVector && !busy && (
              <button
                type="button"
                className="button ghost"
                onClick={() => void run({ skipVector: true })}
              >
                改用视觉模型重识
              </button>
            )}
            <label className="field search">
              <span>曲名</span>
              <input value={saveTitle} placeholder={foundTitle || '识别结果'} onChange={(event) => setSaveTitle(event.target.value)} />
            </label>
            <button type="button" className="button ghost" onClick={() => void saveToLibrary()}>
              保存到曲库
            </button>
          </div>
          {saveNote && <p className="device-note">{saveNote}</p>}
          {strippedTuplets.length > 0 && (
            <p className="device-note">
              已自动清理 {strippedTuplets.length} 处由斜体小节号误判的连音（第 {strippedTuplets.join('、')} 小节）。
            </p>
          )}
          {suspectBars.length > 0 && (
            <div className="omr-suspect-box">
              <p className="device-note warn">
                有 {suspectBars.length} 个小节的拍数超出了拍号，节奏多半读错了（音高通常是对的）：
              </p>
              <div className="omr-bar-chips">
                {suspectBars.map((bar) => (
                  <button
                    key={bar}
                    type="button"
                    className={`omr-bar-chip ${activeSuspectBar === bar ? 'is-active' : ''}`}
                    onClick={() => setActiveSuspectBar((current) => (current === bar ? null : bar))}
                  >
                    第 {bar} 小节
                  </button>
                ))}
              </div>
              {activeCrop && activeSuspectBar != null && (
                <figure className="omr-source-crop">
                  <figcaption>
                    原图对照 · {activeCrop.pageLabel} 第 {activeCrop.systemIndex} 行（约第 {activeCrop.measureStart}–{activeCrop.measureEnd} 小节）
                  </figcaption>
                  <img src={activeCrop.dataUrl} alt={`第 ${activeSuspectBar} 小节原图对照`} />
                </figure>
              )}
            </div>
          )}
          {typeof parsed === 'string' ? (
            <p className="score-status error">{parsed}</p>
          ) : editing && editorSeedXml ? (
            <ScoreProofreadEditor
              initialXml={editorSeedXml}
              onChange={(nextXml) => setXml(nextXml)}
              onError={(message) => setRenderError(message)}
            />
          ) : (
            <>
              {renderError && <p className="score-status error">{renderError}</p>}
              <div className="score-frame omr-score">
                <ScoreView
                  xml={xml}
                  notes={notes}
                  onReady={() => setRenderError(null)}
                  onError={(message) => setRenderError(message)}
                />
              </div>
            </>
          )}
        </div>
      )}
      <footer className="omr-license">
        矢量乐谱 PDF 优先使用 <a href="https://github.com/hikashop-nicolas/scoredit">scoredit</a>（MIT）零模型直解并提供校对编辑；含文本层 PDF 零模型直提文字；扫描件与照片使用{' '}
        <a href="https://github.com/jymen/homr-web">homr-web</a>（AGPL-3.0），移植自{' '}
        <a href="https://github.com/liebharc/homr">homr</a>（Christian Liebhardt，同样是 AGPL-3.0）。文字识别可以在上面关掉。生成的
        MusicXML 归你。
      </footer>
    </section>
  )
}
