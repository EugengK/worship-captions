/**
 * Translated caption band at the bottom of the projector screen.
 *
 * Shows the latest lines from the caption hub and hides itself after 8 s without new ones.
 * While translation is off (hymns, creed, Bible reading) it stays hidden, except for the
 * last sentence or two still arriving in the first seconds after it was switched off.
 * A slide with prepared captions (responsive reading, Bible verses…) shows those for as long as
 * the slide is up; if live translation is on there too, live captions take over while they come.
 */
import React, { useEffect, useRef, useState } from 'react'
import { Hub, type CaptionLine } from './link'

const HIDE_AFTER_MS = 8000
const GRACE_AFTER_OFF_MS = 6000
/** Projectors often cut off the screen's edges, so the band sits above the bottom by default (% of height) */
export const DEFAULT_LIFT = 8
/** A prepared caption longer than this (characters, all languages) is drawn smaller, so a slide
 * with several Bible verses is not hidden behind the band (about four lines at the default size). */
const FIT_CHARS = 240
const MIN_FIT = 0.6

/** Text size factor for a prepared caption: 1 up to FIT_CHARS, then shrinking with its length. */
export function fitScale(chars: number, limit = FIT_CHARS, min = MIN_FIT): number {
  return chars <= limit ? 1 : Math.max(min, Math.sqrt(limit / chars))
}

/** A live caption longer than this (characters, all picked languages together) is drawn smaller, so a
 * long sentence does not fill more than about a third of the screen. */
const FIT_LIVE_CHARS = 150
const MIN_FIT_LIVE = 0.55

export function CaptionBand({
  translate,
  langs,
  fixed,
  scale = 1,
  lift = DEFAULT_LIFT,
}: {
  translate: boolean
  langs: string[]
  fixed: Record<string, string> | null
  scale?: number
  lift?: number
}): React.ReactElement | null {
  const [lines, setLines] = useState<CaptionLine[]>([])
  const [visible, setVisible] = useState(false)
  const hideTimer = useRef<number | undefined>(undefined)
  const offSince = useRef<number | null>(translate ? null : 0)

  useEffect(() => {
    if (translate) {
      offSince.current = null
    } else {
      offSince.current = Date.now()
      const t = window.setTimeout(() => setVisible(false), GRACE_AFTER_OFF_MS)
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
        setLines(next)
        setVisible(true)
        window.clearTimeout(hideTimer.current)
        hideTimer.current = window.setTimeout(() => setVisible(false), HIDE_AFTER_MS)
      } else if (msg.type === 'clear') {
        window.clearTimeout(hideTimer.current)
        setVisible(false)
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
  const liveNow = translate && visible && lines.length > 0
  const source =
    fixed && !liveNow ? langs.filter((c) => fixed[c]).map((c) => ({ lang: c, text: fixed[c]! })) : lines
  const shown = langs.map((c) => source.find((l) => l.lang === c)).filter((l): l is CaptionLine => !!l)
  if (!shown.length) return null
  const prepared = !!fixed && !liveNow
  const chars = shown.reduce((n, l) => n + l.text.length, 0)
  const fit = prepared ? fitScale(chars) : fitScale(chars, FIT_LIVE_CHARS, MIN_FIT_LIVE)
  return (
    <div
      className={`caption-band n${shown.length}${fixed && !liveNow ? ' fixed' : ''}`}
      aria-live="polite"
      style={{ opacity: fixed || visible ? 1 : 0, ['--cap' as string]: scale * fit, bottom: `${lift}vh` }}
    >
      {shown.map((l, i) => (
        <div key={i} lang={l.lang} className={i === 0 ? 'caption-first' : 'caption-second'}>
          {l.text}
        </div>
      ))}
    </div>
  )
}
