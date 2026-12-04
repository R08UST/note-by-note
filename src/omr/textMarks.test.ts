import { describe, expect, it } from 'vitest'
import { parseMusicXml } from '../score/parseMusicXml'
import {
  applyScoreMetadata,
  dynamicOf,
  expressionOf,
  marksOf,
  normalizeSmuflDynamics,
  playableTexts,
  tempoOf,
  writeTextsIntoMusicXml,
  type ReadText,
} from './textMarks'

function text(value: string, staff = 0, x0 = 0.1, y0 = 0.1): ReadText {
  return { score: 0.99, staff, text: value, x0, x1: x0 + 0.05, y0, y1: y0 + 0.02 }
}

/** Two parts, so a letter can be shown to land in the one it was read above. */
const TWO_PARTS = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list>
    <score-part id="P1"><part-name /></score-part>
    <score-part id="P2"><part-name /></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>2</divisions></attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration></note>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes><divisions>2</divisions></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration></note>
    </measure>
  </part>
</score-partwise>`

/** One grand-staff piano part spanning two systems (4 measures per system = 8 measures). */
const GRAND_STAFF_8 = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    ${Array.from({ length: 8 }, (_, idx) => {
      const n = idx + 1
      const attrs =
        n === 1
          ? '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>'
          : ''
      const sysBreak = n === 5 ? '<print new-system="yes"/>' : ''
      return `<measure number="${n}">${sysBreak}${attrs}
        <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><voice>1</voice><staff>1</staff></note>
        <backup><duration>4</duration></backup>
        <note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><voice>2</voice><staff>2</staff></note>
      </measure>`
    }).join('\n')}
  </part>
</score-partwise>`

describe('tempoOf', () => {
  it('reads standard note signs, SMuFL metronome notes, and common OCR misreads', () => {
    expect(tempoOf('♩=96')).toBe(96)
    expect(tempoOf('♩ = 120')).toBe(120)
    expect(tempoOf('q=88')).toBe(88)
    expect(tempoOf('= 96')).toBe(96)
    expect(tempoOf('d=104')).toBe(104)
    expect(tempoOf('J=72')).toBe(72)
    expect(tempoOf('1=84')).toBe(84)
    expect(tempoOf('\uECA5 = 108')).toBe(108)
    expect(tempoOf('Allegro ♩ = 132')).toBe(132)
  })

  it('converts dotted and eighth-note metronome marks to quarter-note BPM', () => {
    expect(tempoOf('♩.=80')).toBe(120)
    expect(tempoOf('♪=120')).toBe(60)
  })

  it('rejects bare numbers, out-of-range numbers, and word assignments', () => {
    expect(tempoOf('3')).toBeNull()
    expect(tempoOf('96')).toBeNull()
    expect(tempoOf('= 12')).toBeNull()
    expect(tempoOf('= 999')).toBeNull()
    expect(tempoOf('page=96')).toBeNull()
  })
})

describe('dynamicOf and normalizeSmuflDynamics', () => {
  it('keeps plain dynamic letters and SMuFL dynamic code points', () => {
    expect(dynamicOf('ff')).toBe('ff')
    expect(dynamicOf('pp')).toBe('pp')
    expect(dynamicOf('sfz')).toBe('sfz')
    expect(dynamicOf('mf')).toBe('mf')
    expect(dynamicOf(' f ')).toBe('f')
    expect(dynamicOf('\uE52D')).toBe('mf')
    expect(dynamicOf('\uE521\uE522')).toBe('mf')
    expect(dynamicOf('\uE539')).toBe('sfz')
    expect(normalizeSmuflDynamics('\uE52B')).toBe('pp')
  })

  it('drops words that merely start like a dynamic', () => {
    expect(dynamicOf('finger')).toBeNull()
    expect(dynamicOf('finale')).toBeNull()
    expect(dynamicOf('fp')).toBe('fp')
  })
})

describe('expressionOf and playableTexts', () => {
  it('recognises expression words understood by expressionWords.ts', () => {
    expect(expressionOf('rit.')).toBe('rit.')
    expect(expressionOf('poco accel.')).toBe('poco accel.')
    expect(expressionOf('a tempo')).toBe('a tempo')
    expect(expressionOf('cresc.')).toBe('cresc.')
    expect(expressionOf('dim.')).toBe('dim.')
    expect(expressionOf('Andante')).toBeNull()
    expect(expressionOf('Page 2')).toBeNull()
  })

  it('keeps tempos, dynamics, and expression words while dropping titles and page numbers', () => {
    const kept = playableTexts([
      text('Andante'),
      text('= 96'),
      text('mf'),
      text('rit.'),
      text('cresc.'),
      text('Page 2'),
    ])
    expect(kept.map((item) => item.text)).toEqual(['= 96', 'mf', 'rit.', 'cresc.'])
  })
})

