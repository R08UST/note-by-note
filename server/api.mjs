// Practice data collector. It accepts one take per POST and stores it in SQLite.
// The public side can only write: nothing here reads takes back out. Takes are read
// on the server itself, e.g. `sqlite3 /opt/note-by-note/data/practice.sqlite`.
//
// Run: node server/api.mjs   (PORT and DB override the defaults)

import http from 'node:http'
import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const PORT = Number(process.env.PORT ?? 8080)
const DB_PATH = process.env.DB ?? '/data/practice.sqlite'
/** A take carries the notes it was judged against, so a long piece can be a few hundred KB. */
export const MAX_BODY = 4 * 1024 * 1024
/** Takes per client IP per window. A loop session posts one per pass. */
const RATE_LIMIT = 300
const RATE_WINDOW_MS = 10 * 60 * 1000
/** Stop accepting before the disk fills. */
const MAX_DB_BYTES = 5 * 1024 * 1024 * 1024

const ID = /^[A-Za-z0-9-]{8,64}$/

/** Returns an error message, or null when the take has the fields analysis relies on. */
export function invalidTake(take) {
  if (!take || typeof take !== 'object' || Array.isArray(take)) return 'not an object'
  if (typeof take.id !== 'string' || !ID.test(take.id)) return 'bad id'
  if (typeof take.device !== 'string' || !ID.test(take.device)) return 'bad device'
  if (!Number.isFinite(take.createdAt)) return 'bad createdAt'
  if (typeof take.pieceId !== 'string' || take.pieceId.length > 300) return 'bad pieceId'
  if (typeof take.mode !== 'string' || take.mode.length > 20) return 'bad mode'
  if (take.name != null && (typeof take.name !== 'string' || take.name.length > 40)) return 'bad name'
  for (const key of ['notes', 'events', 'judgements']) {
    if (!Array.isArray(take[key])) return `bad ${key}`
  }
  return null
}

export function openDb(path) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS takes (
      id TEXT PRIMARY KEY,
      device TEXT NOT NULL,
      name TEXT,
      created_at INTEGER NOT NULL,
      received_at INTEGER NOT NULL,
      piece_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      build TEXT,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS takes_device_time ON takes (device, created_at);
    CREATE INDEX IF NOT EXISTS takes_piece ON takes (piece_id);
  `)
  return db
}

// ponytail: in-memory per-IP counter, resets on restart; fine for one small container.
const hits = new Map()
function limited(ip, now) {
  const entry = hits.get(ip)
  if (!entry || now - entry.start > RATE_WINDOW_MS) {
    if (hits.size > 10_000) hits.clear()
    hits.set(ip, { start: now, count: 1 })
    return false
  }
  entry.count += 1
  return entry.count > RATE_LIMIT
}

export function createServer(db, dbPath) {
  const insert = db.prepare(
    `INSERT OR IGNORE INTO takes (id, device, name, created_at, received_at, piece_id, mode, build, body)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  return http.createServer((req, res) => {
    const done = (code, text = '') => {
      res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(text)
    }
    const path = (req.url ?? '').split('?')[0]
    if (req.method === 'GET' && path === '/api/health') return done(200, 'ok')
    if (req.method !== 'POST' || path !== '/api/takes') return done(404)

    // Caddy puts the client first in X-Forwarded-For; nginx passes it along.
    const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim()
    const now = Date.now()
    if (limited(ip, now)) return done(429)
    if (Number(req.headers['content-length'] ?? 0) > MAX_BODY) return done(413)
    try {
      if (fs.statSync(dbPath).size > MAX_DB_BYTES) return done(507)
    } catch {
      // A missing file is created by the first insert.
    }

    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        done(413)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (res.writableEnded) return
      const body = Buffer.concat(chunks).toString('utf8')
      let take
      try {
        take = JSON.parse(body)
      } catch {
        return done(400, 'bad json')
      }
      const problem = invalidTake(take)
      if (problem) return done(400, problem)
      insert.run(
        take.id,
        take.device,
        take.name ?? null,
        Math.round(take.createdAt),
        now,
        take.pieceId,
        take.mode,
        typeof take.build === 'string' ? take.build.slice(0, 40) : null,
        body,
      )
      // A repeat of a take that is already stored is a success too, so the client stops resending it.
      done(204)
    })
  })
}

if (import.meta.main ?? process.argv[1]?.endsWith('api.mjs')) {
  fs.mkdirSync(DB_PATH.replace(/[/\\][^/\\]*$/, '') || '.', { recursive: true })
  createServer(openDb(DB_PATH), DB_PATH).listen(PORT, () => console.log(`note-by-note api on :${PORT}, db ${DB_PATH}`))
}
