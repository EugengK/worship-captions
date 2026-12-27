/**
 * Connections of the worship player:
 *  - the caption hub (ws://localhost:8765): caption lines in, translation on/off out
 *  - a BroadcastChannel between the presenter window and the audience window
 */

export interface CaptionLine {
  lang: string
  text: string
}

export type HubMessage =
  | { type: 'caption'; lines: CaptionLine[]; source?: 'slide' }
  | { type: 'clear' }
  | { type: 'control'; translate?: boolean; langs?: string[]; slide?: number }

/** How the caption band and the slide share the projector screen.
 *  overlay: slide fills the screen, translucent band over its bottom (for churches that show video)
 *  strip:   slide shrinks to leave a caption-only strip below it, always
 *  auto:    slide fills the screen and shrinks up only while captions are showing */
export type CaptionLayout = 'overlay' | 'strip' | 'auto'
export const CAPTION_LAYOUTS: { id: CaptionLayout; label: string; hint: string }[] = [
  { id: 'strip', label: '전용 칸', hint: '슬라이드를 줄여 아래에 자막 전용 칸을 둡니다 (그림이 가려지지 않음)' },
  { id: 'overlay', label: '겹침', hint: '슬라이드가 전체 화면, 자막은 반투명 띠로 위에 겹침 (설교 영상을 보여 줄 때)' },
  { id: 'auto', label: '자동', hint: '평소엔 전체 화면, 자막이 나올 때만 슬라이드가 줄어듦' },
]

/** Presenter ⇄ audience messages. */
export type ShowMessage =
  | { type: 'hello' }
  | { type: 'deck' }
  | {
      type: 'state'
      index: number
      /** Live translation on this slide */
      translate: boolean
      black: boolean
      langs: string[]
      /** Prepared captions for this slide (language → text), shown instead of live ones */
      fixed: Record<string, string> | null
      /** Caption text size, 1 = default */
      scale: number
      /** Caption band's distance from the bottom of the screen, in % of its height */
      lift: number
      /** How slide and captions share the screen */
      layout: CaptionLayout
      /** Latest command for a video on this slide (seq tells a repeat from a new one) */
      video: VideoCommand | null
      /** Show the "live interpretation" QR code over the slide (Q key) */
      qr: boolean
    }
  | { type: 'key'; key: string }
  /** Audience → presenter: how the video on screen is doing */
  | { type: 'video-status'; url: string; playing: boolean; time: number; duration: number; ended: boolean; muted: boolean }

export interface VideoCommand {
  /** Slide index the command belongs to (ignored once another slide is up) */
  slide: number
  url: string
  action: 'start' | 'pause' | 'resume'
  seq: number
}

export const CHANNEL = 'worship-player'

/** Caption languages the presenter can pick. English is always on; at most MAX_LANGS lines. */
export const LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'zh', label: '中文' },
  { code: 'th', label: 'ไทย' },
  { code: 'vi', label: 'Tiếng Việt' },
]
export const MAX_LANGS = 3

/** Adds or removes a language, keeping English and the order of LANGUAGES. */
export function toggleLang(langs: string[], code: string): string[] {
  if (code === 'en') return langs
  const on = langs.includes(code)
  if (!on && langs.length >= MAX_LANGS) return langs
  const next = on ? langs.filter((c) => c !== code) : [...langs, code]
  return LANGUAGES.map((l) => l.code).filter((c) => c === 'en' || next.includes(c))
}
/** The hub's Wi-Fi pages for phones (start-mac.sh runs them on port 8000). */
export const LAN_URL = (() => {
  try {
    return new URLSearchParams(location.search).get('lan') || 'http://localhost:8000'
  } catch {
    return 'http://localhost:8000'
  }
})()

export const HUB_URL = (() => {
  try {
    return new URLSearchParams(location.search).get('hub') || localStorage.getItem('worshipCaptions.url') || 'ws://localhost:8765'
  } catch {
    return 'ws://localhost:8765'
  }
})()

/** Keeps a websocket to the hub open, reconnecting every 3 s. */
export class Hub {
  private ws: WebSocket | null = null
  private retry: number | undefined
  private closed = false
  private queued: HubMessage | null = null

  constructor(
    private onMessage: (msg: HubMessage) => void,
    private onStatus: (connected: boolean) => void = () => {},
  ) {
    this.connect()
  }

  private connect(): void {
    if (this.closed) return
    try {
      this.ws = new WebSocket(HUB_URL)
    } catch {
      this.retry = window.setTimeout(() => this.connect(), 3000)
      return
    }
    this.ws.onopen = () => {
      this.onStatus(true)
      if (this.queued) this.send(this.queued)
    }
    this.ws.onmessage = (ev) => {
      try {
        this.onMessage(JSON.parse(String(ev.data)))
      } catch {
        /* not JSON: ignore */
      }
    }
    this.ws.onclose = () => {
      this.ws = null
      this.onStatus(false)
      if (!this.closed) this.retry = window.setTimeout(() => this.connect(), 3000)
    }
  }

  /** Sends now, or as soon as the hub is reachable (only the latest unsent message is kept). */
  send(msg: HubMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg))
      this.queued = null
    } else {
      this.queued = msg
    }
  }

  close(): void {
    this.closed = true
    window.clearTimeout(this.retry)
    this.ws?.close()
  }
}

/** Keys a presentation clicker or keyboard uses to move between slides. */
export const NEXT_KEYS = new Set(['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter', 'n', 'N'])
export const PREV_KEYS = new Set(['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace', 'p', 'P'])
