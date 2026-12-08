import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { PlayedEvent, ScoreNote } from '../judge/types'
import { KEY_BINDINGS } from '../midi/keyboardMap'
import { ALL_INPUTS, attachInput, enableMidi, listInputs, midiGranted, midiSupported, rescanMidi, watchInputs, type MidiPortInfo } from '../midi/webmidi'
import { firstOnset, selectHands, type HandSelection } from '../modes/hands'
import type { PracticeMode } from '../modes/practiceMode'
import { stallHintDelayMs } from '../modes/waitMode'
import { barsText, dailyTotals, measureProgress, type Prescription } from '../report/coach'
import { runTones } from '../report/weakSpots'
import { BarStrip } from './BarStrip'
import { CoachCard } from './CoachCard'
import { flushOutbox, keepStorage, playerName, setPlayerName } from '../storage/upload'
import { firstFullBar, firstOnsetInMeasure, growPassage, lastOnsetInMeasure, neighborOnset, notesInBeats, onsets, phraseAround, type BeatSpan, type Onset } from '../modes/span'
import { filterCatalog, type CatalogFile, type CatalogPiece, type CatalogQuery, nowPlayingLine, quickPicks } from '../score/catalog'
import { parseMusicXml, quarterBeatsPerMeasureAt, type ParsedScore } from '../score/parseMusicXml'
import { readScoreFile, unpackMxl } from '../score/mxl'
import { measureReach } from '../report/summary'
import { noteName } from '../score/pitch'
import { TABS, hashOpensPicker, tabFromHash, type TabId } from './tabs'
import { audioPrefs, setAudioPrefs } from '../audio/prefs'
import type { PianoSetId } from '../audio/layers'
import { compileReplay, sliceReplay } from '../audio/replay'
import type { DrillAction } from '../report/diagnose'
import { autoPedals, type Expression } from '../audio/performance'
import { EMPTY_ANNOTATIONS, annotationCount, setMeasureNote, setNoteFingering, type SheetAnnotations } from '../score/annotations'
import { deleteUserScore, getUserScore, listRuns, listTrainRuns, listUserScores, loadAnnotations, loadPracticeRange, loadSettings, saveAnnotations, savePracticeRange, saveSettings, saveUserScore, updateUserScore, type RunRecord, type SavedScore, type TrainRunRecord } from '../storage/db'
import { ListenBar, type ListenHandle } from './ListenBar'
import { Controls } from './Controls'
import { LibraryTab } from './LibraryTab'
import { DevicePicker, MidiChip } from './DevicePicker'
import { FeedbackStrip } from './FeedbackStrip'
import { keyboardBounds, Keyboard } from './Keyboard'
import type { ScoreHandle } from './ScoreView'
import { SummaryPanel } from './SummaryPanel'
import { LatencyCalibrator } from './LatencyCalibrator'
import { TrainHistory } from './TrainHistory'
import { METRONOME_MODES, type MetronomeMode } from '../transport/metronome'
import { usePractice } from './usePractice'
import { printScore } from './printScore'

const ScoreView = lazy(() => import('./ScoreView').then((mod) => ({ default: mod.ScoreView })))
const TrainTab = lazy(() => import('./TrainTab').then((mod) => ({ default: mod.TrainTab })))
const GameTab = lazy(() => import('./GameTab').then((mod) => ({ default: mod.GameTab })))

const OmrTab = lazy(() => import('../omr/OmrTab'))

interface LoadedPiece {
  id: string
  title: string
  titleZh: string | null
  composer: string
  level: string
  xml: string
}

const LEGACY_PIECE: Record<string, string> = {
  twinkle: 'os-twinkle-twinkle-little-star',
  'light-steps': 'demo-light-steps',
  'sunday-chords': 'demo-sunday-chords',
}

function narrowScreen(): boolean {
  return window.matchMedia('(max-width: 860px)').matches
}

function IconButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" className="button icon" title={label} aria-label={label} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  )
}

