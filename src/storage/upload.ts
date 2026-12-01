import { db, type TakeRecord } from './db'

/** Practice takes go to the site's own collector. It only accepts writes. */
const ENDPOINT = 'api/takes'
const DEVICE_KEY = 'nbn-device'
const NAME_KEY = 'nbn-name'
/** The collector refuses bodies above this; such a take is dropped rather than retried forever. */
const MAX_BYTES = 4 * 1024 * 1024

export const BUILD: string = import.meta.env.VITE_BUILD ?? 'dev'

/** A random id kept in this browser, made on first use. */
export function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY)
    if (!id) {
      id = crypto.randomUUID()
      localStorage.setItem(DEVICE_KEY, id)
    }
    return id
  } catch {
    return 'no-storage-device'
  }
}

export function playerName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? ''
  } catch {
    return ''
  }
}

export function setPlayerName(name: string): void {
  try {
    const trimmed = name.trim().slice(0, 40)
    if (trimmed) localStorage.setItem(NAME_KEY, trimmed)
    else localStorage.removeItem(NAME_KEY)
  } catch {
    // The name is optional.
  }
}

/**
 * Whether a take can leave the outbox after the collector answered `status` (null when the
 * request never got an answer). Stored and refused takes leave; a busy or unreachable
 * collector keeps them for the next try.
 */
export function settled(status: number | null): boolean {
  if (status == null) return false
  if (status === 408 || status === 429) return false
  return status < 500
}

let flushing = false

/** Send every waiting take, oldest first, and stop at the first one the collector cannot take now. */
export async function flushOutbox(): Promise<void> {
  if (!import.meta.env.PROD || flushing) return
  flushing = true
  try {
    const waiting = await db.outbox.toArray()
    waiting.sort((a, b) => a.createdAt - b.createdAt)
    for (const take of waiting) {
      const body = JSON.stringify(take)
      let status: number | null = null
      if (body.length > MAX_BYTES) status = 413
      else {
        try {
          status = (await fetch(ENDPOINT, { method: 'POST', body, headers: { 'Content-Type': 'application/json' }, keepalive: body.length < 60_000 })).status
        } catch {
          status = null
        }
      }
      if (!settled(status)) break
      await db.outbox.delete(take.id)
    }
  } catch {
    // Storage blocked: the takes are lost, practice is not.
  } finally {
    flushing = false
  }
}

/** Queue a take and try to send it. Development builds keep nothing, so the data is only real practice. */
export async function sendTake(take: Omit<TakeRecord, 'v' | 'id' | 'device' | 'name' | 'build'>): Promise<void> {
  if (!import.meta.env.PROD) return
  const name = playerName()
  try {
    await db.outbox.put({ v: 1, id: crypto.randomUUID(), device: deviceId(), ...(name && { name }), build: BUILD, ...take })
  } catch {
    return
  }
  await flushOutbox()
}

/** Ask the browser not to clear this site's storage under pressure. */
export function keepStorage(): void {
  void navigator.storage?.persist?.().catch(() => false)
}