describe('marksOf', () => {
  it('collects tempo, unique dynamics, and unique expression words', () => {
    const marks = marksOf([text('d=96'), text('mf'), text('mf'), text('pp'), text('rit.')])
    expect(marks.tempo).toBe(96)
    expect(marks.dynamics).toEqual(['mf', 'pp'])
    expect(marks.expressions).toEqual(['rit.'])
  })

  it('answers no tempo when none is printed', () => {
    expect(marksOf([text('mf')]).tempo).toBeNull()
  })
})

describe('applyScoreMetadata', () => {
  it('writes work-title and composer when missing without clobbering existing ones', () => {
    const withMeta = applyScoreMetadata(TWO_PARTS, { title: 'Nocturne', composer: 'Chopin' })
    expect(withMeta).toContain('<work-title>Nocturne</work-title>')
    expect(withMeta).toContain('<creator type="composer">Chopin</creator>')
    const parsed = parseMusicXml(withMeta)
    expect(parsed.title).toBe('Nocturne')

    const preserved = applyScoreMetadata(withMeta, { title: 'Other', composer: 'Liszt' })
    expect(preserved).toContain('<work-title>Nocturne</work-title>')
    expect(preserved).toContain('<creator type="composer">Chopin</creator>')
  })
})

describe('writeTextsIntoMusicXml', () => {
  it('writes sounding tempo and dynamics into the matching part', () => {
    const xml = writeTextsIntoMusicXml(TWO_PARTS, [text('♩=96', 1), text('mf', 0)], 2)
    expect(xml).toContain('<sound tempo="96"/>')
    expect(xml).toContain('<dynamics><mf/></dynamics>')
    const first = xml.slice(xml.indexOf('<part id="P1"'), xml.indexOf('<part id="P2"'))
    const second = xml.slice(xml.lastIndexOf('<part id="P2"'))
    expect(first).toContain('<dynamics><mf/></dynamics>')
    expect(first).not.toContain('<sound')
    expect(second).toContain('<sound tempo="96"/>')
    expect(second).not.toContain('<dynamics>')
  })

  it('places marks into the measure matching their system and x0 coordinate and activates playback parsing', () => {
    const xml = writeTextsIntoMusicXml(
      GRAND_STAFF_8,
      [
        text('= 100', 0, 0.1, 0.08),
        text('mf', 1, 0.55, 0.25), // system 0 (bars 1..4), right half -> bar 3
        text('cresc.', 2, 0.32, 0.52), // system 1 (bars 5..8), second quarter -> bar 6
        text('rit.', 2, 0.82, 0.52), // system 1 (bars 5..8), last quarter -> bar 8
      ],
      1,
      { title: 'Etude in C' },
    )

    const parsed = parseMusicXml(xml)
    expect(parsed.title).toBe('Etude in C')
    expect(parsed.tempos[0]).toEqual({ beat: 0, bpm: 100 })
    // "rit." in bar 8 creates implied slower tempo marks after beat 28.
    expect(parsed.tempos.some((t) => t.implied && t.beat >= 28 && t.bpm < 100)).toBe(true)
    // "mf" lands in bar 3 (beat 8), not bar 1 (beat 0).
    expect(parsed.dynamics).toHaveLength(1)
    expect(parsed.dynamics[0]?.beat).toBe(8)
    expect(parsed.dynamics[0]?.staff).toBe(2)
    // "cresc." lands in bar 6 (beat 20) and becomes a crescendo wedge.
    expect(parsed.wedges.some((w) => w.direction === 'crescendo' && w.startBeat === 20)).toBe(true)
  })

  it('leaves the score alone when a page prints no playable letter or no part exists', () => {
    expect(writeTextsIntoMusicXml(TWO_PARTS, [text('Allegro')], 2)).toBe(TWO_PARTS)
    expect(writeTextsIntoMusicXml(TWO_PARTS, [text('mf', 0)], 0)).toBe(TWO_PARTS)
  })

  it('keeps letters in printed horizontal order within the same measure', () => {
    const xml = writeTextsIntoMusicXml(TWO_PARTS, [text('pp', 0, 0.8), text('♩=60', 0, 0.1)], 2)
    expect(xml.indexOf('♩=60')).toBeLessThan(xml.indexOf('<pp/>'))
  })

  it('survives non-partwise or malformed XML without throwing', () => {
    const timewise = '<score-timewise><measure><part /></measure></score-timewise>'
    expect(writeTextsIntoMusicXml(timewise, [text('mf')], 1)).toBe(timewise)
    expect(writeTextsIntoMusicXml('not xml at all', [text('mf')], 1)).toBe('not xml at all')
  })
})
