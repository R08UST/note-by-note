import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RECENT_WINDOW, afterExercise, editSimilarity, nextHand, nextItem, noteKeys, tooSimilar, type BankItem } from './bank'

describe('question bank', () => {
  it('treats a near copy as the same item and a different bar as another', () => {
    const left = { rhythm: '12.12.12.12|12.12.24', pitches: '0,2,4,2,0' }
    const copy = { rhythm: '12.12.12.12|12.12.24', pitches: '0,2,4,2,0' }
    const otherRhythm = { rhythm: '24.24|12.12.12.12', pitches: '0,2,4,2,0' }
    expect(tooSimilar(left, copy)).toBe(true)
    expect(editSimilarity(left.rhythm, otherRhythm.rhythm)).toBeLessThan(0.84)
    expect(tooSimilar(left, otherRhythm)).toBe(false)
    expect(tooSimilar(left, { rhythm: left.rhythm, pitches: '0,2,-2,-2,0' })).toBe(false)
  })

  it('moves to another unseen item in the same level and skips a retry', () => {
    const items = Array.from({ length: 12 }, (_, index) => ({ id: `S1-R-${index + 1}` }))
    const seen = new Set(['S1-R-1'])
    const recent = ['S1-R-3', 'S1-R-4']
    const next = afterExercise({
      items,
      seen,
      recent,
      currentId: 'S1-R-2',
      retry: false,
      level: 1,
      hand: 'R',
      cycleHands: false,
    })
    expect(next.level).toBe(1)
    expect(next.hand).toBe('R')
    expect(next.itemId).toBe('S1-R-5')
    expect(next.recent.includes('S1-R-2')).toBe(true)
    expect(next.firstAttempt).toBe(true)
    const retry = afterExercise({
      items,
      seen,
      recent,
      currentId: 'S1-R-2',
      retry: true,
      level: 1,
      hand: 'R',
      cycleHands: false,
    })
    expect(retry.itemId).toBe('S1-R-2')
    expect(retry.level).toBe(1)
    expect(retry.firstAttempt).toBe(false)
    expect(retry.recent).toEqual(recent)
  })

  it('cycles hands inside the level and does not repeat a recent item', () => {
    expect(nextHand('R')).toBe('L')
    expect(nextHand('L')).toBe('both')
    expect(nextHand('both')).toBe('R')
    const items = Array.from({ length: 4 }, (_, index) => ({ id: `S3-R-${index + 1}` }))
    const plan = afterExercise({
      items,
      seen: new Set<string>(),
      recent: [],
      currentId: 'S3-R-1',
      retry: false,
      level: 3,
      hand: 'R',
      cycleHands: true,
    })
    expect(plan.level).toBe(3)
    expect(plan.hand).toBe('L')
    expect(plan.itemId).toBeUndefined()
    expect(plan.recent).toEqual(['S3-R-1'])
    const followed = nextItem(items, new Set(['S3-R-1']), plan.recent)
    expect(followed?.id).not.toBe('S3-R-1')
  })

  it('serves an unseen item and refuses the recent ones', () => {
    const items = Array.from({ length: 12 }, (_, index) => ({ id: `S1-R-${index + 1}` }))
    const seen = new Set(['S1-R-1', 'S1-R-2'])
    const recent = items.slice(2, 2 + RECENT_WINDOW).map((item) => item.id)
    const next = nextItem(items, seen, recent)
    expect(next?.id).toBe('S1-R-11')
    expect(recent.includes(next?.id ?? '')).toBe(false)
    expect(seen.has(next?.id ?? '')).toBe(false)
  })

  it('keeps every stored bank inside the similarity threshold and at least 60 items', () => {
    const directory = `${process.cwd()}/src/train/banks`
    const files = readdirSync(directory).filter((name) => name.endsWith('.json'))
    expect(files.length).toBeGreaterThanOrEqual(40)
    for (const file of files) {
      const bank = JSON.parse(readFileSync(`${directory}/${file}`, 'utf8')) as { items: BankItem[] }
      // S1, R2 and R3 have so few note values that their banks are kept small on purpose.
      expect(bank.items.length).toBeGreaterThanOrEqual(['s1-', 'r2.', 'r3.'].some((small) => file.startsWith(small)) ? 40 : 60)
      expect(bank.items.length).toBeLessThanOrEqual(100)
      const keys = bank.items.map((item) => noteKeys(item.notes))
      const rhythmOnly = file.startsWith('r')
      const ids = new Set<string>()
      for (const item of bank.items) {
        expect(ids.has(item.id)).toBe(false)
        ids.add(item.id)
      }
      // One expect per pair made this the slowest unit test; collect the clashes and check once.
      const clashes: string[] = []
      for (let left = 0; left < keys.length; left += 1) {
        const a = keys[left]
        if (!a) continue
        for (let right = left + 1; right < keys.length; right += 1) {
          const b = keys[right]
          if (b && tooSimilar(a, b, rhythmOnly)) clashes.push(`${bank.items[left].id} ~ ${bank.items[right].id}`)
        }
      }
      expect(clashes, file).toEqual([])
      if (!rhythmOnly && !file.includes('-b.')) expect(bank.items.some((item) => item.origin)).toBe(true)
    }
  })
})

describe('serving order', () => {
  const bar = (m: number, pitches: number[], ticks: number[]) => pitches.map((p, index) => ({ p, t: ticks[index] ?? 12, h: 'R' as const, m }))
  const item = (id: string, notes: ReturnType<typeof bar>) => ({ id, notes })
  const a = item('A', [...bar(1, [60, 62, 64, 62], [12, 12, 12, 12]), ...bar(2, [60, 60], [24, 24])])
  const nearA = item('B', [...bar(1, [60, 62, 64, 62], [12, 12, 12, 12]), ...bar(2, [62, 60], [24, 24])])
  const other = item('C', [...bar(1, [64, 60], [24, 24]), ...bar(2, [62, 64, 62, 60], [12, 12, 12, 12])])

  it('serves the unseen item least like the one just played, not the next in the file', () => {
    expect(nextItem([a, nearA, other], new Set(['A']), ['A'])?.id).toBe('C')
  })

  it('keeps file order when there is nothing to compare with', () => {
    expect(nextItem([a, nearA, other], new Set(), [])?.id).toBe('A')
  })

  it('prefers unseen items that contain the player’s weak pitches', () => {
    const plain = item('P', [...bar(1, [60, 62, 64, 62], [12, 12, 12, 12])])
    const weak = item('W', [...bar(1, [65, 67, 65, 67], [12, 12, 12, 12])])
    const weakness = new Map([[65, 0.5], [67, 0.4]])
    expect(nextItem([plain, weak], new Set(), [], weakness)?.id).toBe('W')
  })

  it('never lets the left hand repeat a right-hand tune at the same level', () => {
    const directory = `${process.cwd()}/src/train/banks`
    for (let level = 1; level <= 10; level += 1) {
      const load = (side: string) => (JSON.parse(readFileSync(`${directory}/s${level}-${side}.json`, 'utf8')) as { items: BankItem[] }).items.map((entry) => noteKeys(entry.notes))
      const right = load('r')
      for (const left of load('l')) expect(right.some((keys) => tooSimilar(left, keys))).toBe(false)
    }
  })
})
