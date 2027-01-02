/**
 * Editing the worship deck in the presenter window: delete, duplicate, move and hide slides,
 * change the words of text boxes, and save the result as a new .pptx.
 *
 * The opened file is changed in memory only; the original .pptx on disk is never touched.
 * Each edit returns where every slide came from, so prepared captions can follow (markers.ts).
 */
import {
  addElement, addMedia, addPicture, deleteElement, deleteSlide, duplicateSlide, insertSlideWithLayout, listSlideLayouts,
  moveSlide, reorderElement, resizeTable, savePptx, setElementFill, setSlideHidden, updateConnectorsForMoved,
} from '@genoffice/pptx-engine'
import { buildRenderSlide } from '@genoffice/pptx-render'
import type { RenderSlide } from '@genoffice/pptx-render'
import { assembleDeck, buildSlide, RENDER_WIDTH, type DeckSource, type PlayerDeck } from './deck'
import { applyFormat, type Box, type TextFormat } from './geometry'
import { boxLines, editable, setBoxLines, type ParagraphLike } from './textedit'

export type EditOp =
  | { kind: 'delete'; index: number }
  | { kind: 'duplicate'; index: number }
  | { kind: 'move'; index: number; to: number }
  | { kind: 'hide'; index: number; hidden: boolean }
  | { kind: 'text'; index: number; elementId: string; lines: string[] }
  /** a new blank slide after `index` */
  | { kind: 'newSlide'; index: number }
  | { kind: 'addText'; index: number; text: string; sizePt?: number; color?: string }
  /** `w`/`h`: the picture's own size in pixels, to keep its shape */
  | { kind: 'addImage'; index: number; bytes: Uint8Array; ext: string; w: number; h: number; name?: string }
  | { kind: 'addMedia'; index: number; media: 'audio' | 'video'; bytes: Uint8Array; ext: string; name?: string; poster: { bytes: Uint8Array; ext: string } }
  | { kind: 'deleteElement'; index: number; elementId: string }
  /** `color`: #RRGGBB or 'none' */
  | { kind: 'fill'; index: number; elementId: string; color: string }
  | { kind: 'format'; index: number; elementId: string; format: TextFormat }
  /** position and size after dragging (EMU) */
  | { kind: 'transform'; index: number; elementId: string; box: Box }
  | { kind: 'order'; index: number; elementId: string; dir: 'front' | 'back' | 'forward' | 'backward' }
  | { kind: 'addShape'; index: number; shape: ShapeKind }

export type ShapeKind = 'rect' | 'roundRect' | 'ellipse' | 'triangle' | 'rightArrow' | 'line' | 'lineArrow'
export const SHAPES: { kind: ShapeKind; label: string }[] = [
  { kind: 'rect', label: '사각형' },
  { kind: 'roundRect', label: '둥근 사각형' },
  { kind: 'ellipse', label: '원·타원' },
  { kind: 'triangle', label: '삼각형' },
  { kind: 'rightArrow', label: '화살표 (두꺼운)' },
  { kind: 'line', label: '선' },
  { kind: 'lineArrow', label: '선 화살표' },
]

export interface EditResult {
  deck: PlayerDeck
  /** old 1-based slide number of each new position (null = new slide) */
  newToOld: (number | null)[]
  /** slide to show after the edit */
  index: number
  /** element the edit added (to select it) */
  added?: string
  /** the opened file before the edit, for 실행 취소 */
  before: Snapshot
}

/**
 * The opened file at one moment. Slide objects in a snapshot are never changed afterwards: every edit
 * first swaps the slide it touches for a copy (see applyEdit), so snapshots share them and stay small.
 */
export interface Snapshot {
  slides: any[]
  entries: Map<string, Uint8Array>
}

export function takeSnapshot(source: DeckSource): Snapshot {
  return { slides: [...source.opened.deck.slides], entries: new Map(source.opened.archive.entries) }
}

export function restoreSnapshot(source: DeckSource, snap: Snapshot): void {
  source.opened.deck.slides = [...snap.slides]
  const { entries } = source.opened.archive
  entries.clear()
  for (const [k, v] of snap.entries) entries.set(k, v)
}

