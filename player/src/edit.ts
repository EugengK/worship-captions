/**
 * Editing the worship deck in the presenter window: delete, duplicate, move and hide slides,
 * change the words of text boxes, and save the result as a new .pptx.
 *
 * The opened file is changed in memory only; the original .pptx on disk is never touched.
 * Each edit returns where every slide came from, so prepared captions can follow (markers.ts).
 */
import {
  addElement, addMedia, addPicture, deleteElement, deleteSlide, duplicateSlide, insertSlideWithLayout, listSlideLayouts,
  moveSlide, savePptx, setElementFill, setSlideHidden,
} from '@genoffice/pptx-engine'
import { assembleDeck, buildSlide, type DeckSource, type PlayerDeck } from './deck'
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
  | { kind: 'fill'; index: number; elementId: string; color: string }
  | { kind: 'textColor'; index: number; elementId: string; color: string }

export interface EditResult {
  deck: PlayerDeck
  /** old 1-based slide number of each new position (null = new slide) */
  newToOld: (number | null)[]
  /** slide to show after the edit */
  index: number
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
}

export function slideItems(source: DeckSource, index: number): SlideItem[] {
  const slide = source.opened.deck.slides[index]
  if (!slide) return []
  return (slide.elements as any[]).map((el) => {
    const words = (el.text?.paragraphs ?? []).map((p: any) => p.runs.map((r: any) => r.text).join('')).join(' ').trim()
    const kind = el.type === 'picture' ? (el.media?.kind === 'audio' ? '음악' : el.media?.kind === 'video' ? '영상' : '그림')
      : el.type === 'text' ? '글상자' : el.type === 'shape' ? '도형' : el.type === 'group' ? '묶음' : el.type === 'table' ? '표' : el.type
    return {
      id: el.id as string,
      type: el.type as string,
      label: `${kind}${words ? `: ${words.slice(0, 18)}` : el.name ? ` (${String(el.name).slice(0, 18)})` : ''}`,
      text: (el.type === 'text' || el.type === 'shape') && !!el.text?.paragraphs,
      fill: el.type === 'text' || el.type === 'shape',
    }
  })
}

/** A box of the given share of the slide, centred. */
function centred(size: { cx: number; cy: number }, wShare: number, hShare: number) {
  const cx = Math.round(size.cx * wShare)
  const cy = Math.round(size.cy * hShare)
  return { x: Math.round((size.cx - cx) / 2), y: Math.round((size.cy - cy) / 2), cx, cy }
}

export function applyEdit(source: DeckSource, deck: PlayerDeck, op: EditOp): EditResult | null {
  const { opened } = source
  const n = deck.slides.length
  if (opened.deck.slides.length !== n) return null // out of step: refuse rather than guess
  const same = deck.slides.map((s) => s.no)
  const rebuilt = (newToOld: (number | null)[], index: number, fresh: number[] = []): EditResult => {
    const raw = newToOld.map((old, k) => (old == null || fresh.includes(k) ? buildSlide(source, k) : deck.slides[old - 1]!))
    return { deck: assembleDeck(deck.name, deck.fonts, raw), newToOld, index }
  }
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
      addElement(slide, {
        kind: 'textbox',
        offset: centred(size, 0.8, 0.2),
        paragraphs: lines.map((t) => ({
          align: 'center',
          runs: [{ text: t, fontSize: op.sizePt ?? 54, color: op.color ?? '#FFFFFF', bold: true }],
        })) as any,
      })
      return rebuilt(same, op.index, [op.index])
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
      return added ? rebuilt(same, op.index, [op.index]) : null
    }
    case 'addMedia': {
      const size = opened.deck.size
      const offset = op.media === 'video'
        ? centred(size, 0.7, 0.7)
        : { x: Math.round(size.cx * 0.02), y: Math.round(size.cy * 0.86), cx: Math.round(size.cx * 0.07), cy: Math.round(size.cx * 0.07) }
      const r = addMedia(opened, op.index, { kind: op.media, bytes: op.bytes, ext: op.ext, name: op.name, offset, poster: op.poster })
      return r ? rebuilt(same, op.index, [op.index]) : null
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
    case 'textColor': {
      const el = opened.deck.slides[op.index]?.elements.find((e: any) => e.id === op.elementId) as any
      if (!el?.text?.paragraphs) return null
      for (const p of el.text.paragraphs) for (const r of p.runs) { r.color = op.color; r.colorNodeXml = undefined }
      el.dirty = true
      return rebuilt(same, op.index, [op.index])
    }
    case 'text': {
      const el = opened.deck.slides[op.index]?.elements.find((e: any) => e.id === op.elementId) as any
      if (!el?.text?.paragraphs || !setBoxLines(el.text.paragraphs, op.lines)) return null
      el.dirty = true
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