function Glyph({ d }: { d: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function PracticeApp() {
  const [tab, setTab] = useState<TabId>(() => tabFromHash(window.location.hash))
  const [omrMounted, setOmrMounted] = useState(() => tabFromHash(window.location.hash) === 'omr')
  const [piece, setPiece] = useState<LoadedPiece | null>(null)
  const [pickerOpen, setPickerOpen] = useState(() => hashOpensPicker(window.location.hash))
  const [query, setQuery] = useState<CatalogQuery>({ level: 'all', hands: 'all', text: '', category: 'all', sort: 'level' })
  const [bpm, setBpm] = useState(72)
  const [hands, setHands] = useState<HandSelection>('both')
  const [mode, setMode] = useState<PracticeMode>('wait')
  const [loop, setLoop] = useState(false)
  const [loopLimit, setLoopLimit] = useState(0)
  const [ramp, setRamp] = useState(false)
  const [grow, setGrow] = useState(true)
  const [resetOnError, setResetOnError] = useState(true)
  const [honorMarks, setHonorMarks] = useState(false)
  const [metroMode, setMetroMode] = useState<MetronomeMode>('quarter')
  const [stallHints, setStallHints] = useState(true)
  const [rangeStart, setRangeStart] = useState(1)
  const [rangeEnd, setRangeEnd] = useState(1)
  const [cursorBeat, setCursorBeat] = useState(0)
  const [endBeat, setEndBeat] = useState(0)
  const [rangeReady, setRangeReady] = useState('')
  const [latencyOffsetMs, setLatencyOffsetMs] = useState(0)
  const [continuous, setContinuous] = useState(true)
  const [sound, setSound] = useState({ muted: false, piano: 0.8, metro: 0.7, monitor: false, accompany: false, pianoSet: 'light' as PianoSetId, autoPedal: true })
  const [keyboardEnabled, setKeyboardEnabled] = useState(true)
  const [keyboardOpen, setKeyboardOpen] = useState(false)
  const [scoreZoom, setScoreZoom] = useState(1)
  const [focusMode, setFocusMode] = useState(true)
  /** Which voices 播放 sounds: both hands, one hand, or the hand you are not practising. */
  const [listenVoice, setListenVoice] = useState<'both' | 'L' | 'R' | 'other'>('both')
  const [listenHands, setListenHands] = useState<Record<number, 'L' | 'R'>>({})
  const [undrawnIds, setUndrawnIds] = useState<readonly string[]>([])
  const [reportOpen, setReportOpen] = useState(false)
  const [reportCollapsed, setReportCollapsed] = useState(false)
  const [replaying, setReplaying] = useState(false)
  const [replayingMeasure, setReplayingMeasure] = useState<number | null>(null)
  const [replayPitches, setReplayPitches] = useState<number[]>([])
  const [annotations, setAnnotations] = useState<SheetAnnotations>(EMPTY_ANNOTATIONS)
  const [annotateMode, setAnnotateMode] = useState(false)
  const [annotateNote, setAnnotateNote] = useState<{ id: string; pitch: number; measure: number; hand: 'L' | 'R' } | null>(null)
  const [annotateMeasure, setAnnotateMeasure] = useState<number | null>(null)
  const [noteDraft, setNoteDraft] = useState('')
  const [menuHost, setMenuHost] = useState<HTMLDivElement | null>(null)
  const [hydrated, setHydrated] = useState(false)
  const [scoreState, setScoreState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [mapInfo, setMapInfo] = useState({ matched: 0, total: 0 })
  const [scoreMessage, setScoreMessage] = useState<string | null>(null)
  const [pdfProgress, setPdfProgress] = useState<number | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [midiOn, setMidiOn] = useState(false)
  const [midiBusy, setMidiBusy] = useState(false)
  const [midiError, setMidiError] = useState<string | null>(null)
  const [inputs, setInputs] = useState<MidiPortInfo[]>([])
  /** The last key heard, so the player can see at a glance that the keyboard is getting through. */
  const [lastMidi, setLastMidi] = useState<{ pitch: number; port: string } | null>(null)
  /** Bumped by a rescan, which drops every Web MIDI listener, so the effects attach again. */
  const [midiEpoch, setMidiEpoch] = useState(0)
  const [inputId, setInputId] = useState('')
  const [runs, setRuns] = useState<RunRecord[]>([])
  const [savedScores, setSavedScores] = useState<SavedScore[]>([])
  const [trainRuns, setTrainRuns] = useState<TrainRunRecord[]>([])
  const [catalog, setCatalog] = useState<CatalogPiece[]>([])
  const [catalogReady, setCatalogReady] = useState(false)
  const [lastLibraryId, setLastLibraryId] = useState('')
  const [restoreSettled, setRestoreSettled] = useState(false)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const [libraryError, setLibraryError] = useState<string | null>(null)
  const userPicked = useRef(false)
  /** Set while continuous play is advancing the shelf, so the new piece keeps playing. */
  const autoAdvance = useRef(false)
  const scoreRef = useRef<ScoreHandle>(null)
  const listenRef = useRef<ListenHandle>(null)
  /** The coach plan last applied, so a take can say whether it followed it. */
  const planRef = useRef<Prescription | null>(null)
  /** When the demo last played, and of which piece. */
  const demoRef = useRef<{ pieceId: string; at: number } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const trainInput = useRef<(event: PlayedEvent) => void>(() => {})
  const gameInput = useRef<(event: PlayedEvent) => void>(() => {})
  const calibrateInput = useRef<((event: PlayedEvent) => void) | null>(null)
  const bindCalibrator = useCallback((push: ((event: PlayedEvent) => void) | null) => {
    calibrateInput.current = push
  }, [])
  const tabRef = useRef(tab)
  tabRef.current = tab

  const parsed = useMemo(() => {
    if (!piece) return { score: null, error: null as string | null }
    try {
      return { score: parseMusicXml(piece.xml) as ParsedScore, error: null as string | null }
    } catch (error) {
      return { score: null, error: error instanceof Error ? error.message : '读不了这份乐谱。' }
    }
  }, [piece])

  const notes = useMemo(() => parsed.score?.notes ?? [], [parsed.score])
  // Kept stable across renders: every MIDI key re-renders this shell, and a new object here would
  // rebuild the rhythm drill's exercise and drop the take that key belongs to.
  const trainPiece = useMemo(
    () =>
      piece
        ? { id: piece.id, title: piece.titleZh?.trim() || piece.title, notes, time: parsed.score?.timeSignature ?? { beats: 4, beatType: 4 } }
        : null,
    [piece, notes, parsed.score],
  )
  const listenNotes = useMemo(() => {
    if (listenVoice === 'both') return notes
    if (listenVoice === 'other') return hands === 'both' ? notes : notes.filter((note) => note.hand !== hands)
    return notes.filter((note) => note.hand === listenVoice)
  }, [notes, listenVoice, hands])
  // Everything the score prints about how it should sound, handed to playback. A score
  // that prints no pedal gets one changed every bar, unless that is turned off.
  const expression = useMemo<Expression>(() => {
    const printed = parsed.score?.pedals ?? []
    return {
      dynamics: parsed.score?.dynamics ?? [],
      wedges: parsed.score?.wedges ?? [],
      pedals: printed.length === 0 && sound.autoPedal ? autoPedals(parsed.score?.notes ?? []) : printed,
      tempos: parsed.score?.tempos ?? [],
    }
  }, [parsed.score, sound.autoPedal])
  useEffect(() => {
    setUndrawnIds([])
  }, [piece?.id])
  const judgedNotes = useMemo(
    () => (undrawnIds.length === 0 ? notes : notes.filter((note) => !undrawnIds.includes(note.id))),
    [notes, undrawnIds],
  )
  const active = selectHands(judgedNotes, hands)
  const bounds = keyboardBounds(notes)

  const practice = usePractice({
    notes: judgedNotes,
    pieceId: piece?.id ?? '',
    pieceTitle: piece ? piece.titleZh?.trim() || piece.title : '',
    bpm,
    hands,
    mode,
    latencyOffsetMs,
    timeSignature: parsed.score?.timeSignature ?? { beats: 4, beatType: 4 },
    timeSignatures: parsed.score?.timeSignatures ?? [],
    scoreRef,
    loop,
    span: { startBeat: cursorBeat, endBeat },
    loopLimit,
    ramp,
    onRamp: () => setBpm((value) => Math.min(160, value + 4)),
    onGrow: () => {
      const next = grow ? growPassage(rangeStart, rangeEnd, firstMeasure, lastMeasure, phraseOrigin) : null
      return next ? setBars(next.start, next.end) : null
    },
    keyboardEnabled,
    listenKeyboard: tab === 'practice',
    resetOnError,
    honorMarks,
    metroMode,
    expression,
    // MIDI reaches practice from every tab but Train, and a player may be playing along with the demo.
    allowAutoStart: () =>
      tabRef.current === 'practice' &&
      scoreState === 'ready' &&
      !listenRef.current?.playing() &&
      !replaying &&
      !annotateMode,
    takeContext: () => {
      const plan = planRef.current
      const demo = demoRef.current
      return {
        fromPlan: plan != null && plan.start === rangeStart && plan.end === rangeEnd && plan.hands === hands && plan.mode === mode,
        demoAgoMs: demo && demo.pieceId === piece?.id ? Date.now() - demo.at : null,
        stallHints: mode === 'wait' && stallHints,
      }
    },
  })

  useEffect(() => {
    if (!practice.summary) return
    setReportOpen(true)
    setReportCollapsed(false)
  }, [practice.summary])

  const stopTakeReplay = useCallback(() => {
    setReplaying(false)
    setReplayingMeasure(null)
    setReplayPitches([])
    void import('../audio/engine').then((mod) => mod.stopReplay())
  }, [])

  const toggleTakeReplay = useCallback(async () => {
    if (replaying && replayingMeasure == null) {
      stopTakeReplay()
      return
    }
    if (!practice.lastTake) return
    listenRef.current?.stop()
    const compiled = compileReplay(practice.lastTake)
    if (compiled.notes.length === 0) return
    setReplaying(true)
    setReplayingMeasure(null)
    const engine = await import('../audio/engine')
    await engine.startReplay(compiled, {
      onBeat: (beat) => scoreRef.current?.setBeat(beat),
      onSounding: setReplayPitches,
      onEnded: () => {
        setReplaying(false)
        setReplayingMeasure(null)
        setReplayPitches([])
      },
    })
  }, [replaying, replayingMeasure, practice.lastTake, stopTakeReplay])

  useEffect(() => {
    if (practice.status === 'playing' || practice.status === 'countin') {
      if (replaying) stopTakeReplay()
      if (annotateMode) {
        setAnnotateMode(false)
        setAnnotateNote(null)
        setAnnotateMeasure(null)
      }
    }
  }, [practice.status, replaying, annotateMode, stopTakeReplay])

  useEffect(() => {
    let cancel = false
    setAnnotateMode(false)
    setAnnotateNote(null)
    setAnnotateMeasure(null)
    setNoteDraft('')
    if (replaying) stopTakeReplay()
    if (!piece?.id) {
      setAnnotations(EMPTY_ANNOTATIONS)
      return
    }
    void loadAnnotations(piece.id).then((loaded) => {
      if (!cancel) setAnnotations(loaded ?? EMPTY_ANNOTATIONS)
    })
    return () => {
      cancel = true
    }
  }, [piece?.id])

  const updateAnnotations = useCallback(
    (next: SheetAnnotations) => {
      setAnnotations(next)
      if (piece?.id) void saveAnnotations(piece.id, next)
    },
    [piece?.id],
  )

  useEffect(() => {
    if (!annotateMode) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target
      const typing = target instanceof HTMLElement && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)
      if (event.key === 'Escape') {
        event.preventDefault()
        setAnnotateMode(false)
        setAnnotateNote(null)
        setAnnotateMeasure(null)
        return
      }
      if (typing || !annotateNote) return
      if (/^[1-5]$/.test(event.key)) {
        event.preventDefault()
        updateAnnotations(setNoteFingering(annotations, annotateNote.id, Number(event.key)))
      } else if (event.key === 'Backspace' || event.key === 'Delete') {
        event.preventDefault()
        updateAnnotations(setNoteFingering(annotations, annotateNote.id, null))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [annotateMode, annotateNote, annotations, updateAnnotations])

  useEffect(() => {
    const onHash = () => {
      const next = tabFromHash(window.location.hash)
      setTab(next)
      if (next === 'omr') setOmrMounted(true)
      if (hashOpensPicker(window.location.hash)) setPickerOpen(true)
      else if (next === 'practice') setPickerOpen(false)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    const needLibrary = tab === 'game' || (tab === 'practice' && (piece == null || pickerOpen || lastLibraryId !== ''))
    if (!needLibrary || catalogReady) return
    void fetch(new URL('pieces/manifest.json', document.baseURI).href)
      .then(async (response) => {
        if (!response.ok) return
        const body = (await response.json()) as CatalogFile
        setCatalog(body.pieces ?? [])
      })
      .catch(() => setCatalog([]))
      .finally(() => setCatalogReady(true))
  }, [tab, piece, pickerOpen, lastLibraryId, catalogReady])

  useEffect(() => {
    // Takes that could not be sent last time go out now.
    keepStorage()
    void flushOutbox()
  }, [])

  useEffect(() => {
    if (tab !== 'history' && tab !== 'practice' && tab !== 'train') return
    void listRuns().then(setRuns)
    void listUserScores().then(setSavedScores)
    void listTrainRuns().then(setTrainRuns)
  }, [tab, practice.previous])

  useEffect(() => {
    let cancel = false
    void loadSettings().then((settings) => {
      if (cancel || !settings) {
        setHydrated(true)
        return
      }
      setBpm(settings.bpm)
      setHands(settings.hands)
      setMode(settings.mode)
      setLatencyOffsetMs(settings.latencyOffsetMs)
      if (settings.continuous === false) setContinuous(false)
      if (settings.resetOnError === false) setResetOnError(false)
      if (settings.honorMarks === true) setHonorMarks(true)
      if (settings.metroMode) setMetroMode(settings.metroMode)
      if (settings.stallHints === false) setStallHints(false)
      if (settings.lastLibraryId) setLastLibraryId(settings.lastLibraryId)
      setAudioPrefs({
        muted: settings.muted ?? false,
        piano: settings.pianoVolume ?? 0.8,
        metro: settings.metroVolume ?? 0.7,
        monitor: settings.monitor ?? false,
        accompany: settings.accompany ?? false,
        pianoSet: settings.pianoSet ?? 'light',
      })
      setSound({
        muted: settings.muted ?? false,
        piano: settings.pianoVolume ?? 0.8,
        metro: settings.metroVolume ?? 0.7,
        monitor: settings.monitor ?? false,
        accompany: settings.accompany ?? false,
        pianoSet: settings.pianoSet ?? 'light',
        autoPedal: settings.autoPedal ?? true,
      })
      setKeyboardOpen(settings.keyboardOpen === true)
      if (typeof settings.scoreZoom === 'number' && settings.scoreZoom >= 0.6 && settings.scoreZoom <= 2.2) setScoreZoom(settings.scoreZoom)
      if (settings.focusMode === false) setFocusMode(false)
      setHydrated(true)
    })
    return () => {
      cancel = true
    }
  }, [])

  useEffect(() => {
    if (!hydrated) return
    void saveSettings({
      bpm,
      hands,
      mode,
      latencyOffsetMs,
      lastLibraryId: lastLibraryId || undefined,
      continuous,
      monitor: sound.monitor,
      accompany: sound.accompany,
      muted: sound.muted,
      pianoVolume: sound.piano,
      metroVolume: sound.metro,
      metroMode,
      pianoSet: sound.pianoSet,
      autoPedal: sound.autoPedal,
      keyboardOpen,
      scoreZoom,
      focusMode,
      resetOnError,
      honorMarks,
      stallHints,
    })
  }, [hydrated, bpm, hands, mode, latencyOffsetMs, lastLibraryId, continuous, sound, keyboardOpen, scoreZoom, focusMode, resetOnError, honorMarks, metroMode, stallHints])

  useEffect(() => {
    if (!hydrated || !catalogReady || restoreSettled || userPicked.current) return
    const raw = lastLibraryId
    if (!raw) {
      setRestoreSettled(true)
      return
    }
    const id = LEGACY_PIECE[raw] ?? raw
    if (id.startsWith('saved:')) {
      void getUserScore(Number(id.slice(6))).then((saved) => {
        if (userPicked.current) return
        if (saved?.id != null) {
          userPicked.current = true
          setPiece(pieceFromSaved(saved))
          setLastLibraryId(`saved:${saved.id}`)
        }
        setRestoreSettled(true)
      })
      return
    }
    const entry = catalog.find((item) => item.id === id)
    if (!entry) {
      setRestoreSettled(true)
      return
    }
    userPicked.current = true
    void openCatalogPiece(entry, false).finally(() => setRestoreSettled(true))
  }, [hydrated, catalogReady, lastLibraryId, catalog, restoreSettled])

  useEffect(() => {
    setScoreState('loading')
    setScoreMessage(null)
    setMapInfo({ matched: 0, total: 0 })
  }, [piece?.xml])

  useEffect(() => {
    if (scoreState !== 'ready' || practice.status !== 'idle') return
    scoreRef.current?.prepare(hands, cursorBeat)
    // Recoloring on every cursor move is what flashed the page. Only the hand filter repaints noteheads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoreState, hands, piece?.id, practice.status])

  useEffect(() => {
    if (scoreState !== 'ready' || practice.status === 'playing' || practice.status === 'countin') return
    scoreRef.current?.setBeat(cursorBeat)
  }, [cursorBeat, scoreState, practice.status])

  useEffect(() => {
    if (!midiOn || !inputId) return
    return attachInput(
      inputId,
      (event, port) => {
        if (event.type === 'on') setLastMidi({ pitch: event.pitch, port })
        // 游戏 sounds keys itself, with its own switch.
        if (audioPrefs.monitor && tabRef.current !== 'game') {
          void import('../audio/engine').then((engine) => engine.monitorNote(event.pitch, event.velocity, event.type === 'on'))
        }
        if (calibrateInput.current) calibrateInput.current(event)
        else if (tabRef.current === 'train') trainInput.current(event)
        else if (tabRef.current === 'game') gameInput.current(event)
        else practice.handleInput(event)
      },
      (down, timeMs) => {
        void import('../audio/engine').then((engine) => engine.monitorPedal(down))
        if (tabRef.current === 'practice') practice.handlePedal(down, timeMs)
      },
    )
    // `inputs` is a dependency so a keyboard plugged in later is picked up by the all-inputs listener.
  }, [midiOn, inputId, inputs, practice.handleInput, practice.handlePedal, midiEpoch])

  useEffect(() => {
    if (!midiOn) return
    return watchInputs(() => {
      const next = listInputs()
      setInputs(next)
      setInputId((current) => (current === ALL_INPUTS || next.some((item) => item.id === current) ? current : ALL_INPUTS))
    })
  }, [midiOn, midiEpoch])

  // Reconnect on load when the browser already allowed MIDI, so nobody has to visit Settings every time.
  useEffect(() => {
    void midiGranted().then((granted) => {
      if (granted) void onEnableMidi()
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const finishPick = () => {
    if (narrowScreen()) {
      setPickerOpen(false)
      if (hashOpensPicker(window.location.hash)) window.location.hash = 'practice'
    }
  }

  const choosePiece = (next: LoadedPiece, keepPicker = false) => {
    if (practice.status === 'playing' || practice.status === 'countin') practice.stop()
    // The demo of the piece being replaced must fall silent, or it keeps sounding the
    // old score and drags the cursor to the old beats. Continuous play is the one case
    // where the demo is meant to carry on into the piece it just advanced to.
    const autoPlay = autoAdvance.current
    autoAdvance.current = false
    if (!autoPlay && next.id !== piece?.id) listenRef.current?.stop()
    setFileError(null)
    setPiece(next)
    userPicked.current = true
    setRestoreSettled(true)
    if (!keepPicker) finishPick()
  }

  const openSavedScore = async (id: number) => {
    const saved = await getUserScore(id)
    if (!saved || saved.id == null) return
    setLastLibraryId(`saved:${saved.id}`)
    choosePiece(pieceFromSaved(saved))
  }

  const openCatalogPiece = async (entry: CatalogPiece, fromUser = true) => {
    setOpeningId(entry.id)
    setLibraryError(null)
    try {
      const response = await fetch(new URL(entry.file, document.baseURI).href)
      if (!response.ok) throw new Error(`打不开乐谱（HTTP ${response.status}）`)
      const bytes = new Uint8Array(await response.arrayBuffer())
      const xml = entry.file.endsWith('.mxl') ? unpackMxl(bytes) : new TextDecoder().decode(bytes)
      const score = parseMusicXml(xml)
      if (score.notes.length === 0) throw new Error('这首谱没有可弹的音符。')
      setLastLibraryId(entry.id)
      choosePiece(
        {
          id: entry.id,
          title: entry.title,
          titleZh: entry.title_zh,
          composer: entry.composer,
          level: entry.level,
          xml,
        },
        !fromUser,
      )
    } catch (error) {
      setLibraryError(error instanceof Error ? error.message : '打不开这首谱。')
    } finally {
      setOpeningId(null)
    }
  }

  const onFile = async (file: File | undefined) => {
    if (!file) return
    try {
      const xml = await readScoreFile(file)
      const score = parseMusicXml(xml)
      if (score.notes.length === 0) throw new Error('这个文件里没有可弹的音。')
      choosePiece({
        id: `file:${file.name}:${file.size}:${file.lastModified}`,
        title: score.title || file.name,
        titleZh: null,
        composer: file.name,
        level: '文件',
        xml,
      })
    } catch (error) {
      setFileError(error instanceof Error ? error.message : '打不开这个文件。')
    }
  }

  const onEnableMidi = async () => {
    setMidiBusy(true)
    setMidiError(null)
    try {
      await enableMidi()
      const next = listInputs()
      setMidiOn(true)
      setInputs(next)
      setInputId(ALL_INPUTS)
    } catch (error) {
      setMidiError(error instanceof Error ? error.message : 'MIDI 没有获得允许。')
    } finally {
      setMidiBusy(false)
    }
  }

  const onRescanMidi = async () => {
    setMidiBusy(true)
    setMidiError(null)
    try {
      await rescanMidi()
      const next = listInputs()
      setInputs(next)
      setInputId((current) => (next.some((item) => item.id === current) ? current : ALL_INPUTS))
      setMidiEpoch((value) => value + 1)
    } catch (error) {
      setMidiOn(false)
      setMidiError(error instanceof Error ? error.message : 'MIDI 没有获得允许。')
    } finally {
      setMidiBusy(false)
    }
  }

  const midiStatus = {
    supported: midiSupported(),
    on: midiOn,
    busy: midiBusy,
    error: midiError,
    devices: inputs.length,
    last: lastMidi,
    enable: () => void onEnableMidi(),
    rescan: () => void onRescanMidi(),
  }

  /** Reopen a piece from the history list. */
  const reopenPiece = (pieceId: string) => {
    window.location.hash = '#practice'
    if (pieceId.startsWith('saved:')) {
      void openSavedScore(Number(pieceId.slice('saved:'.length)))
      return
    }
    const entry = catalog.find((item) => item.id === pieceId)
    if (entry) void openCatalogPiece(entry)
  }
  const canReopen = (pieceId: string) => pieceId.startsWith('saved:') ? savedScores.some((score) => `saved:${score.id}` === pieceId) : catalog.some((item) => item.id === pieceId)

  const useOmrPiece = (xml: string, title: string) => {
    const score = parseMusicXml(xml)
    const name = score.title && score.title !== 'Untitled' ? score.title : title || '未命名识谱'
    void saveUserScore(name, xml).then((id) => {
      void listUserScores().then(setSavedScores)
      if (id == null) return
      setLastLibraryId(`saved:${id}`)
      setPiece((current) => (current && current.xml === xml ? { ...current, id: `saved:${id}` } : current))
    })
    choosePiece({
      id: `omr:${name}:${xml.length}`,
      title: name,
      titleZh: null,
      composer: '识谱',
      level: '我的曲谱',
      xml,
    })
    window.location.hash = 'practice'
    setTab('practice')
    setPickerOpen(false)
  }

  const openPicker = () => {
    setPickerOpen(true)
    if (!hashOpensPicker(window.location.hash)) window.location.hash = 'library'
    window.setTimeout(() => searchRef.current?.focus(), 0)
  }

  const collapsePicker = () => {
    setPickerOpen(false)
    if (hashOpensPicker(window.location.hash)) window.location.hash = 'practice'
  }

  useEffect(() => {
    if (!piece || notes.length === 0) return
    const last = Math.max(1, ...notes.map((note) => note.measure))
    let cancel = false
    void loadPracticeRange(piece.id).then((saved) => {
      if (cancel) return
      const groups = onsets(notes)
      const wholeStart = groups[0]?.beat ?? 0
      const wholeEnd = groups[groups.length - 1]?.beat ?? 0
      if (saved) {
        const startMeasure = Math.max(1, Math.min(saved.start, last))
        const endMeasure = Math.max(1, Math.min(saved.end, last))
        setRangeStart(startMeasure)
        setRangeEnd(endMeasure)
        setCursorBeat(saved.startBeat ?? firstOnsetInMeasure(groups, startMeasure)?.beat ?? wholeStart)
        setEndBeat(saved.endBeat ?? lastOnsetInMeasure(groups, endMeasure)?.beat ?? wholeEnd)
        setLoopLimit(saved.loops)
        setRamp(saved.ramp)
        setGrow(saved.grow ?? true)
      } else {
        setRangeStart(1)
        setRangeEnd(last)
        setCursorBeat(wholeStart)
        setEndBeat(wholeEnd)
      }
      setRangeReady(piece.id)
    })
    return () => {
      cancel = true
    }
  }, [piece?.id, notes.length])

  useEffect(() => {
    if (!piece || rangeReady !== piece.id) return
    void savePracticeRange({ pieceId: piece.id, start: rangeStart, end: rangeEnd, loops: loopLimit, ramp, grow, startBeat: cursorBeat, endBeat })
  }, [piece?.id, rangeStart, rangeEnd, loopLimit, ramp, grow, rangeReady, cursorBeat, endBeat])

  // A hand switch mid-run restarts the passage with the new hand, so there is no need to stop first.
  const handsBefore = useRef(hands)
  useEffect(() => {
    if (handsBefore.current === hands) return
    handsBefore.current = hands
    if (practice.status === 'playing' || practice.status === 'countin') practice.seek()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hands])

  const lastMeasure = Math.max(1, ...notes.map((note) => note.measure))
  // A pickup bar is numbered 0, so the first bar is read from the score, not assumed to be 1.
  const firstMeasure = notes.length > 0 ? Math.min(...notes.map((note) => note.measure)) : 1
  const groups = onsets(active)
  const counts = countHands(notes)
  const runningNow = practice.status === 'playing' || practice.status === 'countin'
  const pieceMeasures = [...new Set(notes.map((note) => note.measure))].sort((a, b) => a - b)
  /** Set up what the coach prescribes: passage, mode, hand and tempo, looping, without starting. */
  const applyPlan = (plan: Prescription) => {
    planRef.current = plan
    setMode(plan.mode)
    setHands(plan.hands)
    if (plan.bpm != null) setBpm(plan.bpm)
    // The passage is read from the hand that will play it, so a left-hand plan starts on a left-hand note.
    const planGroups = onsets(selectHands(judgedNotes, plan.hands))
    const from = firstOnsetInMeasure(planGroups, plan.start)
    const to = lastOnsetInMeasure(planGroups, plan.end)
    setRangeStart(plan.start)
    setRangeEnd(plan.end)
    if (from) setCursorBeat(from.beat)
    if (to) setEndBeat(to.beat)
    setLoop(true)
    if (from) jumpTo(from.beat, to?.beat ?? endBeat)
  }
  /** Make bars start–end the passage. A bar the hand rests through is skipped to the nearest one it plays. */
  function setBars(start: number, end: number): BeatSpan | null {
    const from = groups.find((group) => group.measure >= start)
    const to = groups.findLast((group) => group.measure <= end)
    if (!from || !to || to.beat < from.beat) return null
    setRangeStart(start)
    setRangeEnd(end)
    setCursorBeat(from.beat)
    setEndBeat(to.beat)
    return { startBeat: from.beat, endBeat: to.beat }
  }
  /** Loop bars start–end and start (or move the running loop there). */
  const loopBars = (start: number, end: number) => {
    const span = setBars(start, end)
    if (!span) return
    setLoop(true)
    if (runningNow) void practice.seek(span)
    else window.setTimeout(() => void practice.start(), 0)
  }
  /** Loop the phrase around a bar, with the neighbouring phrase when the bar sits on its edge. */
  const practiceAround = (measure: number) => {
    const passage = phraseAround(measure, measure, firstMeasure, lastMeasure, phraseOrigin)
    loopBars(passage.start, passage.end)
  }
  /** Apply a root-cause drill from the summary panel: range, mode, hand, BPM, and metronome subdivision. */
  const applyDrill = (drill: DrillAction) => {
    if (replaying) stopTakeReplay()
    listenRef.current?.stop()
    const nextHands = drill.hands ?? hands
    if (drill.mode) setMode(drill.mode)
    if (drill.hands) setHands(drill.hands)
    if (drill.bpm != null) setBpm(drill.bpm)
    if (drill.metroMode) setMetroMode(drill.metroMode)
    const drillGroups = onsets(selectHands(judgedNotes, nextHands))
    const fallbackGroups = drillGroups.length > 0 ? drillGroups : onsets(judgedNotes)
    const from = fallbackGroups.find((group) => group.measure >= drill.start)
    const to = fallbackGroups.findLast((group) => group.measure <= drill.end)
    setRangeStart(drill.start)
    setRangeEnd(drill.end)
    if (from) setCursorBeat(from.beat)
    if (to) setEndBeat(to.beat)
    setLoop(true)
    setReportOpen(false)
    if (from) jumpTo(from.beat, to?.beat ?? endBeat)
  }
  /** Replay just one weak bar (or seam range) from the finished take. */
  const replayMeasure = async (measure: number, range?: { start: number; end: number }) => {
    if (replaying && replayingMeasure === measure) {
      stopTakeReplay()
      return
    }
    if (!practice.lastTake) return
    const low = range?.start ?? measure
    const high = range?.end ?? measure
    const inRange = notes.filter((note) => note.measure >= low && note.measure <= high)
    if (inRange.length === 0) return
    const startBeat = Math.min(...inRange.map((note) => note.beat))
    const endOnsetBeat = Math.max(...inRange.map((note) => note.beat))
    const sliced = sliceReplay(compileReplay(practice.lastTake), startBeat, endOnsetBeat)
    if (sliced.notes.length === 0) return
    listenRef.current?.stop()
    setReplaying(true)
    setReplayingMeasure(measure)
    const engine = await import('../audio/engine')
    await engine.startReplay(sliced, {
      onBeat: (beat) => scoreRef.current?.setBeat(beat),
      onSounding: setReplayPitches,
      onEnded: () => {
        setReplaying(false)
        setReplayingMeasure(null)
        setReplayPitches([])
      },
    })
  }
  /** Play the score demo for just one weak bar (or seam range) to compare by ear. */
  const demoMeasure = (measure: number, range?: { start: number; end: number }) => {
    if (replaying) stopTakeReplay()
    const low = range?.start ?? measure
    const high = range?.end ?? measure
    const inRange = notes.filter((note) => note.measure >= low && note.measure <= high)
    if (inRange.length === 0) return
    const startBeat = Math.min(...inRange.map((note) => note.beat))
    const endSoundBeat = Math.max(...inRange.map((note) => note.beat + note.duration)) - 0.02
    void listenRef.current?.playRange(startBeat, Math.max(startBeat + 0.25, endSoundBeat))
  }
  /** One bar picked means its phrase; several mean exactly those bars. */
  const pickBars = (start: number, end: number) => (start === end ? practiceAround(start) : loopBars(start, end))
  const phraseOrigin = firstFullBar(onsets(notes), quarterBeatsPerMeasureAt(parsed.score?.timeSignatures ?? [], 0, parsed.score?.timeSignature ?? { beats: 4, beatType: 4 }))
  /** Shows what is looping; a tap stops repeating and puts the whole piece back. */
  const loopChip = loop ? (
    <button
      type="button"
      className="button ghost loop-chip"
      title="不再循环，练习范围回到整首"
      onClick={() => {
        setLoop(false)
        setBars(firstMeasure, lastMeasure)
      }}
    >
      循环 {rangeStart <= firstMeasure && rangeEnd >= lastMeasure ? '整首' : barsText(rangeStart, rangeEnd)} ✕
    </button>
  ) : null
  const reportSummary = practice.summary && (practice.passes.length > 1 ? (practice.passes[practice.passes.length - 1] ?? practice.summary) : practice.summary)
  const oneHanded = counts.L === 0 || counts.R === 0
  const barProgress = useMemo(
    () =>
      practice.history.length === 0
        ? undefined
        : new Map(measureProgress(practice.history, pieceMeasures, Date.now(), oneHanded).map((item) => [item.measure, item])),
    // pieceMeasures is rebuilt every render from notes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [practice.history, notes, oneHanded],
  )
  const barTones = useMemo(() => (reportSummary ? runTones(reportSummary) : undefined), [reportSummary])
  /**
   * Move the cursor and anything already sounding to `beat`. Practice follows with a
   * seamless relaunch; the listening demo restarts from there; idle just moves the line.
   */
  const jumpTo = (beat: number, until: number = endBeat) => {
    if (runningNow) void practice.seek({ startBeat: beat, endBeat: until })
    else {
      scoreRef.current?.setBeat(beat)
      listenRef.current?.seek(beat)
    }
  }
  const stepNote = (direction: -1 | 1) => {
    if (practice.stepOnset(direction)) return
    const next = neighborOnset(groups, cursorBeat, direction)
    if (!next || next.beat > endBeat + 1e-3) return
    setCursorBeat(next.beat)
    setRangeStart(next.measure)
    jumpTo(next.beat)
  }
  const stepMeasure = (direction: -1 | 1) => {
    let measure = rangeStart
    for (const group of groups) if (group.beat <= cursorBeat + 1e-3) measure = group.measure
    const target = firstOnsetInMeasure(groups, measure + direction)
    if (!target || target.beat > endBeat + 1e-3) return
    setCursorBeat(target.beat)
    setRangeStart(target.measure)
    jumpTo(target.beat)
  }
  const hintNotes = practice.status === 'idle' ? firstOnset(notesInBeats(active, { startBeat: cursorBeat, endBeat })) : []
  const targetNotes = practice.status === 'playing' || practice.status === 'countin' ? practice.current : []
  const hits = practice.judgements.filter((item) => item.result === 'hit').length
  const wrongs = practice.judgements.filter((item) => item.result === 'wrong').length
  const misses = practice.judgements.filter((item) => item.result === 'miss').length
  const extras = practice.judgements.filter((item) => item.result === 'extra').length
  const reach = practice.summary ? measureReach(practice.summary.errorsPerMeasure) : null
  const stoppedAt = reach && reach.reached < reach.total ? reach.last : null
  const running = practice.status === 'playing' || practice.status === 'countin'
  // Focus is the play view of a loaded piece; with no piece, or on another tab, the full chrome shows.
  const focused = focusMode && tab === 'practice' && piece != null
  const canStart = !running && notesInBeats(active, { startBeat: cursorBeat, endBeat }).length > 0 && scoreState !== 'loading'

  // Wait mode: a long pause on one attack writes its note names beside the heads. Any key
  // press hands back a new current list, which clears the names and restarts the wait.
  const { status: runStatus, current: waitingFor, judgements: judged, countHint } = practice
  useEffect(() => {
    if (!stallHints || mode !== 'wait' || runStatus !== 'playing' || waitingFor.length === 0) return
    const ids = waitingFor.map((note) => note.id)
    const score = scoreRef.current
    const timer = window.setTimeout(() => {
      score?.hint?.(ids)
      countHint()
    }, stallHintDelayMs(judged))
    return () => {
      window.clearTimeout(timer)
      score?.hint?.(null)
    }
  }, [stallHints, mode, runStatus, waitingFor, judged, countHint])

  useEffect(() => {
    if (tab !== 'practice') return
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) return
      if (event.key === 'Escape' && reportOpen) {
        event.preventDefault()
        setReportOpen(false)
        return
      }
      if (event.key === 'Escape' && focused) {
        event.preventDefault()
        setFocusMode(false)
        return
      }
      // Space starts and stops a run, unless a focused button would take the press itself.
      if (event.code === 'Space' && !event.repeat && !(event.target instanceof HTMLButtonElement) && piece) {
        event.preventDefault()
        if (running) practice.stop()
        else if (canStart) void practice.start()
        return
      }
      if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault()
        stepMeasure(-1)
      } else if (event.altKey && event.key === 'ArrowRight') {
        event.preventDefault()
        stepMeasure(1)
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        stepNote(-1)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        stepNote(1)
      } else if (event.key === 'Home') {
        event.preventDefault()
        const first = firstOnsetInMeasure(groups, rangeStart) ?? groups[0]
        if (!first) return
        setCursorBeat(first.beat)
        jumpTo(first.beat)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <div className={`app${tab === 'practice' && piece ? ' is-practicing' : ''}${focused ? ' is-focus' : ''}`}>
      <header className="topbar">
        <h1>Note by Note</h1>
        <MidiChip midi={midiStatus} keyboardEnabled={keyboardEnabled} />
      </header>

      <nav className="tabs" aria-label="分区">
        {TABS.map((item) => (
          <a
            key={item.id}
            href={`#${item.id}`}
            aria-current={tab === item.id ? 'page' : undefined}
            className={tab === item.id ? 'is-selected' : ''}
            onClick={() => {
              setTab(item.id)
              if (item.id === 'omr') setOmrMounted(true)
            }}
          >
            <strong>{item.zh}</strong>
            <small>{item.en}</small>
          </a>
        ))}
      </nav>

      <div className={tab === 'practice' ? 'tab-panel' : 'tab-panel is-stashed'}>
        <input
          ref={fileRef}
          className="file-input"
          type="file"
          accept=".musicxml,.xml,.mxl,application/xml,application/vnd.recordare.musicxml+xml"
          onChange={(event) => {
            void onFile(event.target.files?.[0])
            event.target.value = ''
          }}
        />
        {!piece && !restoreSettled && <p className="panel">正在打开上次的曲子…</p>}
        {(piece || restoreSettled) && (
          <div className={`practice-layout ${piece ? 'has-piece' : 'is-empty'} ${pickerOpen ? 'picker-open' : ''}`}>
            {(!piece || pickerOpen) && (
              <aside className="library-slot" id="library-panel">
                {!piece && (
                  <div className="empty-lead">
                    <p className="empty-hint">先选一首曲子</p>
                    <div className="quick-picks">
                      {quickPicks(catalog).map((entry) => (
                        <button key={entry.id} type="button" className="piece" onClick={() => void openCatalogPiece(entry)}>
                          <strong>{entry.title_zh?.trim() || entry.title}</strong>
                          <span>
                            {entry.composer} · {entry.level}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <LibraryTab
                  pieces={catalog}
                  activeId={piece?.id ?? ''}
                  openingId={openingId}
                  error={libraryError}
                  recent={recentPieces(catalog, runs)}
                  saved={savedScores.flatMap((score) =>
                    score.id == null ? [] : [{ id: score.id, title: score.title, createdAt: score.createdAt, level: score.level, tag: score.tag }],
                  )}
                  savedScores={savedScores}
                  query={query}
                  onQuery={setQuery}
                  onOpen={(entry) => void openCatalogPiece(entry)}
                  onOpenSaved={(id) => void openSavedScore(id)}
                  onRenameSaved={(id, title) => {
                    void updateUserScore(id, { title }).then(() => listUserScores().then(setSavedScores))
                    setPiece((current) => (current?.id === `saved:${id}` ? { ...current, title } : current))
                  }}
                  onLevelSaved={(id, level) => {
                    void updateUserScore(id, { level }).then(() => listUserScores().then(setSavedScores))
                    setPiece((current) => (current?.id === `saved:${id}` ? { ...current, level: level || '我的曲谱' } : current))
                  }}
                  onTagSaved={(id, tag) => {
                    void updateUserScore(id, { tag }).then(() => listUserScores().then(setSavedScores))
                    setPiece((current) => (current?.id === `saved:${id}` ? { ...current, composer: tag || '我的曲谱' } : current))
                  }}
                  onDeleteSaved={(id) => {
                    void deleteUserScore(id).then(() => listUserScores().then(setSavedScores))
                    setPiece((current) => (current?.id === `saved:${id}` ? null : current))
                  }}
                  onRefreshSaved={() => {
                    void listUserScores().then(setSavedScores)
                  }}
                  onOpenFile={() => fileRef.current?.click()}
                  onCollapse={piece ? collapsePicker : undefined}
                  searchRef={searchRef}
                />
              </aside>
            )}
            {piece && (
              <div className="practice-main">
                <header className="now-playing">
                  <h2>{nowPlayingLine(piece)}</h2>
                  <button type="button" className="button ghost" onClick={pickerOpen ? collapsePicker : openPicker} aria-pressed={pickerOpen}>
                    {pickerOpen ? '收起曲库' : '曲库'}
                  </button>
                </header>
                <div className="toolbar" role="toolbar" aria-label="练习">
                  <div className="toolbar-group">
                    <IconButton label="上一个音" onClick={() => stepNote(-1)}><Glyph d="M10 3 L5 8 L10 13" /></IconButton>
                    <IconButton label="下一个音" onClick={() => stepNote(1)}><Glyph d="M6 3 L11 8 L6 13" /></IconButton>
                    <IconButton label="上一小节" onClick={() => stepMeasure(-1)}><Glyph d="M3 3 V13 M6 4 L11 8 L6 12" /></IconButton>
                    <IconButton label="下一小节" onClick={() => stepMeasure(1)}><Glyph d="M13 3 V13 M10 4 L5 8 L10 12" /></IconButton>
                    <IconButton label="回到开头" onClick={() => {
                      const first = firstOnsetInMeasure(groups, rangeStart) ?? groups[0]
                      if (!first) return
                      setCursorBeat(first.beat)
                      jumpTo(first.beat)
                    }}><Glyph d="M4 3 V13 M6 4 L12 8 L6 12 Z" /></IconButton>
                    {(mode === 'wait' || mode === 'free') && (
                      <IconButton label="退一音" disabled={practice.status !== 'playing'} onClick={practice.stepBack}><Glyph d="M11 3 L5 8 L11 13 M5 3 V13" /></IconButton>
                    )}
                  </div>
                  <span className="toolbar-sep" aria-hidden="true" />
                  <label className="field start-measure" title="播放和练习都从这一小节开始">
                    <span>起点</span>
                    <input
                      type="number"
                      min={firstMeasure}
                      max={lastMeasure}
                      value={measureAtCursor(groups, cursorBeat)}
                      onChange={(event) => {
                        const typed = Number(event.target.value)
                        if (event.target.value === '' || Number.isNaN(typed)) return
                        const measure = Math.max(firstMeasure, Math.min(lastMeasure, Math.round(typed)))
                        const target = firstOnsetInMeasure(groups, measure)
                        if (!target) return
                        setCursorBeat(target.beat)
                        setRangeStart(target.measure)
                        jumpTo(target.beat)
                      }}
                    />
                  </label>
                  <Controls
                    embedded
                    bpm={bpm}
                    hands={hands}
                    mode={mode}
                    loop={loop}
                    grow={grow}
                    status={practice.status}
                    canStart={canStart}
                    onBpm={setBpm}
                    onHands={setHands}
                    onMode={setMode}
                    onLoop={setLoop}
                    onStart={() => {
                      void import('../audio/engine').then((engine) => engine.stopDemo())
                      void practice.start()
                    }}
                    onStop={practice.stop}
                  />
                  {loopChip}
                  {loop && (
                    <>
                      <button
                        type="button"
                        className={grow ? 'button loop is-on' : 'button ghost'}
                        aria-pressed={grow}
                        title="干净一遍后自动往后接一句"
                        onClick={() => setGrow((value) => !value)}
                      >
                        接句
                      </button>
                      <button
                        type="button"
                        className={ramp ? 'button loop is-on' : 'button ghost'}
                        aria-pressed={ramp}
                        title="干净一遍后速度 +4 BPM"
                        onClick={() => setRamp((value) => !value)}
                      >
                        提速
                      </button>
                    </>
                  )}
                  <span className="toolbar-sep" aria-hidden="true" />
                  <ListenBar
                    toolbar
                    ref={listenRef}
                    pieceId={piece.id}
                    menuHost={menuHost}
                    notes={listenNotes}
                    loop={loop}
                    startBeat={cursorBeat}
                    rangeStart={cursorBeat}
                    rangeEnd={endBeat}
                    bpm={bpm}
                    onBpm={setBpm}
                    expression={expression}
                    disabled={practice.status === 'playing' || practice.status === 'countin'}
                    showKeyboard={false}
                    onSounding={setListenHands}
                    onBeat={(beat) => {
                      demoRef.current = { pieceId: piece.id, at: Date.now() }
                      setCursorBeat(beat)
                      scoreRef.current?.setBeat(beat)
                    }}
                    onPractice={() => void practice.start()}
                    onNext={() => {
                      if (!piece) return
                      // Continuous play drives this, not the player: the piece that
                      // arrives should be heard from its beginning.
                      autoAdvance.current = true
                      if (piece.id.startsWith('saved:')) {
                        const index = savedScores.findIndex((score) => `saved:${score.id}` === piece.id)
                        const next = savedScores[index + 1] ?? savedScores[0]
                        if (next?.id != null && `saved:${next.id}` !== piece.id) void openSavedScore(next.id)
                        else autoAdvance.current = false
                        return
                      }
                      const shelf = filterCatalog(catalog, query)
                      const index = shelf.findIndex((item) => item.id === piece.id)
                      const next = shelf[index + 1] ?? shelf[0]
                      if (next && next.id !== piece.id) void openCatalogPiece(next, false)
                      else autoAdvance.current = false
                    }}
                  />
                  <button type="button" className="button ghost" title="只留乐谱和下一个音（Esc 回来）" onClick={() => setFocusMode(true)}>专注</button>
                  {practice.summary && !reportOpen && (
                    <button type="button" className="button ghost" onClick={() => setReportOpen(true)}>成绩</button>
                  )}
                  <details className="more-menu">
                    <summary className="button ghost">更多</summary>
                    <div className="more-panel">
                      <div className="toolbar-group">
                        <label className="field" title="练习和循环到这一小节为止，起点在工具栏">终点
                          <input type="number" min={rangeStart} max={lastMeasure} value={rangeEnd} onChange={(event) => {
                            const measure = Math.max(rangeStart, Math.min(lastMeasure, Number(event.target.value) || rangeStart))
                            setRangeEnd(measure)
                            const onset = lastOnsetInMeasure(groups, measure)
                            if (onset) setEndBeat(onset.beat)
                          }} />
                        </label>
                        <label className="field">循环遍数
                          <input type="number" min={0} max={20} value={loopLimit} onChange={(event) => setLoopLimit(Math.max(0, Number(event.target.value) || 0))} />
                        </label>
                      </div>
                      <label className="check"><input type="checkbox" checked={grow} onChange={(event) => setGrow(event.target.checked)} />干净一遍后往后接一句</label>
                      <label className="check"><input type="checkbox" checked={ramp} onChange={(event) => setRamp(event.target.checked)} />干净一遍后速度 +4</label>
                      <label className="check">
                        <input type="checkbox" checked={honorMarks} onChange={(event) => setHonorMarks(event.target.checked)} />
                        认谱上的装饰音和颤音
                      </label>
                      {mode === 'rhythm' && (
                        <div className="listen-menu-host">
                          <span className="segmented-label">节拍器</span>
                          <div className="segmented" role="group" aria-label="节拍器细分">
                            {METRONOME_MODES.map((item) => (
                              <button key={item.id} type="button" aria-pressed={metroMode === item.id} onClick={() => setMetroMode(item.id)}>
                                {item.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {mode === 'wait' && (
                        <label className="check">
                          <input type="checkbox" checked={resetOnError} onChange={(event) => setResetOnError(event.target.checked)} />
                          弹错就回到这一小节开头
                        </label>
                      )}
                      {mode === 'wait' && (
                        <label className="check">
                          <input type="checkbox" checked={stallHints} onChange={(event) => setStallHints(event.target.checked)} />
                          卡住时在谱上标出音名
                        </label>
                      )}
                      <p className="device-note">空格开始或停止，专注时按 Esc 显示工具。点音符就从那个音重来。方向键换音，Alt+方向键换小节。按住 Shift 再点，选到那个音。循环遍数 0 表示一直循环。播放中也可以点谱上的音或小节，音乐会从那里接着放。</p>
                      <div className="listen-menu-host">
                        <span className="segmented-label">播放</span>
                        <div className="segmented" role="group" aria-label="播放哪只手">
                          {([
                            ['both', '双手'],
                            ['L', '左手'],
                            ['R', '右手'],
                            ['other', '另一只手'],
                          ] as const).map(([id, label]) => (
                            <button key={id} type="button" aria-pressed={listenVoice === id} onClick={() => setListenVoice(id)}>
                              {label}
                            </button>
                          ))}
                        </div>
                        <div ref={setMenuHost} />
                      </div>
                    </div>
                  </details>
                </div>
                <FeedbackStrip
                  status={practice.status}
                  modeLabel={mode === 'wait' ? '等我' : mode === 'free' ? '自由拍' : '跟拍'}
                  liveBpm={practice.liveBpm}
                  last={practice.last}
                  recent={practice.judgements.slice(-8)}
                  current={practice.status === 'idle' ? hintNotes : practice.current}
                  hits={hits}
                  wrongs={wrongs}
                  misses={misses}
                  extras={extras}
                  stoppedAt={stoppedAt}
                  hint={mode === 'rhythm' ? '按空格或开始，先数一小节，再跟着节拍器弹。' : '直接弹这个音就开始，不用点按钮。'}
                />
                {practice.summary && reportOpen && (
                  <SummaryPanel
                    summary={reportSummary ?? practice.summary}
                    passes={practice.passes}
                    history={practice.history}
                    saved={practice.judgements.length > 0}
                    rewindsOnError={mode === 'wait' && resetOnError}
                    collapsed={reportCollapsed}
                    onToggleCollapsed={() => setReportCollapsed((value) => !value)}
                    onClose={() => {
                      if (replaying) stopTakeReplay()
                      setReportOpen(false)
                    }}
                    canReplay={Boolean(practice.lastTake)}
                    replaying={replaying}
                    replayingMeasure={replayingMeasure}
                    onReplay={() => void toggleTakeReplay()}
                    onReplayMeasure={(measure, range) => void replayMeasure(measure, range)}
                    onDemoMeasure={demoMeasure}
                    onApplyDrill={applyDrill}
                    onUseTempo={(nextBpm) => {
                      setBpm(nextBpm)
                      setMode('rhythm')
                      setReportOpen(false)
                    }}
                    onJump={(measure) => {
                      const target = firstOnsetInMeasure(groups, measure)
                      if (!target) return
                      setCursorBeat(target.beat)
                      setRangeStart(target.measure)
                      if (target.beat > endBeat) setEndBeat(Math.max(endBeat, target.beat))
                      if (runningNow) void practice.seek({ startBeat: target.beat, endBeat: Math.max(endBeat, target.beat) })
                    }}
                    onPracticeAround={practiceAround}
                  >
                    <BarStrip
                      measures={pieceMeasures}
                      progress={barProgress}
                      tones={barTones}
                      origin={phraseOrigin}
                      range={{ start: rangeStart, end: rangeEnd }}
                      onPick={pickBars}
                    />
                  </SummaryPanel>
                )}
                <section className="score-frame" aria-label="乐谱">
                  {scoreState === 'loading' && <p className="score-status">正在打开乐谱…</p>}
                  {(scoreMessage || parsed.error || fileError) && (
                    <p className="score-status error">{scoreMessage || parsed.error || fileError}</p>
                  )}
                  {active.length === 0 && notes.length > 0 && (
                    <p className="score-status">这只手在谱上没有音。换一只手再练。</p>
                  )}
                  <div className="score-meta">
                    <span>{piece.titleZh?.trim() || piece.title}</span>
                      <span>
                      右手 {counts.R} · 左手 {counts.L}
                    </span>
                    {practice.status === 'idle' && practice.previous && (
                      <span>上次命中 {Math.round(practice.previous.hitRate * 100)}%</span>
                    )}
                    <div className="score-zoom" role="group" aria-label="乐谱缩放">
                      <IconButton label="缩小" onClick={() => setScoreZoom((value) => Math.max(0.6, Math.round((value - 0.1) * 10) / 10))}><Glyph d="M3 8 H13" /></IconButton>
                      <button type="button" className="button ghost" onClick={() => setScoreZoom(1)}>适合宽度</button>
                      <IconButton label="放大" onClick={() => setScoreZoom((value) => Math.min(2.2, Math.round((value + 0.1) * 10) / 10))}><Glyph d="M8 3 V13 M3 8 H13" /></IconButton>
                      <button
                        type="button"
                        className={annotateMode ? 'button primary' : 'button ghost'}
                        aria-pressed={annotateMode}
                        disabled={runningNow}
                        title="在乐谱上标自定义指法或写小节便签"
                        onClick={() => {
                          setAnnotateMode((on) => {
                            if (on) {
                              setAnnotateNote(null)
                              setAnnotateMeasure(null)
                            }
                            return !on
                          })
                        }}
                      >
                        {annotateMode ? '完成标注' : annotationCount(annotations) > 0 ? `标注 (${annotationCount(annotations)})` : '标注'}
                      </button>
                      <button
                        type="button"
                        className="button ghost"
                        disabled={pdfProgress !== null}
                        title="导出 A4 矢量乐谱 PDF（内嵌 MusicXML，可无损重新导入）"
                        onClick={() => {
                          if (pdfProgress !== null) return
                          setScoreMessage(null)
                          setPdfProgress(0)
                          void printScore(piece.xml, piece.titleZh?.trim() || piece.title, (fraction) => setPdfProgress(fraction))
                            .catch(() => setScoreMessage('导出 PDF 失败。'))
                            .finally(() => setPdfProgress(null))
                        }}
                      >
                        {pdfProgress === null ? '导出 PDF' : pdfProgress > 0 ? `导出中 ${Math.round(pdfProgress * 100)}%` : '导出中…'}
                      </button>
                    </div>
                  </div>
                  {annotateMode && (
                    <div className="annotate-bar" role="region" aria-label="乐谱铅笔标注">
                      {annotateNote ? (
                        <div className="annotate-group">
                          <span className="annotate-label">
                            指法 · 第 {annotateNote.measure} 小节 {noteName(annotateNote.pitch)}（{annotateNote.hand === 'R' ? '右手' : '左手'}）
                          </span>
                          <div className="segmented" role="group" aria-label="指法数字">
                            {[1, 2, 3, 4, 5].map((finger) => (
                              <button
                                key={finger}
                                type="button"
                                aria-pressed={annotations.fingerings[annotateNote.id] === finger}
                                onClick={() => updateAnnotations(setNoteFingering(annotations, annotateNote.id, finger))}
                              >
                                {finger}
                              </button>
                            ))}
                            <button
                              type="button"
                              onClick={() => updateAnnotations(setNoteFingering(annotations, annotateNote.id, null))}
                            >
                              清除
                            </button>
                          </div>
                        </div>
                      ) : (
                        <span className="annotate-hint">点谱上任意音符标指法（键盘 1–5 快捷标），点任意小节写便签。</span>
                      )}
                      {annotateMeasure != null && (
                        <form
                          className="annotate-group"
                          onSubmit={(event) => {
                            event.preventDefault()
                            updateAnnotations(setMeasureNote(annotations, annotateMeasure, noteDraft))
                          }}
                        >
                          <label className="annotate-label">
                            第 {annotateMeasure} 小节便签
                            <input
                              type="text"
                              maxLength={28}
                              placeholder="如：左手先找 A2、波音轻快"
                              value={noteDraft}
                              onChange={(event) => setNoteDraft(event.target.value)}
                            />
                          </label>
                          <button type="submit" className="button ghost">保存</button>
                          {annotations.measureNotes[annotateMeasure] && (
                            <button
                              type="button"
                              className="button ghost"
                              onClick={() => {
                                setNoteDraft('')
                                updateAnnotations(setMeasureNote(annotations, annotateMeasure, ''))
                              }}
                            >
                              清除
                            </button>
                          )}
                        </form>
                      )}
                    </div>
                  )}
                  {!runningNow && (
                    <CoachCard
                      runs={practice.history}
                      measures={pieceMeasures}
                      oneHanded={oneHanded}
                      origin={phraseOrigin}
                      brief={Boolean(practice.summary && reportOpen)}
                      onApply={applyPlan}
                      onPracticeAround={practiceAround}
                    />
                  )}
                  {parsed.score && (
                    <Suspense fallback={<div className="score-skeleton" aria-label="正在打开乐谱" />}>
                      <ScoreView
                        xml={piece.xml}
                        notes={notes}
                        span={{ startBeat: cursorBeat, endBeat }}
                        annotations={annotations}
                        selectedNoteId={annotateMode ? annotateNote?.id ?? null : null}
                        ref={scoreRef}
                        zoom={scoreZoom}
                        layoutKey={focused ? 'focus' : 'page'}
                        onMeasureRange={(start, end, done) => {
                          if (annotateMode) return
                          if (done) pickBars(start, end)
                          else setBars(start, end)
                        }}
                        onNote={(id, shift) => {
                          // A grace strike is clicked through its own small notehead, so fall back
                          // to the written note it decorates.
                          const note =
                            notes.find((item) => item.id === id) ??
                            notes.find((item) => item.id === (id.split('~')[0] ?? id))
                          if (!note) return
                          if (annotateMode) {
                            setAnnotateNote({ id: note.id, pitch: note.pitch, measure: note.measure, hand: note.hand })
                            setAnnotateMeasure(note.measure)
                            setNoteDraft(annotations.measureNotes[note.measure] ?? '')
                            return
                          }
                          if (shift) {
                            const low = Math.min(cursorBeat, note.beat)
                            const high = Math.max(cursorBeat, note.beat)
                            setCursorBeat(low)
                            setEndBeat(high)
                            const from = active.find((item) => Math.abs(item.beat - low) < 1e-3)
                            const to = [...active].reverse().find((item) => Math.abs(item.beat - high) < 1e-3)
                            if (from) setRangeStart(from.measure)
                            if (to) setRangeEnd(to.measure)
                            return
                          }
                          setCursorBeat(note.beat)
                          setRangeStart(note.measure)
                          const nextEnd = Math.max(endBeat, note.beat)
                          if (note.beat > endBeat) setEndBeat(nextEnd)
                          jumpTo(note.beat, nextEnd)
                        }}
                        onMeasure={(measure, shift) => {
                          if (annotateMode) {
                            setAnnotateMeasure(measure)
                            setNoteDraft(annotations.measureNotes[measure] ?? '')
                            return
                          }
                          const target = shift ? lastOnsetInMeasure(groups, measure) : firstOnsetInMeasure(groups, measure)
                          if (!target) return
                          if (shift) {
                            const low = Math.min(cursorBeat, target.beat)
                            const high = Math.max(cursorBeat, target.beat)
                            setCursorBeat(low)
                            setEndBeat(high)
                            setRangeStart((start) => Math.min(start, measure))
                            setRangeEnd((end) => Math.max(end, measure))
                            return
                          }
                          setCursorBeat(target.beat)
                          setRangeStart(target.measure)
                          const nextEnd = Math.max(endBeat, target.beat)
                          if (target.beat > endBeat) setEndBeat(nextEnd)
                          jumpTo(target.beat, nextEnd)
                        }}
                        onReady={(info) => {
                          setMapInfo({ matched: info.matched, total: info.total })
                          setUndrawnIds(info.undrawnIds)
                          setScoreState('ready')
                        }}
                        onError={(message) => {
                          setScoreMessage(message)
                          setScoreState('error')
                        }}
                      />
                    </Suspense>
                  )}
                  {scoreState === 'ready' && mapInfo.total > 0 && mapInfo.matched < mapInfo.total && (
                    <p className="score-status warn">
                      有 {mapInfo.total - mapInfo.matched} 个音没法在谱上标颜色，但仍然计分。
                    </p>
                  )}
                  {practice.countBeat != null && (
                    <div className="count-in" role="status" aria-label={`预备 ${practice.countBeat}`}>
                      {practice.countBeat}
                    </div>
                  )}
                </section>
                <section className={keyboardOpen ? 'keyboard-panel is-open' : 'keyboard-panel is-collapsed'} aria-label="钢琴键盘">
                  <button
                    type="button"
                    className="keyboard-strip"
                    aria-expanded={keyboardOpen}
                    onClick={() => setKeyboardOpen((open) => !open)}
                  >
                    {keyboardOpen ? '收起键盘' : '键盘'}
                    <span className="key-legend"><i className="swatch is-r" />右手 <i className="swatch is-l" />左手 <i className="swatch is-now" />当前音 <i className="swatch is-next" />下一音</span>
                  </button>
                  {keyboardOpen && (
                    <Keyboard
                      low={bounds.low}
                      high={bounds.high}
                      pressed={replaying ? new Set(replayPitches) : practice.pressed}
                      flashes={practice.flashes}
                      targets={targetNotes.map((note) => note.pitch)}
                      hints={hintNotes.map((note) => note.pitch)}
                      hands={listenHands}
                      onEvent={practice.handleInput}
                    />
                  )}
                </section>
                <div className="focus-dock">
                  <button
                    type="button"
                    className="button primary"
                    onClick={() => {
                      if (practice.status === 'playing' || practice.status === 'countin') practice.stop()
                      else void practice.start()
                    }}
                  >
                    {practice.status === 'playing' || practice.status === 'countin' ? '停止' : '开始'}
                  </button>
                  {loopChip}
                  {/* Switching hands takes effect mid-run, so focus keeps it at hand. */}
                  <div className="segmented" role="group" aria-label="哪只手">
                    {([['L', '左手'], ['R', '右手'], ['both', '双手']] as const).map(([id, label]) => (
                      <button key={id} type="button" aria-pressed={hands === id} onClick={() => setHands(id)}>{label}</button>
                    ))}
                  </div>
                  <button type="button" className="button ghost" onClick={() => setKeyboardOpen((open) => !open)}>{keyboardOpen ? '收起键盘' : '键盘'}</button>
                  <button type="button" className="button ghost" title="显示速度、手、模式和曲库（Esc）" onClick={() => setFocusMode(false)}>显示工具</button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {tab === 'train' && (
        <div className="tab-panel">
          <Suspense fallback={<p className="panel">正在打开训练…</p>}>
            <TrainTab
          active={tab === 'train'}
          keyboardEnabled={keyboardEnabled}
          latencyOffsetMs={latencyOffsetMs}
          piece={trainPiece}
          onSaved={() => {
            void listTrainRuns().then(setTrainRuns)
          }}
          onCheckpoint={(id) => {
            const entry = catalog.find((item) => item.id === id)
            if (entry) void openCatalogPiece(entry)
          }}
          inputRef={trainInput}
          continuous={continuous}
          onContinuous={setContinuous}
        />
          </Suspense>
        </div>
      )}

      {tab === 'game' && (
        <div className="tab-panel">
          <Suspense fallback={<p className="panel">正在打开游戏…</p>}>
            <GameTab
              active={tab === 'game'}
              keyboardEnabled={keyboardEnabled}
              latencyOffsetMs={latencyOffsetMs}
              piece={
                piece
                  ? {
                      id: piece.id,
                      title: piece.titleZh?.trim() || piece.title,
                      xml: piece.xml,
                      notes,
                      time: parsed.score?.timeSignature ?? { beats: 4, beatType: 4 },
                      bpm: parsed.score?.tempos.find((mark) => !mark.implied)?.bpm ?? null,
                      expression,
                    }
                  : null
              }
              catalog={catalog}
              onPick={(entry) => openCatalogPiece(entry)}
              inputRef={gameInput}
              silent={sound.muted || sound.piano === 0}
            />
          </Suspense>
        </div>
      )}

      {omrMounted && (
        <div className={tab === 'omr' ? 'tab-panel' : 'tab-panel is-stashed'}>
          <Suspense fallback={<p className="panel">正在打开识谱…</p>}>
            <OmrTab
              onPractice={useOmrPiece}
              onSaved={() => {
                void listUserScores().then(setSavedScores)
              }}
            />
          </Suspense>
        </div>
      )}

      <div className={tab === 'history' ? 'tab-panel' : 'tab-panel is-stashed'}>
        <HistoryPanel runs={runs} trainRuns={trainRuns} canOpen={canReopen} onOpen={reopenPiece} />
      </div>

      <div className={tab === 'settings' ? 'tab-panel' : 'tab-panel is-stashed'}>
        <section className="panel settings">
          <h2>设置</h2>
          <h3>键盘与 MIDI</h3>
          <DevicePicker
            supported={midiSupported()}
            enabled={midiOn}
            busy={midiBusy}
            inputs={inputs}
            inputId={inputId}
            error={midiError}
            onEnable={() => void onEnableMidi()}
            onRescan={() => void onRescanMidi()}
            onSelect={setInputId}
            last={lastMidi}
          />
          <label className="check">
            <input
              type="checkbox"
              checked={keyboardEnabled}
              onChange={(event) => setKeyboardEnabled(event.target.checked)}
            />
            电脑键盘也能弹音
          </label>
          <h3>延迟校准</h3>
          <LatencyCalibrator value={latencyOffsetMs} onChange={setLatencyOffsetMs} bind={bindCalibrator} />
          <details className="settings-more">
            <summary>手动输入偏移</summary>
          <label className="field latency">
            <span>延迟校准 {latencyOffsetMs} 毫秒</span>
            <input
              type="number"
              min={-200}
              max={300}
              step={5}
              value={latencyOffsetMs}
              onChange={(event) => setLatencyOffsetMs(Number(event.target.value) || 0)}
            />
          </label>
          <p>
            如果琴键的音比你弹下去的时刻晚到，就把这个数调高，直到准时的音落在节奏尺的中间。这个数值会从 MIDI 时间里减掉，再和乐谱比较。下次按开始时生效。
          </p>
          </details>
          <h3>声音</h3>
          <p className="device-note">钢琴音色在第一次播放时才下载，存在本站，不会去外站取。换音色时，新的下载好之前仍用旧的。键盘如果自己会响，监听保持关闭。</p>
          <label className="check">
            <input
              type="checkbox"
              checked={sound.muted}
              onChange={(event) => {
                const muted = event.target.checked
                setSound((current) => ({ ...current, muted }))
                setAudioPrefs({ muted })
              }}
            />
            静音
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={sound.monitor}
              onChange={(event) => {
                const monitor = event.target.checked
                setSound((current) => ({ ...current, monitor }))
                setAudioPrefs({ monitor })
              }}
            />
            监听 MIDI 键盘（默认关）
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={sound.accompany}
              onChange={(event) => {
                const accompany = event.target.checked
                setSound((current) => ({ ...current, accompany }))
                setAudioPrefs({ accompany })
              }}
            />
            节奏练习时播放另一只手
          </label>
          <label className="check" title="谱上没有踏板记号时，播放每小节换一次踏板：弹下第一个音后再踩，下一小节第一个音时换。">
            <input
              type="checkbox"
              checked={sound.autoPedal}
              onChange={(event) => {
                const autoPedal = event.target.checked
                setSound((current) => ({ ...current, autoPedal }))
              }}
            />
            谱上没写踏板时自动踩踏板（每小节换一次）
          </label>
          <label className="field latency">
            <span>钢琴音色</span>
            <select
              value={sound.pianoSet}
              onChange={(event) => {
                const pianoSet = event.target.value as PianoSetId
                setSound((current) => ({ ...current, pianoSet }))
                setAudioPrefs({ pianoSet })
              }}
            >
              <option value="light">精简（约 3 MB，加载快，手机也能用）</option>
              <option value="full">高品质（约 8 MB，力度层多一倍、余音更长，适合电脑）</option>
            </select>
          </label>
          <label className="field latency">
            <span>钢琴音量 {Math.round(sound.piano * 100)}</span>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(sound.piano * 100)}
              onChange={(event) => {
                const piano = Number(event.target.value) / 100
                setSound((current) => ({ ...current, piano }))
                setAudioPrefs({ piano })
              }}
            />
          </label>
          <label className="field latency">
            <span>节拍器音量 {Math.round(sound.metro * 100)}</span>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(sound.metro * 100)}
              onChange={(event) => {
                const metro = Number(event.target.value) / 100
                setSound((current) => ({ ...current, metro }))
                setAudioPrefs({ metro })
              }}
            />
          </label>
          <h3>练习数据</h3>
          <label className="field latency">
            <span>你的名字（可不填）</span>
            <input
              type="text"
              maxLength={40}
              defaultValue={playerName()}
              placeholder="比如：小明"
              onChange={(event) => setPlayerName(event.target.value)}
            />
          </label>
          <p className="device-note">每弹完一遍曲子或一道训练题，按键、踏板和判定结果会上传到本站服务器，只用来改进判定和练习建议。不收集其他个人信息。填了名字，方便区分是谁弹的。</p>
          <details className="settings-more">
            <summary>电脑键盘对应哪些音</summary>
          <div className="key-map">
            {KEY_BINDINGS.filter((binding) => /^[A-Z]$/.test(binding.label)).map((binding) => (
              <span key={binding.code}>
                <kbd>{binding.label}</kbd> {noteName(binding.pitch)}
              </span>
            ))}
          </div>
          <p>Q 这一排从 C4 起。Z 这一排从 C3 起。两排之间是黑键。</p>
          </details>
          <details className="settings-more about">
            <summary>关于 / 版权</summary>
            <p>曲库里的谱可以打开来练。反复记号不会按反复展开，倚音不计入对错。</p>
            <ul>
              <li>
                <a href="https://github.com/pepperhorn/opensongs-json">opensongs-json</a>：CC0-1.0。L1 单手旋律，包括带中文曲名的民歌。
              </li>
              <li>
                <a href="https://noctavepiano.com/en/free-library/">Noctave 免费库</a>与
                <a href="https://noctavepiano.com/en/sheet-music/">曲目页</a>：多数为 CC0-1.0 或 PDM-1.0，个别页面为 CC BY。以每首卡片上的许可和署名为准。
              </li>
              <li>
                <a href="https://www.mutopiaproject.org/">Mutopia Project</a>：公有领域或 CC。这里用的三首是从 MIDI 转成的 MusicXML。
              </li>
              <li>
                <a href="https://vivace-music.org/">Vivace Music</a> 与 <a href="https://github.com/pnlong/PDMX">PDMX</a> 语料库：古典曲目为 CC0、公有领域标记或 CC BY 4.0。流行、动漫和游戏曲目的编配标注 CC0 或公有领域标记，但作曲仍受版权保护。
              </li>
            </ul>
            <p>带 CC BY 的曲子会在卡片上写出「署名」。没有署名要求的曲子仍列出出处，方便核对。</p>
          </details>
        </section>
      </div>
    </div>
  )
}

function HistoryPanel({ runs, trainRuns, canOpen, onOpen }: { runs: RunRecord[]; trainRuns: TrainRunRecord[]; canOpen: (pieceId: string) => boolean; onOpen: (pieceId: string) => void }) {
  if (runs.length === 0 && trainRuns.length === 0) {
    return (
      <section className="panel">
        <h2>记录</h2>
        <p>还没有记录。在「练习」里弹完或停下一首，或在「训练」里练完一条，成绩就会出现在这里。只存在这个浏览器里。</p>
      </section>
    )
  }
  return (
    <section className="panel">
      <h2>记录</h2>
      {trainRuns.length > 0 && <TrainHistory runs={trainRuns} />}
      {runs.length > 0 && (
        <table className="runs">
          <caption>每天练习（凌晨 4 点前算前一天）</caption>
          <thead>
            <tr>
              <th>日期</th>
              <th>遍数</th>
              <th>曲子</th>
              <th>平均命中</th>
              <th>最好</th>
            </tr>
          </thead>
          <tbody>
            {dailyTotals(runs).map((day) => (
              <tr key={day.day}>
                <td>{day.date}</td>
                <td>{day.takes}</td>
                <td>{day.pieces}</td>
                <td>{Math.round(day.mean * 100)}%</td>
                <td>{Math.round(day.best * 100)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {runs.length > 0 && (
        <table className="runs">
          <thead>
            <tr>
              <th>时间</th>
              <th>曲子</th>
              <th>方式</th>
              <th>速度 · 手 · 小节</th>
              <th>命中率</th>
              <th>节奏</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => (
              <tr key={run.id ?? run.createdAt}>
                <td>{new Date(run.createdAt).toLocaleString()}</td>
                <td>{run.title || run.pieceId}</td>
                <td>{run.mode === 'wait' ? '等我' : run.mode === 'free' ? '自由拍' : run.mode === 'rhythm' ? '跟拍' : run.mode}</td>
                <td>{runSetup(run)}</td>
                <td>{Math.round(run.hitRate * 100)}%</td>
                <td>{runTiming(run)}</td>
                <td>{canOpen(run.pieceId) && <button type="button" className="button ghost" onClick={() => onOpen(run.pieceId)}>再练</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

/** Timing summary cell for saved runs across rhythm and free-tempo modes. */
function runTiming(run: RunRecord): string {
  if (run.mode === 'free') {
    const parts = [
      run.fluency == null ? null : `连贯 ${Math.round(run.fluency * 100)}%`,
      run.stability == null ? null : `稳定 ${Math.round(run.stability * 100)}%`,
    ].filter(Boolean)
    return parts.length === 0 ? '—' : parts.join(' · ')
  }
  return run.meanOffsetMs == null ? '—' : `${Math.round(run.meanOffsetMs)} ms`
}

/** Tempo, hand and bars of a saved run. Older runs did not record them and show a dash. */
function runSetup(run: RunRecord): string {
  const parts = [
    run.bpm == null ? null : run.mode === 'free' ? `约 ${run.bpm} BPM` : `${run.bpm}`,
    run.hands == null ? null : run.hands === 'both' ? '双手' : run.hands === 'R' ? '右手' : '左手',
    run.measures == null ? null : run.measures.start === run.measures.end ? `第 ${run.measures.start} 小节` : `${run.measures.start}–${run.measures.end} 小节`,
  ].filter(Boolean)
  return parts.length === 0 ? '—' : parts.join(' · ')
}

function pieceFromSaved(saved: SavedScore): LoadedPiece {
  return {
    id: `saved:${saved.id}`,
    title: saved.title,
    titleZh: null,
    composer: saved.tag?.trim() || '我的曲谱',
    level: saved.level || '我的曲谱',
    xml: saved.xml,
  }
}

function recentPieces(catalog: CatalogPiece[], runs: RunRecord[]): CatalogPiece[] {
  const seen = new Set<string>()
  const found: CatalogPiece[] = []
  for (const run of runs) {
    if (seen.has(run.pieceId)) continue
    const piece = catalog.find((item) => item.id === run.pieceId)
    if (!piece) continue
    seen.add(piece.id)
    found.push(piece)
    if (found.length === 8) break
  }
  return found
}

function countHands(notes: ScoreNote[]): { L: number; R: number } {
  return {
    L: notes.filter((note) => note.hand === 'L').length,
    R: notes.filter((note) => note.hand === 'R').length,
  }
}

/** The measure containing the current cursor, from the sorted onset list. */
function measureAtCursor(groups: readonly Onset[], beat: number): number {
  let measure = groups[0]?.measure ?? 1
  for (const group of groups) if (group.beat <= beat + 1e-3) measure = group.measure
  return measure
}