export interface TextBox {
  id: string
  name: string
  lines: string[]
}

/** Text boxes on a slide whose words can be changed here (top-level text and shapes). */
export function textBoxes(source: DeckSource, index: number): TextBox[] {
  const slide = source.opened.deck.slides[index]
  if (!slide) return []
  const out: TextBox[] = []
  for (const el of slide.elements as any[]) {
    if ((el.type !== 'text' && el.type !== 'shape') || !editable(el.text?.paragraphs)) continue
    out.push({ id: el.id, name: el.name ?? '', lines: boxLines(el.text.paragraphs as ParagraphLike[]) })
  }
  return out
}

/** What is on a slide, for the element list (pictures, sounds, videos, text, shapes). */
export interface SlideItem {
  id: string
  type: string
  label: string
  /** text or shape: has words / a fill that can be recoloured */
  text: boolean
  fill: boolean
  /** current look, shown in the format panel (first run of the words) */
  size: number | null
  bold: boolean
  italic: boolean
  underline: boolean
  color: string
  align: string
  /** '' when there is no plain fill colour */
  fillColor: string
  box: Box
  /** rotation in degrees */
  rot: number
  /** covers the whole slide (a background picture): dragging does not move it */
  cover: boolean
  /** corner handles keep the proportions */
  keepRatio: boolean
  line: boolean
}

