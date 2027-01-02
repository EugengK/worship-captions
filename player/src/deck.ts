/**
 * Opens a .pptx in the browser with IeumOffice's engine and prepares everything the
 * presenter and audience windows draw: render trees, image URLs, embedded fonts,
 * audio and video clips and the [번역 ON]/[번역 OFF] notes markers.
 */
import { openPptx, getSlideNotes, getSlideHidden, listEmbeddedFonts } from '@genoffice/pptx-engine'
import type { EmbeddedFontFace, OpenedPptx } from '@genoffice/pptx-engine'
import { buildRenderSlide } from '@genoffice/pptx-render'
import type { RenderSlide } from '@genoffice/pptx-render'
import { CanvasMetrics, registerFonts } from './fonts'
import { autoplayIds, mediaVolume, notesMarker, translationStates } from './markers'

/** Width the slides are laid out at; screens scale this up or down. */
export const RENDER_WIDTH = 1920

export interface AudioClip {
  /** Element id: the matching render node is the speaker icon, hidden on the projector */
  sourceId: string
  url: string
  /** PowerPoint starts it by itself on entering the slide (not on a click) */
  autoplay: boolean
}

export interface VideoClip {
  sourceId: string
  url: string
  /** PowerPoint starts it by itself on entering the slide; otherwise the first "next" starts it */
  autoplay: boolean
  /** Where the video sits, in % of the slide's width/height */
  box: { left: number; top: number; width: number; height: number }
  /** Volume from the slide's timing (PowerPoint's vol, 0–1) */
  volume: number
}

export interface PlayerSlide {
  no: number
  render: RenderSlide
  notes: string
  /** true/false when the notes carry a marker, null when the slide keeps the previous state */
  marker: boolean | null
  /** Translation state on this slide after carrying markers forward */
  translate: boolean
  audio: AudioClip[]
  video: VideoClip[]
  /** Slide's first line of text, for the slide list */
  title: string
  /** Hidden in PowerPoint (<p:sld show="0">): skipped when moving with →/← */
  hidden: boolean
}

/** What it takes to edit the deck and draw slides again (kept by the presenter window only). */
export interface DeckSource {
  opened: OpenedPptx
  media: (ref: string) => string | undefined
  metrics: CanvasMetrics
}

export interface PlayerDeck {
  name: string
  slides: PlayerSlide[]
  fonts: EmbeddedFontFace[]
  /** At least one slide has a marker; with none, translation stays on throughout */
  hasMarkers: boolean
}

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp',
  svg: 'image/svg+xml', webp: 'image/webp', tif: 'image/tiff', tiff: 'image/tiff',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', mp4: 'video/mp4', mov: 'video/quicktime',
}

/**
 * PowerPoint's shape id of an element (its <p:cNvPr id>), which the slide timing refers to.
 * The engine gives elements its own ids, so the shape is found by its name in the slide XML.
 */
export function shapeId(el: { nvId?: string; name?: string }, slideXml: string): string {
  if (el.nvId) return el.nvId
  const unescape = (t: string) =>
    t.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  for (const m of slideXml.matchAll(/<p:cNvPr\b([^>]*)>/g)) {
    const id = m[1]!.match(/\bid="(\d+)"/)?.[1]
    const name = m[1]!.match(/\bname="([^"]*)"/)?.[1]
    if (id && name != null && unescape(name) === el.name) return id
  }
  return ''
}

function firstText(elements: any[]): string {
  for (const el of elements) {
    const t = el.type === 'group' ? firstText(el.children ?? []) :
      (el.text?.paragraphs ?? []).map((p: any) => p.runs.map((r: any) => r.text).join('')).join(' ').trim()
    if (t) return t.slice(0, 40)
  }
  return ''
}

