/**
 * The arithmetic of editing an element by hand, without browser or engine: moving and resizing a box
 * (also a rotated one), snapping to the slide's centre, and text formatting of a whole box.
 */

/** Position and size in EMU (or any one unit). */
export interface Box {
  x: number
  y: number
  cx: number
  cy: number
}

/** Which edges a handle drags: -1 left/top, 1 right/bottom, 0 neither. */
export interface Handle {
  h: -1 | 0 | 1
  v: -1 | 0 | 1
}

const rotate = (x: number, y: number, deg: number) => {
  const a = (deg * Math.PI) / 180
  return { x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) }
}

/** Is the point inside the (rotated) box, grown by `pad` on each side? */
export function hits(b: Box, rot: number, px: number, py: number, pad = 0): boolean {
  const p = rotate(px - (b.x + b.cx / 2), py - (b.y + b.cy / 2), -rot)
  return Math.abs(p.x) <= b.cx / 2 + pad && Math.abs(p.y) <= b.cy / 2 + pad
}

/**
 * The box after dragging a handle by (dx, dy). The opposite edge or corner stays where it is, also when
 * the box is rotated. `ratio` keeps the proportions (corners only). Sizes stop at `min`.
 */
export function resizeBox(b: Box, rot: number, handle: Handle, dx: number, dy: number, ratio: boolean, min: number): Box {
  const d = rotate(dx, dy, -rot)
  let cx = handle.h ? Math.max(Math.min(min, b.cx), b.cx + handle.h * d.x) : b.cx
  let cy = handle.v ? Math.max(Math.min(min, b.cy), b.cy + handle.v * d.y) : b.cy
  if (ratio && handle.h && handle.v && b.cx > 0 && b.cy > 0) {
    const k = Math.max(cx / b.cx, cy / b.cy)
    cx = b.cx * k
    cy = b.cy * k
  }
  const shift = rotate((handle.h * (cx - b.cx)) / 2, (handle.v * (cy - b.cy)) / 2, rot)
  return { x: b.x + b.cx / 2 + shift.x - cx / 2, y: b.y + b.cy / 2 + shift.y - cy / 2, cx, cy }
}

/** Moves the box, catching the slide's centre lines when within `near`. */
export function moveBox(
  b: Box, dx: number, dy: number, size: { cx: number; cy: number }, near: number,
): { box: Box; snapX: boolean; snapY: boolean } {
  const box = { ...b, x: b.x + dx, y: b.y + dy }
  const midX = (size.cx - b.cx) / 2
  const midY = (size.cy - b.cy) / 2
  const snapX = Math.abs(box.x - midX) <= near
  const snapY = Math.abs(box.y - midY) <= near
  if (snapX) box.x = midX
  if (snapY) box.y = midY
  return { box, snapX, snapY }
}

export interface TextFormat {
  /** font size in points */
  size?: number
  /** change every size by this factor, keeping the differences between lines */
  scale?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  /** #RRGGBB */
  color?: string
  align?: 'left' | 'center' | 'right'
}

/**
 * Formats all words of an element (engine model, in place). A value set here must stop being
 * "inherited": the engine leaves colours and sizes that come from the theme or layout out of the saved file.
 */
export function applyFormat(el: any, f: TextFormat): boolean {
  const paragraphs = el.text?.paragraphs as any[] | undefined
  if (!paragraphs?.length) return false
  const runs = paragraphs.flatMap((p) => p.runs)
  let touched = false
  for (const r of runs) {
    const size = f.size ?? (f.scale && r.fontSize ? Math.round(r.fontSize * f.scale) : undefined)
    if (size !== undefined) {
      r.fontSize = Math.max(6, Math.min(400, size))
      delete r.fontSizeImplicit
    }
    if (f.bold !== undefined) {
      r.bold = f.bold
      delete r.boldImplicit
    }
    if (f.italic !== undefined) {
      r.italic = f.italic
      delete r.italicImplicit
    }
    if (f.underline !== undefined) {
      r.underline = f.underline
      delete r.underlineImplicit
      if (!f.underline) delete r.underlineStyle
    }
    if (f.color) {
      r.color = f.color
      delete r.colorNodeXml
      delete r.colorFollowsTheme
      delete r.colorInherited
    }
    touched = true
  }
  if (touched && (f.size ?? f.scale ?? f.bold ?? f.italic ?? f.underline ?? f.color) !== undefined) el.dirty = true
  if (f.align) {
    for (const p of paragraphs) p.align = f.align
    el.dirtyPPr = { ...el.dirtyPPr, align: true }
    touched = true
  }
  return touched
}
