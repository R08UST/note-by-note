import { describe, expect, it, vi } from 'vitest'
import { isDirectScoreFileName, readScoreFile } from './mxl'

const SAMPLE_XML = '<?xml version="1.0"?><score-partwise version="4.0"><part-list/><part id="P1"/></score-partwise>'

describe('isDirectScoreFileName', () => {
  it('accepts MusicXML, MXL, MuseScore, and ABC extensions', () => {
    expect(isDirectScoreFileName('etude.musicxml')).toBe(true)
    expect(isDirectScoreFileName('etude.xml')).toBe(true)
    expect(isDirectScoreFileName('etude.mxl')).toBe(true)
    expect(isDirectScoreFileName('etude.mscz')).toBe(true)
    expect(isDirectScoreFileName('ETUDE.MSCX')).toBe(true)
    expect(isDirectScoreFileName('jig.abc')).toBe(true)
    expect(isDirectScoreFileName('scan.pdf')).toBe(false)
    expect(isDirectScoreFileName('song.mid')).toBe(false)
  })
})

describe('readScoreFile', () => {
  it('reads .mscz, .mscx, and .abc through scoredit and skips scoredit for plain MusicXML', async () => {
    const loadScore = vi.fn(() => ({ score: { serialize: () => SAMPLE_XML } }))
    const scoreditLoader = vi.fn(async () => ({ loadScore }))

    const abcFile = new File(['X:1\nT:Scale\nK:C\nC D E F |'], 'scale.abc', { type: 'text/vnd.abc' })
    expect(await readScoreFile(abcFile, { scoreditLoader })).toBe(SAMPLE_XML)
    expect(loadScore).toHaveBeenCalledTimes(1)

    const msczFile = new File(['PK\x03\x04'], 'prelude.mscz', { type: 'application/octet-stream' })
    expect(await readScoreFile(msczFile, { scoreditLoader })).toBe(SAMPLE_XML)
    expect(loadScore).toHaveBeenCalledTimes(2)

    const xmlFile = new File([SAMPLE_XML], 'piece.musicxml', { type: 'application/xml' })
    expect(await readScoreFile(xmlFile, { scoreditLoader })).toBe(SAMPLE_XML)
    expect(loadScore).toHaveBeenCalledTimes(2)
  })
})
