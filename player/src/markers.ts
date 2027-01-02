/**
 * Per-slide rules of the worship player that need no browser: the [번역 ON]/[번역 OFF] notes
 * markers and which audio clips PowerPoint starts by itself.
 */

const ON = /\[\s*번역\s*ON\s*\]/i
const OFF = /\[\s*번역\s*OFF\s*\]/i

/** Reads the marker in a slide's notes; OFF wins if someone wrote both. */
export function notesMarker(notes: string): boolean | null {
  if (OFF.test(notes)) return false
  if (ON.test(notes)) return true
  return null
}

/**
 * Carries markers forward. Before the first marker translation is off, so the opening
 * hymns stay quiet; a deck with no markers at all keeps translation on throughout.
 * (Slides with prepared captions are switched off separately: see liveTranslation.)
 */
export function translationStates(markers: (boolean | null)[]): boolean[] {
  const any = markers.some((m) => m !== null)
  let on = !any
  return markers.map((m) => (on = m ?? on))
}

/** Media started by PowerPoint without a click: a mediacall effect that is not a click effect. */
export function autoplayIds(slideXml: string): Set<string> {
  const ids = new Set<string>()
  const re = /<p:cTn[^>]*presetClass="mediacall"[^>]*>[\s\S]*?<p:spTgt spid="(\d+)"/g
  for (const m of slideXml.matchAll(re)) {
    const tag = m[0].slice(0, m[0].indexOf('>'))
    if (!/nodeType="clickEffect"/.test(tag)) ids.add(m[1]!)
  }
  return ids
}

/** Volume PowerPoint plays a clip at (p:cMediaNode vol, 100000 = full); 1 when not set. */
export function mediaVolume(slideXml: string, spid: string): number {
  const re = /<p:cMediaNode\b([^>]*)>[\s\S]*?<\/p:cMediaNode>/g
  for (const m of slideXml.matchAll(re)) {
    if (!m[0].includes(`<p:spTgt spid="${spid}"`)) continue
    const vol = m[1]!.match(/vol="(\d+)"/)?.[1]
    return vol ? Math.max(0, Math.min(1, Number(vol) / 100000)) : 1
  }
  return 1
}

/** Prepared captions for one slide: language code → text (may hold line breaks). */
export type FixedCaption = Record<string, string>

export interface CaptionFile {
  title: string
  /** 1-based slide number → captions */
  slides: Map<number, FixedCaption>
  /** 1-based slide number → live translation on/off ("live" key), same role as a notes marker */
  live: Map<number, boolean>
  /** Start of the slide's Korean text, to notice a deck that changed after the file was made */
  expect: Map<number, string>
}

/**
 * Reads a prepared-captions file:
 *   { "title": "...", "slides": { "38": { "ko": "슬라이드 첫 글", "en": "...", "th": "..." },
 *                                 "73": { "live": true }, ... } }
 * "ko" is only a check against the slide; "live" switches live translation on/off from that slide
 * like a [번역 ON]/[번역 OFF] note (so the deck needs no notes); every other key is a caption language.
 */
export function parseCaptionFile(text: string): CaptionFile {
  const data = JSON.parse(text)
  if (!data || typeof data !== 'object' || typeof data.slides !== 'object') {
    throw new Error('자막 파일 형식이 아닙니다 ("slides" 없음)')
  }
  const slides = new Map<number, FixedCaption>()
  const expect = new Map<number, string>()
  const live = new Map<number, boolean>()
  for (const [key, value] of Object.entries(data.slides as Record<string, unknown>)) {
    const no = Number(key)
    if (!Number.isInteger(no) || no < 1 || !value || typeof value !== 'object') continue
    const caption: FixedCaption = {}
    const entry = value as Record<string, unknown>
    if (typeof entry.live === 'boolean') live.set(no, entry.live)
    for (const [lang, t] of Object.entries(entry)) {
      if (typeof t !== 'string' || !t.trim()) continue
      if (lang === 'ko') expect.set(no, t.trim())
      else caption[lang] = t.trim()
    }
    if (Object.keys(caption).length) slides.set(no, caption)
  }
  return { title: typeof data.title === 'string' ? data.title : '', slides, live, expect }
}

const squash = (s: string) => s.replace(/\s+/g, '')

/** Slide numbers whose text no longer starts the way the caption file expects. */
export function mismatchedSlides(file: CaptionFile, slideText: (no: number) => string | undefined): number[] {
  const out: number[] = []
  for (const [no, ko] of file.expect) {
    // The slide text is only its first box, often a short title ("고백 기도"): compare as far as it goes
    const text = squash(slideText(no) ?? '')
    const want = squash(ko).slice(0, 12)
    if (!text || !(text.startsWith(want) || want.startsWith(text))) out.push(no)
  }
  return out
}

/**
 * Live translation on a slide: prepared captions replace it (no cost) unless the notes
 * explicitly say [번역 ON]; otherwise the carried on/off state applies.
 */
export function liveTranslation(carried: boolean, marker: boolean | null, hasFixed: boolean): boolean {
  return hasFixed && marker !== true ? false : carried
}

/**
 * Moves prepared captions along when slides are deleted, duplicated or reordered.
 * `newToOld[k]` is the old 1-based number of the slide now at position k+1, or null for a new
 * slide (a duplicate gets no prepared caption: after its words are changed the old one would be wrong).
 */
export function remapCaptionFile(file: CaptionFile, newToOld: (number | null)[]): CaptionFile {
  const move = <T>(m: Map<number, T>) => {
    const out = new Map<number, T>()
    newToOld.forEach((old, k) => {
      if (old != null && m.has(old)) out.set(k + 1, m.get(old)!)
    })
    return out
  }
  return { title: file.title, slides: move(file.slides), live: move(file.live), expect: move(file.expect) }
}

/** The caption file as JSON again (to save it next to the edited .pptx). */
export function captionFileJson(file: CaptionFile): string {
  const nos = [...new Set([...file.slides.keys(), ...file.live.keys(), ...file.expect.keys()])].sort((a, b) => a - b)
  const slides: Record<string, Record<string, unknown>> = {}
  for (const no of nos) {
    const entry: Record<string, unknown> = {}
    if (file.expect.has(no)) entry.ko = file.expect.get(no)
    if (file.live.has(no)) entry.live = file.live.get(no)
    Object.assign(entry, file.slides.get(no) ?? {})
    slides[String(no)] = entry
  }
  return JSON.stringify({ title: file.title, slides }, null, 1)
}
