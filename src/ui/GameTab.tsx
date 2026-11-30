import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { HIT_STYLES, NOTE_STYLES, type HitStyleId, type NoteStyleId } from '../game/skins'
import { GRADE_LABEL, gradeOf, tally, type Grade } from '../game/tally'
import type { PlayedEvent, ScoreNote } from '../judge/types'
import { pitchForCode } from '../midi/keyboardMap'
import { compilePerformance, type Expression } from '../audio/performance'
import { MUSIC_MODES, songNotes, type MusicMode } from '../game/music'
import { laneBounds, laneChart, laneForCode, laneLabel } from '../game/lanes'
import { selectHands, type HandSelection } from '../modes/hands'
import { isPopular, pieceTitle, rankSearch, type CatalogPiece } from '../score/catalog'
import { quarterBeatsPerMeasure, type TimeSignature } from '../score/parseMusicXml'
import { toScoreTimeMs } from '../transport/clock'
import { transportSeconds } from '../transport/metronome'
import { timingForExercise } from '../train/timing'
import { scoreColor } from './format'
import { GameStage, type StageHandle } from './GameStage'
import { Keyboard, keyboardBounds } from './Keyboard'
import type { ScoreHandle } from './ScoreView'
import { useDrill } from './useDrill'

const ScoreView = lazy(() => import('./ScoreView').then((mod) => ({ default: mod.ScoreView })))

interface GamePrefs {
  noteStyle: NoteStyleId
  hitStyle: HitStyleId
  hands: HandSelection
  speed: number
  level: number
  metronome: boolean
  /** One line of the printed score above the stage, sliding along with the music. */
  sheet: boolean
  /** Play the keys the player strikes on the sampled piano. */
  keys: boolean
  /** What the game plays by itself: the whole song, the other hand, or nothing. */
  music: MusicMode
  /** Play on four computer keys per hand instead of the piano. */
  lanes: boolean
}

const DEFAULT_PREFS: GamePrefs = { noteStyle: 'neon', hitStyle: 'sparks', hands: 'R', speed: 0.8, level: 1, metronome: true, sheet: true, keys: true, music: 'full', lanes: false }
const PREFS_KEY = 'game-prefs'
const BEST_KEY = 'game-best'

function loadPrefs(): GamePrefs {
  try {
    const saved = { ...DEFAULT_PREFS, ...(JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<GamePrefs>) }
    // A style that was renamed or removed falls back to the default.
    if (!(saved.noteStyle in NOTE_STYLES)) saved.noteStyle = DEFAULT_PREFS.noteStyle
    if (!(saved.hitStyle in HIT_STYLES)) saved.hitStyle = DEFAULT_PREFS.hitStyle
    if (!MUSIC_MODES.includes(saved.music)) saved.music = DEFAULT_PREFS.music
    // Older saves kept a line count here.
    saved.sheet = Boolean(saved.sheet)
    return saved
  } catch {
    return DEFAULT_PREFS
  }
}

function loadBest(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(BEST_KEY) ?? '{}') as Record<string, number>
  } catch {
    return {}
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
}

/** Sound one key on the sampled piano. 游戏 owns key sound on its tab, MIDI included. */
function sound(event: PlayedEvent) {
  void import('../audio/engine').then((engine) => engine.monitorNote(event.pitch, event.velocity, event.type === 'on'))
}

/** Start loading the piano samples. It has to come from a click or a key, as the browser only lets audio start then. */
function preloadPiano() {
  void import('../audio/engine').then((engine) => engine.ensurePiano())
}

function flashOf(grade: Grade): 'hit' | 'wrong' | 'miss' {
  return grade === 'miss' || grade === 'wrong' ? grade : 'hit'
}

