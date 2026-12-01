# Note by Note

A browser practice stand for a beginner with a MIDI keyboard. The program is licensed under the **GNU Affero General Public License v3.0 or later** (`LICENSE`). Third-party scores and libraries are listed in `THIRD_PARTY.md`. The window is a tab bar:

- **练习 Practice** — pick a piece from the library, then play it in Wait or Rhythm mode. `#library` opens the same tab with the picker showing.
- **训练 Training** — sight-reading and rhythm drills. Each S and R level has a fixed 题库 of about 80 items. Unseen items come first, a recent item is not served again, and you can open the 题号 list to redo one. Some items are phrases cut from the CC0 folk tunes and the public-domain etudes. `#sight` opens this tab.
- **游戏 Game** — notes fall onto the keyboard like a rhythm game. Each strike is graded PERFECT, GREAT, GOOD or MISS, with a combo, a score and an S–D rank. You pick the hand, speed and judging, plus a note skin (霓虹, 星空, 糖果, 墨韵) and a hit effect (火花, 涟漪, 光柱, 彩纸). 琴声 plays your keys on the sampled piano. 音乐 plays the song by itself, as a rhythm game does, so a miss still sounds: 完整 is the whole piece with your hand softer, 另一只手 is only the hand you are not playing. and 谱子 shows two lines of the score above the stage, the line being played on top and the next one below. During a run the header, tabs and settings hide; Esc or 停止 ends the run. Runs are not saved to 记录; only the best score per piece and hand is kept in this browser.
- **识谱 OMR** — turn a photo or a multi-page PDF into MusicXML in the browser, then send it to 练习.
- **记录 History** — saved practice runs and training charts in this browser.
- **设置 Settings** — MIDI device, latency, and the computer-keyboard map.

The tab is the URL hash (`#practice`, `#train`, `#game`, `#omr`, `#history`, `#settings`). `#library` opens the piece picker. `#sight` opens 训练.

Middle C is MIDI 60. Staff 1 is the right hand and staff 2 is the left. The on-screen keyboard, the computer keyboard, and a Web MIDI device all feed the same note stream.

## Run it

```bash
npm install
npm run fetch-assets   # library scores and piano samples, about 80 MB, not stored in git (needs ssh to the server)
npm test
npm run fetch-models   # ONNX weights for 识谱, about 213 MB, not stored in git
npm run dev
```

The library scores (`public/pieces/`, except the curated source lists) and the piano samples (`public/samples/`) are kept on disk and on the deployed site, not in git. `npm run fetch-assets` copies them from the server and keeps any file that already exists locally. Without them the library tests skip.

The dev server is at [http://127.0.0.1:4317](http://127.0.0.1:4317). Use Chrome or Edge. Web MIDI only works in a secure context, and localhost counts.

```bash
npm run build
npm run preview
```

The production build uses a relative asset base, so the `dist` folder can be served from a subfolder. `npm run fetch-models` must run before `npm run build` if the 识谱 tab should work; the weights are copied from `public/models/homr/` into `dist`.

If a reverse proxy caches static files for a long time, send `Cache-Control: public, max-age=31536000, immutable` only on successful responses. In nginx that means the header must not use `always`, or a 404 for a missing model file stays cached after the file is added.

WebAssembly threads need a cross-origin isolated page. WebGPU does not. For the threaded fallback, serve with:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

The dev server and `vite preview` send those headers. Without them the recognizer still runs, on one WebAssembly thread.

## 识谱 / homr

The OMR tab lazy-loads [`homr-web`](https://github.com/jymen/homr-web) (AGPL-3.0-only), a browser port of [homr](https://github.com/liebharc/homr) by Christian Liebhardt, also AGPL-3.0. Serving this app conveys that library. The source of the unmodified library is that repository; this repository is the source of the integration. MusicXML a person produces with it is theirs.

The chord and title text is read too (`ocr: true`), which downloads the ~32 MB RapidOCR models on the first page. The title becomes `work-title`; a tempo number and a dynamic (such as `♩=96` and `mf`) are written into the first measure as a `<direction>` with `<words>`, which prints without sounding, so the part plays exactly as the notes say. The 读和弦、标题与力度文字 switch turns this off, and the import panel in 练习 always reads it.

A PDF is rendered at the 1920 px width homr reads at rather than at 300 dpi, since homr shrinks anything wider before segmentation; a picture narrower than that is enlarged to it first. The weights that are fetched, their hashes, and where they come from are listed in `public/models/homr/README.md`. The tab prefers WebGPU, falls back to WebAssembly, caches the files in Cache Storage, and shows download, init, and inference times plus whether the cache already held them. When the browser hands homr one WebAssembly thread because the page is not cross-origin isolated, the tab says so.

## Pieces

练习 opens onto the graded library (L1–L5) in a side panel on a wide window and a top drawer on a narrow one. The last piece you opened is restored. With nothing to restore, the page asks you to pick a piece and offers three L1 scores. Light Steps and Sunday Chords are in that library as built-in L1 examples. You can still open a `.musicxml`, `.xml`, or `.mxl` file from the picker. A score sent over from 识谱 is saved in this browser under 我的曲谱.

## Layout

- `src/judge` — pure timing judge and its tests
- `src/score` — MusicXML parsing, kept apart from the OSMD drawing code
- `src/modes` — wait mode and rhythm mode
- `src/transport` — map event timestamps onto the Tone.js transport, plus the metronome
- `src/midi` — Web MIDI, computer-keyboard map, and the shared event bus
- `src/report` — hit rate, mean offset, timing spread, errors per measure
- `src/storage` — Dexie settings and the last run
- `src/ui` — score, keyboard, controls, feedback

Without hardware, click the on-screen keys or play the Q row from C4 and the Z row from C3.
