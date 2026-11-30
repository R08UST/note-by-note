import { describe, expect, it } from 'vitest'
import { readWords, wordTempos, wordWedges, type WordMark } from './expressionWords'
import { bpmAt } from '../audio/performance'
import { parseMusicXml } from './parseMusicXml'

const mark = (beat: number, text: string, extra: Partial<WordMark> = {}): WordMark => ({
  beat,
  meaning: readWords(text)!,
  end: null,
  tempoPrinted: false,
  ...extra,
})

describe('readWords', () => {
  it('reads tempo and dynamic words in Italian and French', () => {
    expect(readWords('Rit.')?.tempo).toBe('slower')
    expect(readWords('poco rall.')?.amount).toBeGreaterThan(readWords('molto rit.')!.amount!)
    expect(readWords('Cédez')?.tempo).toBe('slower')
    expect(readWords('en retenant')?.tempo).toBe('slower')
    expect(readWords('en diminuant')?.dynamic).toBe('diminuendo')
    expect(readWords('en augmentant')?.dynamic).toBe('crescendo')
    expect(readWords('stringendo')?.tempo).toBe('faster')
    expect(readWords('a Tempo')?.tempo).toBe('resume')
    expect(readWords('Au Mouvt')?.tempo).toBe('resume')
    expect(readWords('Tempo I')?.tempo).toBe('primo')
    expect(readWords('cresc. poco a poco')).toEqual({ dynamic: 'crescendo' })
    expect(readWords('dim. e rit.')).toMatchObject({ tempo: 'slower', dynamic: 'diminuendo' })
  })

  it('ignores words that change neither tempo nor loudness', () => {
    expect(readWords('dolce')).toBeNull()
    expect(readWords('Tempo rubato')).toBeNull()
    expect(readWords('Andantino con moto')).toBeNull()
  })
})

describe('wordTempos', () => {
  it('slows step by step through a rit. and comes back on a tempo', () => {
    const tempos = wordTempos([mark(4, 'rit.'), mark(8, 'a tempo')], [{ beat: 0, bpm: 120 }], 32)
    expect(bpmAt(tempos, 3, 0)).toBe(120)
    expect(bpmAt(tempos, 5, 0)).toBeLessThan(120)
    expect(bpmAt(tempos, 7.9, 0)).toBeCloseTo(96)
    expect(bpmAt(tempos, 8, 0)).toBe(120)
    expect(tempos.filter((t) => !t.implied)).toEqual([{ beat: 0, bpm: 120 }])
  })

  it('follows the dashed line of a rit.', () => {
    const tempos = wordTempos([mark(4, 'rit.', { end: 12 })], [{ beat: 0, bpm: 100 }], 40)
    expect(bpmAt(tempos, 8, 0)).toBeGreaterThan(80)
    expect(bpmAt(tempos, 12, 0)).toBeCloseTo(80)
  })

  it('leaves a word alone when its direction already prints the tempo', () => {
    const printed = [{ beat: 0, bpm: 120 }, { beat: 4, bpm: 100 }]
    expect(wordTempos([mark(4, 'rit.', { tempoPrinted: true })], printed, 32)).toEqual(printed)
  })

  it('anchors a score with no printed tempo so the ramp can be scaled', () => {
    const tempos = wordTempos([mark(4, 'accel.')], [], 40)
    expect(tempos[0]).toMatchObject({ beat: 0, implied: true })
    expect(bpmAt(tempos, 8, 0)).toBeGreaterThan(tempos[0].bpm)
  })

  it('plays on in tempo when no a tempo ever undoes a rit.', () => {
    const tempos = wordTempos([mark(4, 'rit.')], [{ beat: 0, bpm: 100 }], 40)
    expect(bpmAt(tempos, 10, 0)).toBeCloseTo(80)
    expect(bpmAt(tempos, 16, 0)).toBe(100)
  })

  it('goes back to the first tempo on Tempo I', () => {
    const printed = [{ beat: 0, bpm: 100 }, { beat: 8, bpm: 140 }]
    const tempos = wordTempos([mark(16, 'Tempo I')], printed, 32)
    expect(bpmAt(tempos, 12, 0)).toBe(140)
    expect(bpmAt(tempos, 16, 0)).toBe(100)
  })
})

describe('wordWedges', () => {
  it('swells a cresc. up to the next dynamic on its staff', () => {
    const wedges = wordWedges([mark(2, 'cresc.', { staff: 1 })], [{ beat: 10, velocity: 96, staff: 1 }], [], 40)
    expect(wedges).toEqual([{ startBeat: 2, endBeat: 10, direction: 'crescendo', staff: 1 }])
  })

  it('skips a word a hairpin already draws', () => {
    const hairpin = { startBeat: 2, endBeat: 6, direction: 'diminuendo' as const }
    expect(wordWedges([mark(2, 'dim.')], [], [hairpin], 40)).toEqual([])
  })
})

describe('parseMusicXml with words', () => {
  it('reads a dashed rit. and a dashed cresc. into tempos and hairpins', () => {
    const words = (text: string, dashes: string) =>
      `<direction><direction-type><words>${text}</words></direction-type>` +
      `<direction-type><dashes type="${dashes}" number="1"/></direction-type></direction>`
    const stop = `<direction><direction-type><dashes type="stop" number="1"/></direction-type></direction>`
    const note = `<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>`
    const xml =
      `<?xml version="1.0"?><score-partwise><part-list><score-part id="P1"/></part-list><part id="P1">` +
      `<measure number="1"><attributes><divisions>1</divisions></attributes>` +
      `<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>90</per-minute></metronome></direction-type></direction>` +
      words('cresc.', 'start') + note + `</measure>` +
      `<measure number="2">${stop}${words('rit.', 'start')}${note}</measure>` +
      `<measure number="3">${stop}${note}</measure></part></score-partwise>`
    const parsed = parseMusicXml(xml)
    expect(parsed.wedges).toEqual([{ startBeat: 0, endBeat: 4, direction: 'crescendo' }])
    expect(bpmAt(parsed.tempos, 0, 0)).toBe(90)
    expect(bpmAt(parsed.tempos, 7.9, 0)).toBeCloseTo(72)
    expect(parsed.tempos.find((t) => !t.implied)).toEqual({ beat: 0, bpm: 90 })
  })
})
