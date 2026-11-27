import { normalizeForOsmd } from '../score/mxl'

/**
 * Lays the score out as clean A4 pages, without the practice marks or cursor, and opens
 * the browser's print dialog, where "Save as PDF" writes the file. The page title becomes
 * the suggested file name.
 */
export async function printScore(xml: string, title: string) {
  const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay')
  document.querySelector('.print-sheet')?.remove()
  const host = document.createElement('div')
  host.className = 'print-sheet'
  document.body.append(host)
  try {
    const osmd = new OpenSheetMusicDisplay(host, {
      autoResize: false,
      backend: 'svg',
      pageFormat: 'A4_P',
      pageBackgroundColor: '#ffffff',
      drawTitle: true,
      drawComposer: true,
      drawPartNames: false,
      drawPartAbbreviations: false,
    })
    await osmd.load(normalizeForOsmd(xml))
    osmd.render()
  } catch (error) {
    host.remove()
    throw error
  }
  const previous = document.title
  document.title = title
  window.addEventListener(
    'afterprint',
    () => {
      host.remove()
      document.title = previous
    },
    { once: true },
  )
  window.print()
}
