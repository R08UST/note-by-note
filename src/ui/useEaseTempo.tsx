import { useEffect, useRef, useState } from 'react'
import { acceptEase, EASE_START, noteTry } from '../train/easeTempo'

/**
 * Offers a slower tempo when one drill item keeps failing, and climbs back up as takes come clean.
 * `retry` replays the current item. It is called once the slower tempo is in place.
 */
export function useEaseTempo(bpm: number, setBpm: (bpm: number) => void, retry: () => void) {
  const state = useRef(EASE_START)
  const pending = useRef(false)
  const [offer, setOffer] = useState<{ item: string; from: number; to: number } | null>(null)

  useEffect(() => {
    if (!pending.current) return
    pending.current = false
    retry()
  })

  return {
    /** True while the player is still below the tempo that was too fast. */
    easing: () => state.current.from != null,
    /** Record a finished take. Returns the offered tempo, and whether the tempo was moved back up. */
    note(take: { item: string; bpm: number; clean: boolean }): { offered: boolean; climbed: boolean } {
      const step = noteTry(state.current, take)
      state.current = step.state
      setOffer(step.offer == null ? null : { item: take.item, from: take.bpm, to: step.offer })
      if (step.next != null) setBpm(step.next)
      return { offered: step.offer != null, climbed: step.next != null }
    },
    dismiss: () => setOffer(null),
    /** The offer for this item, unless the player has already changed the tempo. */
    offerFor: (item: string) => (offer && offer.item === item && offer.from === bpm ? offer.to : null),
    accept() {
      if (!offer) return
      state.current = acceptEase(state.current, offer.to)
      pending.current = true
      setOffer(null)
      setBpm(offer.to)
    },
  }
}

export function EaseOffer({ bpm, onAccept }: { bpm: number | null; onAccept: () => void }) {
  if (bpm == null) return null
  return (
    <div className="promote-offer" role="status">
      <p>这题连着几遍没过。先慢下来弹顺，之后每过一遍加 5，直到回到原来的速度。</p>
      <button type="button" className="button primary" onClick={onAccept}>降到 {bpm} 再练</button>
    </div>
  )
}
