import { describe, expect, it } from 'vitest'
import { stripFalseMeasureNumberTuplets } from './falseTuplets'

function noteXml(
  step: string,
  duration: number,
  type: string,
  tuplet?: { actual: number; normal: number },
  chord = false,
): string {
  const mod = tuplet
    ? `<time-modification><actual-notes>${tuplet.actual}</actual-notes><normal-notes>${tuplet.normal}</normal-notes></time-modification>`
    : ''
  const notations = tuplet ? `<notations><tuplet type="start"/></notations>` : ''
  return `<note>${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>4</octave></pitch><duration>${duration}</duration><voice>1</voice><type>${type}</type>${mod}${notations}</note>`
}

describe('stripFalseMeasureNumberTuplets', () => {
  it('strips a fake measure-number tuplet when restoring plain durations fits the time signature', () => {
    // 6/4 bar (divisions=10080 -> bar=60480), measure 11: six quarter notes (each 10080),
    // but scoredit falsely tagged 4 of them with 11/8 tuplet (duration 7331 each -> total 49484 != 60480).
    const fakeBar11 = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="11">
      <attributes>
        <divisions>10080</divisions>
        <time><beats>6</beats><beat-type>4</beat-type></time>
      </attributes>
      ${noteXml('C', 7331, 'quarter', { actual: 11, normal: 8 })}
      ${noteXml('D', 7331, 'quarter', { actual: 11, normal: 8 })}
      ${noteXml('E', 7331, 'quarter', { actual: 11, normal: 8 })}
      ${noteXml('F', 7331, 'quarter', { actual: 11, normal: 8 })}
      ${noteXml('G', 10080, 'quarter')}
      ${noteXml('A', 10080, 'quarter')}
      <backup><duration>49484</duration></backup>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>60480</duration><voice>2</voice><type>whole</type><dot/></note>
    </measure>
  </part>
</score-partwise>`

    const { xml, stripped } = stripFalseMeasureNumberTuplets(fakeBar11)
    expect(stripped).toEqual([11])
    expect(xml).not.toContain('<time-modification')
    expect(xml).not.toContain('<tuplet')
    expect(xml).not.toContain('7331')
    // Backup duration aligned to restored voice length (60480).
    expect(xml).toContain('<backup><duration>60480</duration></backup>')
  })

  it('preserves a genuine triplet in measure 3 because the measure already sums to 4/4', () => {
    // 4/4 bar (divisions=12 -> bar=48): 3 triplet eighths (4 each = 12) + 3 quarters (12 each = 36) = 48.
    const realTripletBar3 = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="3">
      <attributes>
        <divisions>12</divisions>
        <time><beats>4</beats><beat-type>4</beat-type></time>
      </attributes>
      ${noteXml('C', 4, 'eighth', { actual: 3, normal: 2 })}
      ${noteXml('D', 4, 'eighth', { actual: 3, normal: 2 })}
      ${noteXml('E', 4, 'eighth', { actual: 3, normal: 2 })}
      ${noteXml('F', 12, 'quarter')}
      ${noteXml('G', 12, 'quarter')}
      ${noteXml('A', 12, 'quarter')}
    </measure>
  </part>
</score-partwise>`

    const { xml, stripped } = stripFalseMeasureNumberTuplets(realTripletBar3)
    expect(stripped).toEqual([])
    expect(xml).toBe(realTripletBar3)
  })
})