export async function loadDeck(
  file: File,
  onProgress: (msg: string) => void,
): Promise<{ deck: PlayerDeck; source: DeckSource }> {
  onProgress('파일 읽는 중…')
  const bytes = new Uint8Array(await file.arrayBuffer())
  onProgress('슬라이드 해석 중…')
  const opened = await openPptx(bytes)
  const fonts = listEmbeddedFonts(opened.archive)
  onProgress('글꼴 준비 중…')
  await registerFonts(document, fonts)
  const metrics = new CanvasMetrics(fonts)

  // Kept with the bytes they were made from: after deleting or undoing, a new picture can take an old one's name
  const urls = new Map<string, { bytes: Uint8Array | null; url: string | undefined }>()
  const media = (ref: string) => {
    const b = opened.archive.readBytes(ref)
    const known = urls.get(ref)
    if (known && known.bytes === b) return known.url
    const mime = MIME[ref.split('.').pop()?.toLowerCase() ?? '']
    // emf/wmf previews have no browser decoder; the engine falls back to its own drawing
    const url = b && mime ? URL.createObjectURL(new Blob([b], { type: mime })) : undefined
    urls.set(ref, { bytes: b, url })
    return url
  }
  const source: DeckSource = { opened, media, metrics }

  const raw = opened.deck.slides.map((_, i) => {
    if (i % 10 === 0) onProgress(`슬라이드 그리는 중… ${i + 1}/${opened.deck.slides.length}`)
    return buildSlide(source, i)
  })
  return { deck: assembleDeck(file.name, fonts, raw), source }
}

export type RawSlide = Omit<PlayerSlide, 'translate'>

/** Draws slide `i` of the opened file and gathers its notes, media and markers. */
export function buildSlide(source: DeckSource, i: number): RawSlide {
  const { opened, media, metrics } = source
  const slide = opened.deck.slides[i]!
  const render = buildRenderSlide(slide, opened.deck.size, { fitWidthPx: RENDER_WIDTH, media, metrics, slideNo: i + 1 })
  const notes = getSlideNotes(opened.archive, slide.path)
  const auto = autoplayIds(slide.originalXml)
  const audio: AudioClip[] = []
  const video: VideoClip[] = []
  for (const el of slide.elements as any[]) {
    if (el.type !== 'picture' || !el.media?.target || el.media.external) continue
    const url = media(el.media.target)
    if (!url) continue
    // The timing XML targets the shape id (<p:cNvPr id>), not the engine's element id
    const spid = shapeId(el, slide.originalXml)
    if (el.media.kind === 'audio') {
      audio.push({ sourceId: el.id, url, autoplay: auto.has(spid) })
    } else if (el.media.kind === 'video') {
      const node: any = render.nodes.find((n: any) => n.sourceId === el.id)
      if (!node?.box) continue
      const b = node.box
      video.push({
        sourceId: el.id,
        url,
        autoplay: auto.has(spid),
        box: {
          left: (b.x / render.widthPx) * 100,
          top: (b.y / render.heightPx) * 100,
          width: (b.w / render.widthPx) * 100,
          height: (b.h / render.heightPx) * 100,
        },
        volume: mediaVolume(slide.originalXml, spid),
      })
    }
  }
  return {
    no: i + 1, render, notes, marker: notesMarker(notes), audio, video,
    title: firstText(slide.elements), hidden: getSlideHidden(slide),
  }
}

/** Numbers the slides and carries the notes markers forward. */
export function assembleDeck(name: string, fonts: EmbeddedFontFace[], raw: RawSlide[]): PlayerDeck {
  const states = translationStates(raw.map((s) => s.marker))
  return {
    name,
    slides: raw.map((s, i) => ({ ...s, no: i + 1, translate: states[i]! })),
    fonts,
    hasMarkers: raw.some((s) => s.marker !== null),
  }
}

/** Every image URL in a render tree, so screens can decode them before the first draw. */
export function imageUrls(slides: PlayerSlide[]): Set<string> {
  const out = new Set<string>()
  const walk = (o: any) => {
    if (!o || typeof o !== 'object') return
    if (typeof o.dataUrl === 'string') out.add(o.dataUrl)
    for (const k in o) walk(o[k])
  }
  for (const s of slides) walk(s.render)
  return out
}

/** Decodes images in the given document (each window needs its own HTMLImageElements). */
export async function preloadImages(doc: Document, urls: Iterable<string>): Promise<Map<string, HTMLImageElement>> {
  const map = new Map<string, HTMLImageElement>()
  await Promise.all(
    [...urls].map(
      (u) =>
        new Promise<void>((res) => {
          const img = doc.createElement('img')
          img.onload = img.onerror = () => res()
          img.src = u
          map.set(u, img)
        }),
    ),
  )
  return map
}