export function slideItems(source: DeckSource, index: number): SlideItem[] {
  const slide = source.opened.deck.slides[index]
  if (!slide) return []
  const { cx: W, cy: H } = source.opened.deck.size
  const hex = (c: unknown) => (typeof c === 'string' && /^#[0-9a-f]{6}/i.test(c) ? c.slice(0, 7).toLowerCase() : '')
  return (slide.elements as any[]).map((el) => {
    const para = (el.text?.paragraphs ?? []).find((p: any) => p.runs.length)
    const run = para?.runs.find((r: any) => r.text && r.text !== '\n') ?? para?.runs[0]
    const o = el.transform.offset as Box
    const line = el.type === 'shape' && /^<p:cxnSp\b/.test(el.anchor.originalXml)
    const words = (el.text?.paragraphs ?? []).map((p: any) => p.runs.map((r: any) => r.text).join('')).join(' ').trim()
    const kind = el.type === 'picture' ? (el.media?.kind === 'audio' ? '음악' : el.media?.kind === 'video' ? '영상' : '그림')
      : el.type === 'text' ? '글상자' : el.type === 'shape' ? (SHAPES.find((s) => s.kind === (line && el.stroke?.tailEnd ? 'lineArrow' : el.presetGeometry))?.label ?? '도형') : el.type === 'group' ? '묶음' : el.type === 'table' ? '표' : el.type
    return {
      id: el.id as string,
      type: el.type as string,
      label: `${kind}${words ? `: ${words.slice(0, 18)}` : el.name ? ` (${String(el.name).slice(0, 18)})` : ''}`,
      text: (el.type === 'text' || el.type === 'shape') && !!el.text?.paragraphs,
      fill: (el.type === 'text' || el.type === 'shape') && !line,
      size: run?.fontSize ?? null,
      bold: !!run?.bold,
      italic: !!run?.italic,
      underline: !!run?.underline,
      color: hex(run?.color),
      align: para?.align ?? 'left',
      fillColor: el.fill?.type === 'solid' ? hex(el.fill.color) : '',
      box: { x: o.x, y: o.y, cx: o.cx, cy: o.cy },
      rot: (el.transform.rot ?? 0) / 60000,
      cover: el.type === 'picture' && !el.media && o.cx >= W * 0.95 && o.cy >= H * 0.95,
      keepRatio: el.type === 'picture' || el.type === 'group',
      line,
    }
  })
}

/** White or near-black, whichever can be read on this slide (a picture background counts as dark). */
function inkFor(slide: any, size: { cx: number; cy: number }): string {
  const covers = (el: any) => el.transform.offset.cx >= size.cx * 0.95 && el.transform.offset.cy >= size.cy * 0.95
  const top = [...slide.elements].reverse().find((el: any) => covers(el) && (el.type === 'picture' || el.fill?.type === 'solid'))
  if (top?.type === 'picture') return '#FFFFFF'
  const bg = top?.fill ?? slide.background
  if (bg && bg.type !== 'solid' && bg.type !== 'none') return '#FFFFFF'
  const hex = bg?.type === 'solid' ? bg.color : '#FFFFFF'
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#1A1A1A' : '#FFFFFF'
}

/** A box of the given share of the slide, centred. */
function centred(size: { cx: number; cy: number }, wShare: number, hShare: number) {
  const cx = Math.round(size.cx * wShare)
  const cy = Math.round(size.cy * hShare)
  return { x: Math.round((size.cx - cx) / 2), y: Math.round((size.cy - cy) / 2), cx, cy }
}

/** The slide as it would look with one element moved or resized (while dragging); nothing is changed. */
export function previewSlide(source: DeckSource, index: number, elementId: string, box: Box): RenderSlide {
  const { opened, media, metrics } = source
  const slide = opened.deck.slides[index]!
  const elements = (slide.elements as any[]).map((el) =>
    el.id === elementId ? { ...el, transform: { ...el.transform, offset: { ...box } } } : el,
  )
  return buildRenderSlide({ ...slide, elements } as typeof slide, opened.deck.size, {
    fitWidthPx: RENDER_WIDTH, media, metrics, slideNo: index + 1,
  })
}

/** A text box that grows with its words (PowerPoint's default): its frame follows the laid-out text. */
function fitHeight(source: DeckSource, index: number, el: any): void {
  if (el.type !== 'text' || el.text?.autofit !== 'resize' || el.transform.rot) return
  const { opened, media, metrics } = source
  const render = buildRenderSlide(opened.deck.slides[index]!, opened.deck.size, {
    fitWidthPx: RENDER_WIDTH, media, metrics, slideNo: index + 1,
  })
  const text = (render.nodes as any[]).find((n) => n.sourceId === el.id)?.text
  if (!text?.contentHeight) return
  const px = text.contentHeight + (text.insets?.t ?? 0) + (text.insets?.b ?? 0)
  const cy = Math.round((px / render.widthPx) * opened.deck.size.cx)
  if (Math.abs(cy - el.transform.offset.cy) < 12700) return
  el.transform = { ...el.transform, offset: { ...el.transform.offset, cy } }
  el.dirtyTransform = true
}

/** Applies one edit to the opened file. Returns null (and leaves the file as it was) when it cannot be done. */
export function applyEdit(source: DeckSource, deck: PlayerDeck, op: EditOp): EditResult | null {
  const before = takeSnapshot(source)
  const { slides } = source.opened.deck
  // Edit a copy of the slide, so the one in `before` keeps its state
  if (slides[op.index]) {
    source.opened.deck.slides = [...slides]
    source.opened.deck.slides[op.index] = structuredClone(slides[op.index]!)
  }
  try {
    const r = change(source, deck, op)
    if (r) return { ...r, before }
  } catch (e) {
    restoreSnapshot(source, before)
    throw e
  }
  restoreSnapshot(source, before)
  return null
}

function change(source: DeckSource, deck: PlayerDeck, op: EditOp): Omit<EditResult, 'before'> | null {
  const { opened } = source
  const n = deck.slides.length
  if (opened.deck.slides.length !== n) return null // out of step: refuse rather than guess
  const same = deck.slides.map((s) => s.no)
  const rebuilt = (newToOld: (number | null)[], index: number, fresh: number[] = [], added?: string): Omit<EditResult, 'before'> => {
    const raw = newToOld.map((old, k) => (old == null || fresh.includes(k) ? buildSlide(source, k) : deck.slides[old - 1]!))
    return { deck: assembleDeck(deck.name, deck.fonts, raw), newToOld, index, added }
  }
  const find = (id: string) => opened.deck.slides[op.index]?.elements.find((e: any) => e.id === id) as any
  switch (op.kind) {
    case 'delete': {
      if (!deleteSlide(opened, op.index)) return null
      const newToOld = same.filter((_, i) => i !== op.index)
      return rebuilt(newToOld, Math.min(op.index, newToOld.length - 1))
    }
    case 'duplicate': {
      if (!duplicateSlide(opened, op.index)) return null
      const newToOld: (number | null)[] = [...same]
      newToOld.splice(op.index + 1, 0, null)
      return rebuilt(newToOld, op.index + 1)
    }
    case 'move': {
      const to = Math.max(0, Math.min(n - 1, op.to))
      if (to === op.index || !moveSlide(opened, op.index, to)) return null
      const newToOld = [...same]
      const [moved] = newToOld.splice(op.index, 1)
      newToOld.splice(to, 0, moved!)
      return rebuilt(newToOld, to)
    }
    case 'hide': {
      setSlideHidden(opened.deck.slides[op.index]!, op.hidden)
      return rebuilt(same, op.index, [op.index])
    }
    case 'newSlide': {
      const layouts = listSlideLayouts(opened.archive)
      const layout = layouts.find((l) => l.layoutType === 'blank') ?? layouts[layouts.length - 1] ?? layouts[0]
      if (!layout || !insertSlideWithLayout(opened, op.index, layout.path)) return null
      const newToOld: (number | null)[] = [...same]
      newToOld.splice(op.index + 1, 0, null)
      return rebuilt(newToOld, op.index + 1)
    }
    case 'addText': {
      const slide = opened.deck.slides[op.index]
      if (!slide) return null
      const size = opened.deck.size
      const lines = op.text.split('\n')
      const box = addElement(slide, {
        kind: 'textbox',
        offset: centred(size, 0.8, 0.2),
        paragraphs: lines.map((t) => ({
          align: 'center',
          runs: [{ text: t, fontSize: op.sizePt ?? 54, color: op.color ?? inkFor(slide, size), bold: true }],
        })) as any,
      })
      fitHeight(source, op.index, box)
      return rebuilt(same, op.index, [op.index], box.id)
    }
    case 'addImage': {
      const slide = opened.deck.slides[op.index]
      if (!slide) return null
      const size = opened.deck.size
      const k = Math.min((size.cx * 0.9) / op.w, (size.cy * 0.9) / op.h)
      const cx = Math.round(op.w * k)
      const cy = Math.round(op.h * k)
      const added = addPicture(opened, slide, {
        bytes: op.bytes, ext: op.ext, name: op.name,
        offset: { x: Math.round((size.cx - cx) / 2), y: Math.round((size.cy - cy) / 2), cx, cy },
      })
      return added ? rebuilt(same, op.index, [op.index], added.id) : null
    }
    case 'addMedia': {
      const size = opened.deck.size
      const offset = op.media === 'video'
        ? centred(size, 0.7, 0.7)
        : { x: Math.round(size.cx * 0.02), y: Math.round(size.cy * 0.86), cx: Math.round(size.cx * 0.07), cy: Math.round(size.cx * 0.07) }
      const r = addMedia(opened, op.index, { kind: op.media, bytes: op.bytes, ext: op.ext, name: op.name, offset, poster: op.poster })
      return r ? rebuilt(same, op.index, [op.index], r.elementId) : null
    }
    case 'deleteElement': {
      const slide = opened.deck.slides[op.index]
      if (!slide || !deleteElement(opened, slide, op.elementId)) return null
      return rebuilt(same, op.index, [op.index])
    }
    case 'fill': {
      const slide = opened.deck.slides[op.index]
      if (!slide || !setElementFill(opened, slide, op.elementId, op.color)) return null
      return rebuilt(same, op.index, [op.index])
    }
    case 'format': {
      const el = find(op.elementId)
      if (!el?.text?.paragraphs || !applyFormat(el, op.format)) return null
      fitHeight(source, op.index, el)
      return rebuilt(same, op.index, [op.index])
    }
    case 'transform': {
      const slide = opened.deck.slides[op.index]!
      const el = find(op.elementId)
      if (!el) return null
      const o = el.transform.offset as Box
      const box = { x: Math.round(op.box.x), y: Math.round(op.box.y), cx: Math.round(op.box.cx), cy: Math.round(op.box.cy) }
      if (o.x === box.x && o.y === box.y && o.cx === box.cx && o.cy === box.cy) return null
      const resized = o.cx !== box.cx || o.cy !== box.cy
      if (el.type === 'table' && resized) {
        resizeTable(slide, el.id, box.cx, box.cy) // columns and rows follow the frame
        box.cx = el.transform.offset.cx
        box.cy = el.transform.offset.cy
      }
      el.transform = { ...el.transform, offset: box }
      el.dirtyTransform = true
      if (resized) fitHeight(source, op.index, el)
      updateConnectorsForMoved(slide, [el.id])
      return rebuilt(same, op.index, [op.index])
    }
    case 'order': {
      if (!reorderElement(opened.deck.slides[op.index]!, op.elementId, op.dir)) return null
      return rebuilt(same, op.index, [op.index])
    }
    case 'addShape': {
      const size = opened.deck.size
      const line = op.shape === 'line' || op.shape === 'lineArrow'
      const side = Math.round(size.cy * 0.3)
      const wide = op.shape === 'ellipse' || op.shape === 'triangle' ? side : Math.round(side * 1.6)
      const el = addElement(opened.deck.slides[op.index]!, {
        kind: op.shape,
        offset: line
          ? { x: Math.round(size.cx * 0.3), y: Math.round(size.cy / 2), cx: Math.round(size.cx * 0.4), cy: 0 }
          : { x: Math.round((size.cx - wide) / 2), y: Math.round((size.cy - side) / 2), cx: wide, cy: side },
        ...(line
          ? { stroke: { color: inkFor(opened.deck.slides[op.index], size), widthEmu: 12700 * 4 } }
          : {
              fillColor: '#2F6FDE',
              bodyPr: { anchor: 'ctr' as const },
              paragraphs: [{ align: 'center', runs: [{ text: '', fontSize: 32, color: '#FFFFFF' }] }] as any,
            }),
      })
      // addElement writes the centring to the file but not to the model it draws from
      if (!line && el.text) (el.text as any).anchor = 'middle'
      return rebuilt(same, op.index, [op.index], el.id)
    }
    case 'text': {
      const el = find(op.elementId)
      if (!el?.text?.paragraphs || !setBoxLines(el.text.paragraphs, op.lines)) return null
      el.dirty = true
      fitHeight(source, op.index, el)
      return rebuilt(same, op.index, [op.index])
    }
  }
}

/** The edited deck as a .pptx file. */
export async function savedPptx(source: DeckSource): Promise<Blob> {
  const bytes = await savePptx(source.opened)
  return new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' })
}

/** Offers a file to the browser's downloads (Safari and Chrome). */
export function download(blob: Blob, name: string): void {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}

/** A small PNG for a sound's icon or a video's poster frame (the engine cannot draw one in the browser). */
export async function posterPng(media: 'audio' | 'video', file: File): Promise<{ bytes: Uint8Array; ext: string }> {
  const canvas = document.createElement('canvas')
  canvas.width = 640
  canvas.height = media === 'video' ? 360 : 640
  const g = canvas.getContext('2d')!
  g.fillStyle = '#1b2333'
  g.fillRect(0, 0, canvas.width, canvas.height)
  if (media === 'video') {
    try {
      const url = URL.createObjectURL(file)
      const v = document.createElement('video')
      v.muted = true
      v.preload = 'auto'
      v.src = url
      await new Promise<void>((res, rej) => {
        v.onloadeddata = () => res()
        v.onerror = () => rej(new Error('video'))
        setTimeout(() => rej(new Error('timeout')), 4000)
      })
      v.currentTime = Math.min(0.5, (v.duration || 1) / 2)
      await new Promise<void>((res) => { v.onseeked = () => res(); setTimeout(res, 1500) })
      g.drawImage(v, 0, 0, canvas.width, canvas.height)
      URL.revokeObjectURL(url)
    } catch {
      /* a plain dark poster is fine */
    }
  } else {
    g.fillStyle = '#2f6fde'
    g.beginPath()
    g.arc(320, 320, 260, 0, Math.PI * 2)
    g.fill()
    g.fillStyle = '#fff'
    g.font = 'bold 340px sans-serif'
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText('♪', 320, 340)
  }
  const blob: Blob = await new Promise((res) => canvas.toBlob((b) => res(b!), 'image/png'))
  return { bytes: new Uint8Array(await blob.arrayBuffer()), ext: 'png' }
}
