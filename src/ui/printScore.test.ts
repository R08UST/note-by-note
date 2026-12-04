import { describe, expect, it, vi } from 'vitest'
import { createPdfFonts, fetchCachedFont, pdfFilename } from './printScore'

describe('pdfFilename', () => {
  it('sanitizes filesystem characters and appends .pdf once', () => {
    expect(pdfFilename('布格缪勒 第 2 首 / 阿拉伯风格曲')).toBe('布格缪勒 第 2 首 阿拉伯风格曲.pdf')
    expect(pdfFilename('Twinkle: Little*Star?.pdf')).toBe('Twinkle Little Star.pdf')
    expect(pdfFilename('Sonata.PDF')).toBe('Sonata.pdf')
  })

  it('falls back to a Chinese default name when blank', () => {
    expect(pdfFilename('   ')).toBe('乐谱.pdf')
    expect(pdfFilename('///')).toBe('乐谱.pdf')
  })
})

describe('fetchCachedFont', () => {
  function fakeCacheStorage() {
    const store = new Map<string, Response>()
    const cache = {
      match: vi.fn(async (url: string) => store.get(url)?.clone()),
      put: vi.fn(async (url: string, res: Response) => {
        store.set(url, res)
      }),
    }
    const cacheStorage = {
      open: vi.fn(async () => cache),
    } as unknown as CacheStorage
    return { cache, cacheStorage }
  }

  it('fetches once, stores in Cache Storage, and serves the next call from cache', async () => {
    const { cache, cacheStorage } = fakeCacheStorage()
    const payload = new Uint8Array([0, 1, 0, 0, 10, 20])
    const fetchImpl = vi.fn(async () => new Response(payload, { status: 200 })) as unknown as typeof fetch

    const first = await fetchCachedFont('https://example.test/font.ttf', { fetchImpl, cacheStorage })
    const second = await fetchCachedFont('https://example.test/font.ttf', { fetchImpl, cacheStorage })

    expect(first).toEqual(payload)
    expect(second).toEqual(payload)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(cache.put).toHaveBeenCalledTimes(1)
  })

  it('returns null without throwing when offline or the font returns non-200', async () => {
    const failFetch = vi.fn(async () => new Response('missing', { status: 404 })) as unknown as typeof fetch
    const offlineFetch = vi.fn(async () => {
      throw new TypeError('network down')
    }) as unknown as typeof fetch

    expect(await fetchCachedFont('https://example.test/missing.ttf', { fetchImpl: failFetch, cacheStorage: null })).toBeNull()
    expect(await fetchCachedFont('https://example.test/offline.ttf', { fetchImpl: offlineFetch, cacheStorage: null })).toBeNull()
  })
})

describe('createPdfFonts', () => {
  it('shares one loader across latin, cyrillic and greek so scoredit deduplicates fetches', () => {
    const fonts = createPdfFonts({ cacheStorage: null })
    expect(typeof fonts.latin).toBe('function')
    expect(fonts.cyrillic).toBe(fonts.latin)
    expect(fonts.greek).toBe(fonts.latin)
    expect(typeof fonts.chinese).toBe('function')
    expect(typeof fonts.japanese).toBe('function')
  })
})
