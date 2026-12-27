/**
 * Translated caption band at the bottom of the projector screen.
 *
 * The band is a fixed-height window (so it never covers more than a set part of the slide):
 * live sentences stack up inside it and, when a new one arrives, the older ones roll upward
 * (like a scrolling paper) and fade out at the top. A sentence too long for its window is drawn
 * smaller until it fits. Hides itself after 8 s without new ones.
 * While translation is off (hymns, creed, Bible reading) it stays hidden, except for the
 * last sentence or two still arriving in the first seconds after it was switched off.
 * A slide with prepared captions (responsive reading, Bible verses…) shows those for as long as
 * the slide is up (shrunk to fit the same window); if live translation is on there too, live
 * captions take over while they come.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Hub, type CaptionLayout, type CaptionLine } from './link'

const HIDE_AFTER_MS = 8000
const GRACE_AFTER_OFF_MS = 6000
/** Projectors often cut off the screen's edges, so the band sits above the bottom by default (% of height) */
export const DEFAULT_LIFT = 8
/** Height of the window per language (vh, at the default size): live ≈ 2 lines, prepared a bit more.
 * With three or more languages the window per language is smaller. */
const LIVE_VH = [0, 11, 9.5, 8, 7]
const FIXED_VH = [0, 13, 12, 10, 8]
/** Screen height (vh) the band window takes for n languages, as in a prepared caption (the tall size) */
export function bandHeightVh(n: number, scale = 1): number {
  const k = Math.max(1, Math.min(n, 4))
  return FIXED_VH[k] * scale * k + 3.4
}
const MIN_FIT_LIVE = 0.6
const MIN_FIT_FIXED = 0.45
const KEEP = 6
const ROLL_MS = 380

interface Item {
  id: number
  texts: Record<string, string>
}

export function CaptionBand({
  translate,
  langs,
  fixed,
  scale = 1,
  lift = DEFAULT_LIFT,
  layout = 'overlay',
  onActive,
}: {
  translate: boolean
  langs: string[]
  fixed: Record<string, string> | null
  scale?: number
  lift?: number
  layout?: CaptionLayout
  /** Tells the page whether a caption is on screen now (the 'auto' layout shrinks the slide then) */
  onActive?: (active: boolean) => void
}): React.ReactElement | null {
  const [items, setItems] = useState<Item[]>([])
  const [visible, setVisible] = useState(false)
  const visibleRef = useRef(false)
  const nextId = useRef(1)
  const hideTimer = useRef<number | undefined>(undefined)
  const offSince = useRef<number | null>(translate ? null : 0)
  const bandRef = useRef<HTMLDivElement>(null)
  const lastKey = useRef('')

  const show = (v: boolean) => {
    visibleRef.current = v
    setVisible(v)
  }

  useEffect(() => {
    if (translate) {
      offSince.current = null
    } else {
      offSince.current = Date.now()
      const t = window.setTimeout(() => show(false), GRACE_AFTER_OFF_MS)
      return () => window.clearTimeout(t)
    }
  }, [translate])

  useEffect(() => {
    const hub = new Hub((msg) => {
      // Prepared slide captions come from the presenter for the congregation phones; this band
      // already shows them from the slide itself
      if (msg.type === 'caption' && Array.isArray(msg.lines) && msg.source !== 'slide') {
        const off = offSince.current
        if (off !== null && Date.now() - off > GRACE_AFTER_OFF_MS) return
        const next = msg.lines.filter((l) => l && typeof l.text === 'string' && l.text.trim())
        if (!next.length) return
        const texts: Record<string, string> = {}
        for (const l of next as CaptionLine[]) texts[l.lang] = l.text
        const item = { id: nextId.current++, texts }
        // After the band has faded out, start again with an empty window
        setItems((old) => (visibleRef.current ? [...old, item].slice(-KEEP) : [item]))
        show(true)
        window.clearTimeout(hideTimer.current)
        hideTimer.current = window.setTimeout(() => show(false), HIDE_AFTER_MS)
      } else if (msg.type === 'clear') {
        window.clearTimeout(hideTimer.current)
        show(false)
      }
    })
    return () => {
      hub.close()
      window.clearTimeout(hideTimer.current)
    }
  }, [])

  // Only the languages picked on the presenter screen, in that order. On a slide with prepared
  // captions where live translation is also on (the preacher speaks over a Bible verse), a fresh
  // live caption shows for a few seconds, then the prepared one comes back.
  const liveNow = translate && visible && items.length > 0
  const prepared = !!fixed && !liveNow
  const shownItems: Item[] = prepared ? [{ id: 0, texts: fixed! }] : liveNow ? items : []
  const shownLangs = langs.filter((c) => shownItems.some((it) => it.texts[c]))
  const n = shownLangs.length
  const key = `${prepared ? 'p' : 'l'}|${shownItems[shownItems.length - 1]?.id ?? ''}|${shownLangs.join()}|${prepared ? JSON.stringify(fixed) : ''}`

  // Fit the newest sentence into its window, then roll the older ones up
  useLayoutEffect(() => {
    const band = bandRef.current
    if (!band) return
    const blocks = Array.from(band.querySelectorAll<HTMLElement>('.roll-lang'))
    const minFit = prepared ? MIN_FIT_FIXED : MIN_FIT_LIVE
    let fit = 1
    band.style.setProperty('--fit', '1')
    for (let k = 0; k < 12 && fit > minFit; k++) {
      const over = blocks.some((b) => {
        const last = b.firstElementChild?.lastElementChild as HTMLElement | null | undefined
        return !!last && last.offsetHeight > b.clientHeight + 1
      })
      if (!over) break
      fit = Math.max(minFit, fit - 0.06)
      band.style.setProperty('--fit', String(fit))
    }
    if (!prepared && key !== lastKey.current && lastKey.current.startsWith('l|')) {
      for (const b of blocks) {
        const inner = b.firstElementChild as HTMLElement | null
        const last = inner?.lastElementChild as HTMLElement | null | undefined
        if (inner && last && inner.children.length > 1 && typeof inner.animate === 'function') {
          const d = last.offsetHeight + parseFloat(getComputedStyle(last).marginTop || '0')
          inner.animate([{ transform: `translateY(${d}px)` }, { transform: 'translateY(0)' }], {
            duration: ROLL_MS,
            easing: 'ease-out',
          })
        }
      }
    }
    lastKey.current = key
  })

  const active = n > 0 && (!!fixed || visible)
  useEffect(() => {
    onActive?.(active)
  }, [active, onActive])

  if (!n) return null
  // In the caption-only strip the window is always the tall size, so it fills the strip
  const perLang = (prepared || layout === 'strip' ? FIXED_VH : LIVE_VH)[Math.min(n, 4)] * scale
  return (
    <div
      ref={bandRef}
      className={`caption-band roll n${n}${prepared ? ' fixed' : ' live'} ${layout}`}
      aria-live="polite"
      style={{
        opacity: fixed || visible ? 1 : 0,
        ['--cap' as string]: scale,
        bottom: `${lift}vh`,
        height: `calc(${perLang * n}vh + 3.4vh)`,
      }}
    >
      {shownLangs.map((c, i) => (
        <div key={c} lang={c} className={`roll-lang ${i === 0 ? 'caption-first' : 'caption-second'}`}>
          <div className="roll-inner">
            {shownItems
              .filter((it) => it.texts[c])
              .map((it) => (
                <div key={it.id} className="roll-item">
                  {it.texts[c]}
                </div>
              ))}
          </div>
        </div>
      ))}
    </div>
  )
}