const HANDS: { id: HandSelection; zh: string }[] = [
  { id: 'R', zh: '右手' },
  { id: 'L', zh: '左手' },
  { id: 'both', zh: '双手' },
]
const SPEEDS = [0.6, 0.8, 1, 1.2]
const LEVELS = [
  { level: 1, zh: '宽松' },
  { level: 5, zh: '标准' },
  { level: 10, zh: '严格' },
]

interface GameTabProps {
  active: boolean
  keyboardEnabled: boolean
  latencyOffsetMs: number
  piece: { id: string; title: string; xml: string; notes: ScoreNote[]; time: TimeSignature; bpm: number | null; expression?: Expression } | null
  catalog: CatalogPiece[]
  onPick: (entry: CatalogPiece) => Promise<void>
  inputRef: { current: (event: PlayedEvent) => void }
  /** Sound is muted, or the piano is at zero, in 设置. */
  silent: boolean
}

/** 游戏: notes fall onto the keyboard, and each strike is graded with a combo and a score. */
export function GameTab({ active, keyboardEnabled, latencyOffsetMs, piece, catalog, onPick, inputRef, silent }: GameTabProps) {
  const [prefs, setPrefs] = useState(loadPrefs)
  const [best, setBest] = useState(loadBest)
  const [pressed, setPressed] = useState<ReadonlySet<number>>(new Set())
  const [flashes, setFlashes] = useState<Record<number, 'hit' | 'wrong' | 'miss'>>({})
  const [picking, setPicking] = useState(piece == null)
  const [query, setQuery] = useState('')
  const [loadingId, setLoadingId] = useState<string | null>(null)
  const [newBest, setNewBest] = useState(false)
  const stageRef = useRef<StageHandle>(null)
  const sheetRef = useRef<ScoreHandle>(null)
  const songStop = useRef<(() => void) | null>(null)
  const [sheetError, setSheetError] = useState(false)
  /** Measured by the sheet: the height that shows the line being played and the next one. */
  const [sheetHeight, setSheetHeight] = useState(0)

  const update = (patch: Partial<GamePrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch }
      localStorage.setItem(PREFS_KEY, JSON.stringify(next))
      return next
    })
  }

  // The piece object is rebuilt on every render of the shell, but its notes are not.
  // A new note list resets the run, so key the memo on the notes.
  const pieceNotes = piece?.notes
  const pieceExpression = piece?.expression
  const played = useMemo(() => (pieceNotes ? selectHands(pieceNotes, prefs.hands) : []), [pieceNotes, prefs.hands])
  const notes = useMemo(() => (prefs.lanes ? laneChart(played) : played), [played, prefs.lanes])
  /** The written pitch of each note, which a lane hit sounds. */
  const realPitch = useMemo(() => new Map(played.map((note) => [note.id, note.pitch])), [played])
  /** Lane key to the written pitch it is sounding. */
  const laneSound = useRef(new Map<number, number>())
  const byId = useMemo(() => new Map(notes.map((note) => [note.id, note])), [notes])
  const bpm = Math.round(Math.min(200, Math.max(30, (piece?.bpm ?? 100) * prefs.speed)))
  const time = piece?.time ?? { beats: 4, beatType: 4 }
  const countIn = quarterBeatsPerMeasure(time)
  const perfectMs = useMemo(() => timingForExercise(notes, bpm, prefs.level).perfectMs, [notes, bpm, prefs.level])
  const bounds = prefs.lanes ? laneBounds(prefs.hands) : keyboardBounds(piece?.notes ?? [])
  // Keyboard scores are kept apart from piano scores.
  const bestFor = (id: string) => `${id}|${prefs.hands}${prefs.lanes ? '|keys' : ''}`
  const bestKey = piece ? bestFor(piece.id) : ''

  // The run drives the stage and the sheet together. The sheet greys out the hand not being played.
  const run = useMemo<RefObject<ScoreHandle>>(
    () => ({
      current: {
        prepare(_hands, beat) {
          stageRef.current?.prepare('both', beat)
          sheetRef.current?.prepare(prefs.hands, Math.max(0, beat))
        },
        setBeat(beat) {
          stageRef.current?.setBeat(beat)
          sheetRef.current?.setBeat(Math.max(0, beat))
        },
        colorNote(noteId, color) {
          sheetRef.current?.colorNote(noteId, color)
        },
      },
    }),
    [prefs.hands],
  )

  const drill = useDrill({
    active: active && !picking,
    notes,
    bpm,
    timing: 'strict',
    metronome: prefs.metronome,
    latencyOffsetMs,
    time,
    level: prefs.level,
    scoreRef: run,
    match: (played) => played,
    onDone: (_summary, judgements) => {
      const { score } = tally(judgements, perfectMs, notes.length)
      const beaten = score > (best[bestKey] ?? 0)
      setNewBest(beaten)
      if (!beaten) return
      const next = { ...best, [bestKey]: score }
      setBest(next)
      localStorage.setItem(BEST_KEY, JSON.stringify(next))
    },
    onStart: () => {
      songStop.current?.()
      songStop.current = null
      if (!pieceNotes) return
      const song = songNotes(compilePerformance(pieceNotes, pieceExpression), prefs.hands, prefs.music)
      if (song.length === 0) return
      void import('../audio/engine')
        .then((engine) => engine.scheduleAccompaniment(song, bpm, countIn, 0, pieceExpression?.pedals))
        .then((stop) => {
          songStop.current = stop
        })
    },
  })
  const running = drill.status === 'countin' || drill.status === 'playing'

  // Esc stops a run, as the settings and their buttons are hidden while one goes.
  const stop = drill.stop
  useEffect(() => {
    if (!active || !running) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      stop()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, running, stop])

  // A stopped or finished run silences its song.
  useEffect(() => {
    if (running) return
    songStop.current?.()
    songStop.current = null
  }, [running])
  const result = useMemo(() => tally(drill.judgements, perfectMs, notes.length), [drill.judgements, perfectMs, notes.length])

  // Idle shows the opening as it stands when the count-in begins, so starting does not jump.
  const clock = useCallback(() => {
    if (drill.status === 'finished') return null
    if (drill.status === 'idle') return -countIn
    return toScoreTimeMs(transportSeconds() * 1000, countIn, bpm) / (60_000 / bpm)
  }, [drill.status, countIn, bpm])

  useEffect(() => {
    run.current.prepare('both', -countIn)
    setNewBest(false)
    setSheetError(false)
  }, [notes, countIn, run])

  // Every new judgement bursts on the stage and flashes its key.
  const seen = useRef(0)
  useEffect(() => {
    const list = drill.judgements
    if (list.length < seen.current) seen.current = 0
    for (const judgement of list.slice(seen.current)) {
      const grade: Grade | null = gradeOf(judgement, perfectMs)
      if (!grade) continue
      const hand = (judgement.noteId && byId.get(judgement.noteId)?.hand) || 'R'
      stageRef.current?.judged(judgement.noteId, judgement.pitch, hand, grade)
      if (judgement.noteId) sheetRef.current?.colorNote(judgement.noteId, scoreColor(judgement))
      // A lane key has no pitch of its own, so a hit sounds the written note until the key comes up.
      const real = judgement.noteId ? realPitch.get(judgement.noteId) : undefined
      if (prefs.lanes && prefs.keys && real != null && flashOf(grade) === 'hit') {
        laneSound.current.set(judgement.pitch, real)
        sound({ pitch: real, velocity: 96, timeMs: 0, type: 'on' })
      }
      const flash = flashOf(grade)
      setFlashes((prev) => ({ ...prev, [judgement.pitch]: flash }))
      window.setTimeout(() => {
        setFlashes((prev) => {
          if (prev[judgement.pitch] !== flash) return prev
          const next = { ...prev }
          delete next[judgement.pitch]
          return next
        })
      }, 260)
    }
    seen.current = list.length
  }, [drill.judgements, perfectMs, byId, realPitch, prefs.lanes, prefs.keys])

  // MIDI, the computer keyboard and the on-screen keys all come through here.
  inputRef.current = (event) => {
    if (!active) return
    setPressed((prev) => {
      const down = event.type === 'on'
      if (down === prev.has(event.pitch)) return prev
      const next = new Set(prev)
      if (down) next.add(event.pitch)
      else next.delete(event.pitch)
      return next
    })
    stageRef.current?.key(event.pitch, event.type === 'on')
    if (prefs.lanes) {
      const real = laneSound.current.get(event.pitch)
      if (event.type === 'off' && real != null) {
        laneSound.current.delete(event.pitch)
        sound({ ...event, pitch: real })
      }
    } else if (prefs.keys) sound(event)
    drill.push(event)
  }

  useEffect(() => {
    // Keyboard play needs the computer keys even when 设置 has them off for the piano.
    if (!active || (!keyboardEnabled && !prefs.lanes)) return
    const codePitch = prefs.lanes ? laneForCode : pitchForCode
    const held = new Set<string>()
    const down = (event: KeyboardEvent) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return
      const pitch = codePitch(event.code)
      if (pitch == null || held.has(event.code)) return
      held.add(event.code)
      event.preventDefault()
      const played: PlayedEvent = { pitch, velocity: 96, timeMs: performance.now(), type: 'on' }
      inputRef.current(played)
    }
    const up = (event: KeyboardEvent) => {
      if (!held.delete(event.code)) return
      const pitch = codePitch(event.code)
      if (pitch == null) return
      const played: PlayedEvent = { pitch, velocity: 0, timeMs: performance.now(), type: 'off' }
      inputRef.current(played)
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [active, keyboardEnabled, inputRef, prefs.lanes])

  const songs = useMemo(() => {
    const text = query.trim()
    if (text) return { found: rankSearch(catalog, text).slice(0, 80), popular: [], easy: [] }
    return {
      found: [],
      popular: catalog.filter(isPopular),
      easy: catalog.filter((entry) => !isPopular(entry) && entry.level === 'L1'),
    }
  }, [catalog, query])

  const begin = () => {
    if (prefs.keys || prefs.music !== 'off') preloadPiano()
    void drill.start()
  }

  const pick = async (entry: CatalogPiece) => {
    if (prefs.keys || prefs.music !== 'off') preloadPiano()
    setLoadingId(entry.id)
    try {
      await onPick(entry)
    } finally {
      setLoadingId(null)
      setPicking(false)
    }
  }

  const songButton = (entry: CatalogPiece) => (
    <li key={entry.id}>
      <button type="button" className="game-song-row" disabled={loadingId != null} onClick={() => void pick(entry)}>
        <span>{pieceTitle(entry)}</span>
        <small>
          {entry.level} · {entry.composer}
          {best[bestFor(entry.id)] ? ` · 最高 ${best[bestFor(entry.id)]}` : ''}
        </small>
        {loadingId === entry.id && <em>加载中…</em>}
      </button>
    </li>
  )

  const handZh = HANDS.find((item) => item.id === prefs.hands)?.zh ?? ''

  return (
    <section className={`game skin-${prefs.noteStyle}${running ? " is-running" : ""}${prefs.lanes ? " is-lanes" : ""}`} aria-label="游戏">
      <div className="game-bar">
        <button type="button" className="game-song" disabled={running} onClick={() => setPicking(true)}>
          <span>{piece?.title ?? '选一首歌'}</span>
          <small>换歌</small>
        </button>
        <div className="segmented" role="group" aria-label="用哪只手">
          {HANDS.map((item) => (
            <button key={item.id} type="button" aria-pressed={prefs.hands === item.id} disabled={running} onClick={() => update({ hands: item.id })}>
              {item.zh}
            </button>
          ))}
        </div>
        <label title="钢琴：用 MIDI 键盘或屏幕上的琴键弹真实的音。电脑键盘：每只手 4 个键，左手 Q W E R（或 A S D F），右手 U I O P（或 J K L ;）。和弦只弹一个音，音按旋律的高低走向落在 4 条道上。">
          操作
          <select value={prefs.lanes ? 'lanes' : 'piano'} disabled={running} onChange={(event) => update({ lanes: event.target.value === 'lanes' })}>
            <option value="piano">钢琴</option>
            <option value="lanes">电脑键盘</option>
          </select>
        </label>
        <label>
          速度
          <select value={prefs.speed} disabled={running} onChange={(event) => update({ speed: Number(event.target.value) })}>
            {SPEEDS.map((speed) => (
              <option key={speed} value={speed}>{Math.round(speed * 100)}%</option>
            ))}
          </select>
        </label>
        <label>
          判定
          <select value={prefs.level} disabled={running} onChange={(event) => update({ level: Number(event.target.value) })}>
            {LEVELS.map((item) => (
              <option key={item.level} value={item.level}>{item.zh}</option>
            ))}
          </select>
        </label>
        <label>
          音符
          <select value={prefs.noteStyle} onChange={(event) => update({ noteStyle: event.target.value as NoteStyleId })}>
            {Object.entries(NOTE_STYLES).map(([id, style]) => (
              <option key={id} value={id}>{style.zh}</option>
            ))}
          </select>
        </label>
        <label>
          命中
          <select value={prefs.hitStyle} onChange={(event) => update({ hitStyle: event.target.value as HitStyleId })}>
            {Object.entries(HIT_STYLES).map(([id, style]) => (
              <option key={id} value={id}>{style.zh}</option>
            ))}
          </select>
        </label>
        <label className="game-check">
          <input type="checkbox" checked={prefs.metronome} disabled={running} onChange={(event) => update({ metronome: event.target.checked })} />
          节拍器
        </label>
        {silent && (
          <a className="game-muted" href="#settings">
            声音关着 · 去设置打开
          </a>
        )}
        <label className="game-check" title="用电脑的钢琴音色弹出你按的键。MIDI 键盘自带喇叭的话可以关掉。">
          <input type="checkbox" checked={prefs.keys} onChange={(event) => update({ keys: event.target.checked })} />
          琴声
        </label>
        <label title="游戏自己放的音乐。完整：整首歌照常放，没弹中也有声音，你弹的那只手放得轻一点。另一只手：只放你不弹的手。">
          音乐
          <select value={prefs.music} disabled={running} onChange={(event) => update({ music: event.target.value as MusicMode })}>
            <option value="full">完整</option>
            <option value="other">另一只手</option>
            <option value="off">关</option>
          </select>
        </label>
        <label className="game-check" title="在上面显示一行谱子，跟着音乐往左滑，后面要弹的总能看到。">
          <input type="checkbox" checked={prefs.sheet} onChange={(event) => update({ sheet: event.target.checked })} />
          谱子
        </label>
      </div>

      {piece && pieceNotes && prefs.sheet && !sheetError && (
        // Two lines of the score: the line being played on top and the next one below it.
        <div className="game-sheet" style={sheetHeight > 0 ? { height: sheetHeight + 8 } : undefined}>
          <Suspense fallback={null}>
            <ScoreView
              xml={piece.xml}
              notes={pieceNotes}
              ref={sheetRef}
              title={false}
              compact
              onLinesHeight={setSheetHeight}
              zoom={0.72}
              onReady={() => sheetRef.current?.prepare(prefs.hands, 0)}
              onError={() => setSheetError(true)}
            />
          </Suspense>
        </div>
      )}
      <div className="game-stage">
        <GameStage
          ref={stageRef}
          notes={notes}
          low={bounds.low}
          high={bounds.high}
          bpm={bpm}
          noteStyle={prefs.noteStyle}
          hitStyle={prefs.hitStyle}
          clock={clock}
        />
        {running && (
          <div className="game-hud" aria-live="off">
            <div>
              <div className="game-score">{result.score.toLocaleString()}</div>
              <div className="game-acc">{(result.accuracy * 100).toFixed(1)}%</div>
            </div>
            {result.combo >= 3 && (
              <div className="game-combo" key={result.combo}>
                {result.combo}
                <small>COMBO</small>
              </div>
            )}
            {/* The tabs and settings hide during a run, so the way out lives on the stage. */}
            <button type="button" className="game-exit" onClick={drill.stop}>
              停止 · Esc
            </button>
          </div>
        )}
        {drill.countBeat != null && (
          <div className="game-count" key={drill.countBeat} role="status">
            {drill.countBeat}
          </div>
        )}
        {drill.status === 'idle' && piece && !picking && (
          <div className="game-overlay">
            <h2>{piece.title}</h2>
            {notes.length === 0 ? (
              <p>这首歌没有{handZh}的音，换一只手。</p>
            ) : (
              <>
                <p>
                  {handZh} · {notes.length} 个音 · {bpm} BPM
                  {best[bestKey] ? ` · 最高 ${best[bestKey].toLocaleString()}` : ''}
                </p>
                <button type="button" className="button primary game-go" onClick={begin}>
                  开始
                </button>
                <p className="game-hint">音符落到键盘上那一刻弹。也可以直接弹一个键开始。</p>
              </>
            )}
          </div>
        )}
        {drill.status === 'finished' && (
          <div className="game-overlay">
            <div className={`game-rank rank-${result.rank}`}>{result.rank}</div>
            <div className="game-final">{result.score.toLocaleString()}</div>
            {newBest && <p className="game-new-best">新纪录！</p>}
            <dl className="game-counts">
              {(['perfect', 'great', 'good', 'miss'] as const).map((grade) => (
                <div key={grade} className={`is-${grade}`}>
                  <dt>{GRADE_LABEL[grade]}</dt>
                  <dd>{result.counts[grade]}</dd>
                </div>
              ))}
              <div>
                <dt>最大连击</dt>
                <dd>{result.maxCombo}</dd>
              </div>
              <div>
                <dt>准确率</dt>
                <dd>{(result.accuracy * 100).toFixed(1)}%</dd>
              </div>
            </dl>
            <div className="game-actions">
              <button type="button" className="button primary" onClick={begin}>
                再来一次
              </button>
              <button type="button" className="button ghost" onClick={() => setPicking(true)}>
                换歌
              </button>
            </div>
          </div>
        )}
        {picking && (
          <div className="game-picker">
            <div className="game-picker-head">
              <input type="search" placeholder="搜歌名或作曲家" value={query} autoFocus onChange={(event) => setQuery(event.target.value)} />
              {piece && (
                <button type="button" className="button ghost" onClick={() => setPicking(false)}>
                  关闭
                </button>
              )}
            </div>
            {catalog.length === 0 && <p>曲库加载中…</p>}
            {songs.found.length > 0 && <ul>{songs.found.map(songButton)}</ul>}
            {query.trim() && songs.found.length === 0 && <p>没找到。</p>}
            {songs.popular.length > 0 && (
              <>
                <h3>流行 · 影视 · 游戏</h3>
                <ul>{songs.popular.map(songButton)}</ul>
              </>
            )}
            {songs.easy.length > 0 && (
              <>
                <h3>入门 L1</h3>
                <ul>{songs.easy.map(songButton)}</ul>
              </>
            )}
          </div>
        )}
      </div>

      <Keyboard
        low={bounds.low}
        high={bounds.high}
        pressed={pressed}
        flashes={flashes}
        targets={running ? drill.current.map((note) => note.pitch) : []}
        hints={[]}
        labels={prefs.lanes ? laneLabel : undefined}
        onEvent={(event) => {
          inputRef.current(event)
        }}
      />
    </section>
  )
}
