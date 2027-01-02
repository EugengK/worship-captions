/**
 * The current slide while editing: click an element to select it, drag to move it, drag its handles to
 * resize it, double-click to change its words. The slide is redrawn as it will look while dragging;
 * the file changes once, on release (one step for 실행 취소).
 */
import React, { useEffect, useRef, useState } from 'react'
import type { RenderSlide } from '@genoffice/pptx-render'
import { SlideThumb } from 'ieum-slides/SlideThumb'
import type { DeckSource } from './deck'
import { previewSlide, type SlideItem } from './edit'
import { hits, moveBox, resizeBox, type Box, type Handle } from './geometry'

const HANDLES: { h: Handle['h']; v: Handle['v']; cursor: string }[] = [
  { h: -1, v: -1, cursor: 'nwse-resize' }, { h: 0, v: -1, cursor: 'ns-resize' }, { h: 1, v: -1, cursor: 'nesw-resize' },
  { h: -1, v: 0, cursor: 'ew-resize' }, { h: 1, v: 0, cursor: 'ew-resize' },
  { h: -1, v: 1, cursor: 'nesw-resize' }, { h: 0, v: 1, cursor: 'ns-resize' }, { h: 1, v: 1, cursor: 'nwse-resize' },
]

interface Drag {
  item: SlideItem
  handle: Handle | null
  /** element to select if the mouse does not move (a click) */
  click: string | null
  x: number
  y: number
  moved: boolean
  box: Box
}

export function SlideEditor({
  source, index, render, images, width, items, selected, onSelect, onBox, onEditText,
}: {
  source: DeckSource
  index: number
  render: RenderSlide
  images: Map<string, HTMLImageElement>
  width: number
  items: SlideItem[]
  selected: string | null
  onSelect: (id: string | null) => void
  onBox: (id: string, box: Box) => void
  onEditText: (id: string) => void
}) {
  const size = source.opened.deck.size
  const k = width / size.cx // screen pixels per EMU
  const root = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const frame = useRef(0)
  const [live, setLive] = useState<{ id: string; box: Box; slide: RenderSlide; snapX: boolean; snapY: boolean } | null>(null)

  // The redrawn slide has arrived (or another slide is up): drop the preview
  useEffect(() => setLive(null), [render])
  useEffect(() => () => cancelAnimationFrame(frame.current), [])

  const at = (e: { clientX: number; clientY: number }) => {
    const r = root.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k }
  }
  /** Topmost element under the pointer (the list runs from back to front). */
  const under = (p: { x: number; y: number }) => [...items].reverse().find((it) => hits(it.box, it.rot, p.x, p.y, 4 / k)) ?? null

  const start = (e: React.PointerEvent, handle: Handle | null) => {
    if (e.button !== 0) return
    e.stopPropagation()
    const p = at(e)
    const top = under(p)
    const current = items.find((it) => it.id === selected)
    // Dragging inside the selected element moves that one, even when another lies on top of it
    const item = handle ? current : current && !current.cover && hits(current.box, current.rot, p.x, p.y, 4 / k) ? current : top
    if (!item) {
      onSelect(null)
      return
    }
    if (item !== current) onSelect(item.id)
    root.current!.setPointerCapture(e.pointerId)
    drag.current = { item, handle, click: handle ? null : (top?.id ?? null), x: p.x, y: p.y, moved: false, box: item.box }
  }

  const move = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const p = at(e)
    const dx = p.x - d.x
    const dy = p.y - d.y
    if (!d.moved && Math.hypot(dx, dy) * k < 4) return // a click that trembled
    if (!d.handle && d.item.cover) return // a full-slide background stays put
    d.moved = true
    let snapX = false
    let snapY = false
    if (d.handle) {
      const ratio = d.item.keepRatio !== e.shiftKey
      d.box = resizeBox(d.item.box, d.item.rot, d.handle, dx, dy, ratio, size.cx * 0.01)
    } else {
      const m = moveBox(d.item.box, dx, dy, size, 7 / k)
      d.box = m.box
      snapX = m.snapX
      snapY = m.snapY
    }
    const { box, item } = d
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() =>
      setLive({ id: item.id, box, slide: previewSlide(source, index, item.id, box), snapX, snapY }),
    )
  }

  const end = (e: React.PointerEvent, commit: boolean) => {
    const d = drag.current
    drag.current = null
    if (!d) return
    cancelAnimationFrame(frame.current)
    if (root.current!.hasPointerCapture(e.pointerId)) root.current!.releasePointerCapture(e.pointerId)
    if (commit && d.moved) {
      setLive((l) => (l ? { ...l, snapX: false, snapY: false } : l))
      onBox(d.item.id, d.box)
    } else {
      setLive(null)
      if (commit && d.click && d.click !== selected) onSelect(d.click)
    }
  }

  const sel = items.find((it) => it.id === selected)
  const box = sel && (live?.id === sel.id ? live.box : sel.box)
  return (
    <div
      ref={root}
      className="slide-editor"
      style={{ width, height: size.cy * k }}
      onPointerDown={(e) => start(e, null)}
      onPointerMove={move}
      onPointerUp={(e) => end(e, true)}
      onPointerCancel={(e) => end(e, false)}
      onDoubleClick={(e) => {
        const it = under(at(e))
        if (it?.text) onEditText(it.id)
      }}
    >
      <SlideThumb slide={live?.slide ?? render} images={images} width={width} />
      {live?.snapX && <div className="guide" style={{ left: '50%', top: 0, width: 1, height: '100%' }} />}
      {live?.snapY && <div className="guide" style={{ top: '50%', left: 0, height: 1, width: '100%' }} />}
      {sel && box && (
        <div
          className="sel-box"
          style={{
            left: box.x * k, top: box.y * k, width: box.cx * k, height: box.cy * k,
            transform: sel.rot ? `rotate(${sel.rot}deg)` : undefined,
          }}
        >
          {HANDLES.filter((h) => !(sel.line && ((h.h && !box.cx) || (h.v && !box.cy)))).map((h) => (
            <span
              key={`${h.h}${h.v}`}
              className="handle"
              style={{ left: `${(h.h + 1) * 50}%`, top: `${(h.v + 1) * 50}%`, cursor: h.cursor }}
              onPointerDown={(e) => start(e, h)}
            />
          ))}
        </div>
      )}
    </div>
  )
}
