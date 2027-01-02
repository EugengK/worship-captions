/**
 * Presenter window (on the laptop): opens the worship .pptx, shows the current and next slide,
 * moves with ←/→ or a clicker, drives the projector window, plays the deck's audio and video and turns
 * live translation on and off from the [번역 ON]/[번역 OFF] markers in the slide notes.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SlideThumb } from 'ieum-slides/SlideThumb'
import { imageUrls, loadDeck, preloadImages, type DeckSource, type PlayerDeck } from './deck'
import {
  applyEdit, download, posterPng, restoreSnapshot, savedPptx, SHAPES, slideItems, takeSnapshot, textBoxes, type EditOp, type Snapshot,
} from './edit'
import type { TextFormat } from './geometry'
import { useBgm } from './bgm'
import { FormatPanel } from './FormatPanel'
import { SlideEditor } from './SlideEditor'
import { MenuBar, type Menu } from './MenuBar'
import {
  captionFileJson, liveTranslation, mismatchedSlides, parseCaptionFile, remapCaptionFile, translationStates, type CaptionFile,
} from './markers'
import { DEFAULT_LIFT } from './CaptionBand'
import { CHANNEL, Hub, LANGUAGES, MAX_LANGS, NEXT_KEYS, PREV_KEYS, toggleLang, LAN_URL, type CaptionLine, type CaptionLayout, CAPTION_LAYOUTS, type ShowMessage, type VideoCommand } from './link'
import { APP_VERSION } from './version'
import './player.css'

declare global {
  interface Window {
    worshipPlayer?: { deck: PlayerDeck }
  }
}

/** Size of an element that may mount later (after the deck opens): use the returned callback as its ref. */
function useBox(): [(el: HTMLElement | null) => void, { w: number; h: number }] {
  const [box, setBox] = useState({ w: 0, h: 0 })
  const ro = useRef<ResizeObserver | null>(null)
  const ref = useCallback((el: HTMLElement | null) => {
    ro.current?.disconnect()
    if (!el) return
    ro.current = new ResizeObserver(([e]) => setBox({ w: e!.contentRect.width, h: e!.contentRect.height }))
    ro.current.observe(el)
  }, [])
  return [ref, box]
}

/** One step back or forward: the opened file, what the windows draw, the captions and the slide shown. */
interface HistoryStep {
  file: Snapshot
  deck: PlayerDeck
  /** undefined: the step stayed inside one slide, so captions are left as they are */
  captions: CaptionFile | null | undefined
  /** slide to show after taking this step, and after taking it back */
  index: number
  back: number
}
const HISTORY_MAX = 50
/** Edits after which another slide is on screen or the numbers moved; all others stay inside one slide. */
const SLIDE_OPS = new Set<EditOp['kind']>(['delete', 'duplicate', 'move', 'newSlide'])

/** Fit a 16:9 slide inside a box. */
const fit = (box: { w: number; h: number }, aspect: number) => Math.max(0, Math.min(box.w, box.h * aspect))

function Presenter() {
  const [deck, setDeck] = useState<PlayerDeck | null>(null)
  const [images, setImages] = useState(new Map<string, HTMLImageElement>())
  const [progress, setProgress] = useState('')
  const [index, setIndex] = useState(0)
  // Carried on/off state (notes markers, T key); `live` below is what actually applies on this slide
  const [translate, setTranslate] = useState(false)
  const [captions, setCaptions] = useState<CaptionFile | null>(null)
  const [captionWarn, setCaptionWarn] = useState('')
  // Caption languages: English only at every start. The choice is deliberately not remembered, so a
  // language tried once in a test never comes back on a Sunday.
  const [langs, setLangs] = useState<string[]>(['en'])
  // Prepared captions (responsive reading, lyrics, set prayers) on the projector: English only by default,
  // since the congregation already follows the Korean text; live translation keeps every picked language.
  const [fixedEnOnly, setFixedEnOnly] = useState<boolean>(() => {
    try {
      return localStorage.getItem('worshipPlayer.fixedEnOnly') !== '0'
    } catch {
      return true
    }
  })
  const [black, setBlack] = useState(false)
  // Editing (delete/duplicate/move/hide slides, change words): changes stay in memory until saved
  const source = useRef<DeckSource | null>(null)
  const [editing, setEditing] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const undoStack = useRef<HistoryStep[]>([])
  const redoStack = useRef<HistoryStep[]>([])
  // The deck and captions as of the latest edit, also before React has drawn them (edits can follow fast)
  const deckNow = useRef<PlayerDeck | null>(null)
  const captionsNow = useRef<CaptionFile | null>(null)
  const editQueue = useRef<Promise<unknown>>(Promise.resolve())
  /** counts changes after which the slide on screen is another one: its sounds and videos start over */
  const [slideSeq, setSlideSeq] = useState(0)
  const [unsaved, setUnsaved] = useState(false)
  const [saving, setSaving] = useState('')
  const [qr, setQr] = useState(false)
  // Caption band height above the screen's bottom edge (% of height), kept between services
  const [capLift, setCapLift] = useState(() => {
    try {
      const v = localStorage.getItem('worshipPlayer.capLift')
      return v === null ? DEFAULT_LIFT : Number(v)
    } catch {
      return DEFAULT_LIFT
    }
  })
  // Caption text size on the projector (1 = default), kept between services
  const [capScale, setCapScale] = useState(() => {
    try {
      return Number(localStorage.getItem('worshipPlayer.capScale')) || 1
    } catch {
      return 1
    }
  })
  // How the slide and captions share the projector: kept between services
  const [capLayout, setCapLayout] = useState<CaptionLayout>(() => {
    try {
      const v = localStorage.getItem('worshipPlayer.capLayout')
      return v === 'overlay' || v === 'auto' || v === 'strip' ? v : 'strip'
    } catch {
      return 'strip'
    }
  })
  const [hubUp, setHubUp] = useState(false)
  const [lastCaption, setLastCaption] = useState<CaptionLine[]>([])
  const [playing, setPlaying] = useState<string | null>(null)
  // Videos play in the projector window (picture and sound); the presenter sends commands
  const [videoCmd, setVideoCmd] = useState<VideoCommand | null>(null)
  const [videoStatus, setVideoStatus] = useState<Extract<ShowMessage, { type: 'video-status' }> | null>(null)
  const videoSeq = useRef(0)
  const audience = useRef<Window | null>(null)
  const [audienceOpen, setAudienceOpen] = useState(false)
  const audio = useRef(new Map<string, HTMLAudioElement>())
  const channel = useMemo(() => new BroadcastChannel(CHANNEL), [])
  const hub = useMemo(
    () =>
      new Hub(
        (m) => m.type === 'caption' && setLastCaption(m.lines),
        (up) => setHubUp(up),
      ),
    [],
  )

  const loadCaptions = useCallback(async (file: File, d: PlayerDeck | null) => {
    try {
      const c = parseCaptionFile(await file.text())
      captionsNow.current = c
      setCaptions(c)
      const bad = d ? mismatchedSlides(c, (no) => d.slides[no - 1]?.title) : []
      setCaptionWarn(
        bad.length
          ? `자막 파일과 슬라이드 내용이 다른 곳: ${bad.join(', ')}번 (PPT가 바뀌었으면 자막 파일을 새로 받아야 합니다)`
          : '',
      )
    } catch (e) {
      captionsNow.current = null
      setCaptions(null)
      setCaptionWarn(`자막 파일을 읽지 못했습니다: ${(e as Error).message}`)
    }
  }, [])

  /** Takes the .pptx and, optionally, its prepared-captions .json (picked or dropped together). */
  const open = useCallback(
    async (files: File[]) => {
      const pptx = files.find((f) => /\.pptx$/i.test(f.name))
      const json = files.find((f) => /\.json$/i.test(f.name))
      if (!pptx) {
        if (json) await loadCaptions(json, deck)
        return
      }
      setProgress('여는 중…')
      try {
        const { deck: d, source: src } = await loadDeck(pptx, setProgress)
        source.current = src
        setUnsaved(false)
        undoStack.current = []
        redoStack.current = []
        deckNow.current = d
        setSelected(null)
        setSlideSeq((n) => n + 1)
        setProgress('그림 준비 중…')
        setImages(await preloadImages(document, imageUrls(d.slides)))
        window.worshipPlayer = { deck: d }
        setDeck(d)
        setIndex(0)
        setTranslate(d.slides[0]?.translate ?? false)
        setProgress('')
        if (json) await loadCaptions(json, d)
        else if (captions) setCaptionWarn(mismatchedSlides(captions, (no) => d.slides[no - 1]?.title).length ? '자막 파일이 이 PPT와 맞지 않을 수 있습니다' : '')
        channel.postMessage({ type: 'deck' } satisfies ShowMessage)
      } catch (e) {
        console.error(e)
        setProgress(`열지 못했습니다: ${(e as Error).message}`)
      }
    },
    [channel, deck, captions, loadCaptions],
  )

  // On/off markers: the slide's notes, else the caption file's "live" entry
  const markers = useMemo(
    () => deck?.slides.map((s) => s.marker ?? captions?.live.get(s.no) ?? null) ?? [],
    [deck, captions],
  )
  const carried = useMemo(() => translationStates(markers), [markers])
  useEffect(() => {
    // A newly opened caption file can change the state of the slide already on screen
    if (captions && markers.length) setTranslate(carried[index] ?? false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captions])

  /** First slide from `i` in direction `dir` that is not hidden (PowerPoint skips hidden slides). */
  const shownFrom = useCallback(
    (i: number, dir: 1 | -1) => {
      if (!deck) return i
      for (let k = i; k >= 0 && k < deck.slides.length; k += dir) if (!deck.slides[k]!.hidden) return k
      return index
    },
    [deck, index],
  )

  const go = useCallback(
    (to: number) => {
      if (!deck) return
      const next = Math.max(0, Math.min(deck.slides.length - 1, to))
      if (next === index) return
      // A marker on the new slide decides; a jump takes the state worked out for that slide;
      // otherwise the current state (possibly switched by hand with T) carries on.
      if (markers[next] != null) setTranslate(markers[next]!)
      else if (Math.abs(next - index) > 1) setTranslate(carried[next]!)
      setIndex(next)
    },
    [deck, index, markers, carried],
  )

  const videoAction = useCallback(
    (url: string, action: VideoCommand['action']) => setVideoCmd({ slide: index, url, action, seq: ++videoSeq.current }),
    [index],
  )

  const editKey = useRef<(e: KeyboardEvent) => boolean>(() => false)
  const handleKey = useCallback(
    (key: string) => {
      if (NEXT_KEYS.has(key)) {
        // Like PowerPoint: on a slide with a click-to-play video the first "next" starts it
        const v = deck?.slides[index]?.video.find((c) => !c.autoplay)
        if (v && !(videoCmd?.slide === index && videoCmd.url === v.url)) videoAction(v.url, 'start')
        else go(shownFrom(index + 1, 1))
      }
      else if (PREV_KEYS.has(key)) go(shownFrom(index - 1, -1))
      else if (key === 'Home') go(0)
      else if (key === 'End' && deck) go(deck.slides.length - 1)
      else if (key === 'b' || key === 'B' || key === '.') setBlack((b) => !b)
      else if (key === 'q' || key === 'Q') setQr((v) => !v)
      else if (key === 'm' || key === 'M') bgmToggle.current()
      else if (key === 't' || key === 'T') setTranslate((t) => !t)
      else if (key === '+' || key === '=') setCapScale((v) => Math.min(2, Math.round((v + 0.1) * 10) / 10))
      else if (key === '-' || key === '_') setCapScale((v) => Math.max(0.6, Math.round((v - 0.1) * 10) / 10))
      else if (key === ']') setCapLift((v) => Math.min(40, v + 2))
      else if (key === '[') setCapLift((v) => Math.max(0, v - 2))
    },
    [go, shownFrom, index, deck, videoCmd, videoAction],
  )

  const fixed = captions?.slides.get(index + 1) ?? null
  const live = deck ? liveTranslation(translate, markers[index] ?? null, !!fixed) : false
  // What the projector shows of the prepared captions (phones still get every language)
  const fixedShown = useMemo(
    () => (fixed && fixedEnOnly ? (fixed.en ? { en: fixed.en } : fixed) : fixed),
    [fixed, fixedEnOnly],
  )
  const show: ShowMessage = {
    type: 'state', index, translate: live, black, langs, fixed: fixedShown, scale: capScale, lift: capLift, layout: capLayout, video: videoCmd, qr,
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = ['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement).tagName)
      if (editing && !typing && editKey.current(e)) {
        e.preventDefault()
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey || ['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement).tagName)) return
      e.preventDefault()
      handleKey(e.key)
    }
    window.addEventListener('keydown', onKey)
    channel.onmessage = (ev: MessageEvent<ShowMessage>) => {
      if (ev.data.type === 'key') handleKey(ev.data.key)
      else if (ev.data.type === 'hello') channel.postMessage(show)
      else if (ev.data.type === 'video-status') setVideoStatus(ev.data)
    }
    return () => window.removeEventListener('keydown', onKey)
  }, [handleKey, channel, show, editing])

  // Projector follows the presenter
  useEffect(() => {
    channel.postMessage(show)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel, index, live, black, langs, fixedShown, capScale, capLift, capLayout, videoCmd, qr])

  useEffect(() => {
    try {
      localStorage.setItem('worshipPlayer.capLift', String(capLift))
    } catch {
      /* not remembered in private mode */
    }
  }, [capLift])

  // Congregation phones get the prepared captions too (they hear and read them in their language)
  useEffect(() => {
    if (fixed && hubUp) {
      hub.send({ type: 'caption', source: 'slide', lines: Object.entries(fixed).map(([lang, text]) => ({ lang, text })) })
    }
  }, [hub, fixed, hubUp])

  useEffect(() => {
    try {
      localStorage.setItem('worshipPlayer.capScale', String(capScale))
    } catch {
      /* not remembered in private mode */
    }
  }, [capScale])
  useEffect(() => {
    try {
      localStorage.setItem('worshipPlayer.capLayout', capLayout)
    } catch {
      /* not remembered */
    }
  }, [capLayout])

  // Translation engine follows the slide (it stops sending sound to Google while off).
  // Sent when the state changes and again whenever the hub (re)connects.
  const slideNo = useRef(1)
  slideNo.current = index + 1
  useEffect(() => {
    if (deck && hubUp) hub.send({ type: 'control', translate: live, langs, slide: slideNo.current })
  }, [hub, deck, live, langs, hubUp])

  useEffect(() => {
    try {
      localStorage.setItem('worshipPlayer.fixedEnOnly', fixedEnOnly ? '1' : '0')
    } catch {
      /* not remembered */
    }
  }, [fixedEnOnly])

  // Audio: stop on leaving a slide, start clips PowerPoint would start by itself
  useEffect(() => {
    for (const a of audio.current.values()) a.pause()
    setPlaying(null)
    const s = deck?.slides[index]
    setVideoStatus(null)
    const v = s?.video.find((c) => c.autoplay)
    setVideoCmd(v ? { slide: index, url: v.url, action: 'start', seq: ++videoSeq.current } : null)
    for (const clip of s?.audio ?? []) {
      if (!clip.autoplay) continue
      const a = audioFor(clip.url)
      a.currentTime = 0
      void a.play().then(() => setPlaying(clip.url)).catch(() => {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slideSeq, index])

  // A sound deleted from the slide while it plays stops
  useEffect(() => {
    if (playing && !deck?.slides[index]?.audio.some((c) => c.url === playing)) {
      audio.current.get(playing)?.pause()
      setPlaying(null)
    }
  }, [deck, index, playing])

  // Background music: its own player, untouched by slide changes
  const bgm = useBgm(playing !== null || !!videoStatus?.playing)
  const bgmInput = useRef<HTMLInputElement>(null)
  const bgmToggle = useRef(() => {})
  bgmToggle.current = bgm.toggle

  // Sound of a video: the picture plays muted in the projector window; this window plays the same file's
  // sound in step with it (browsers only allow sound in a window the operator has clicked, and that is this one)
  useEffect(() => {
    const st = videoStatus
    if (!st) return
    const clip = deck?.slides[index]?.video.find((c) => c.url === st.url)
    if (!clip) return
    const a = audioFor(st.url)
    a.volume = clip.volume
    if (st.playing) {
      if (a.paused || Math.abs(a.currentTime - st.time) > 0.7) {
        a.currentTime = st.time
        void a.play().catch(() => {})
      }
    } else if (!a.paused) a.pause()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoStatus])

  const audioFor = (url: string) => {
    let a = audio.current.get(url)
    if (!a) {
      a = new Audio(url)
      a.onended = () => setPlaying(null)
      audio.current.set(url, a)
    }
    return a
  }
  const toggleAudio = (url: string) => {
    const a = audioFor(url)
    if (a.paused) void a.play().then(() => setPlaying(url))
    else {
      a.pause()
      setPlaying(null)
    }
  }

  // Unsaved edits: the browser asks before the window closes or reloads
  useEffect(() => {
    if (!unsaved) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  // Closing (or reloading) this window closes the projector window too, so nobody has to find it
  useEffect(() => {
    const close = () => audience.current?.close()
    window.addEventListener('pagehide', close)
    return () => window.removeEventListener('pagehide', close)
  }, [])

  // Opens the projector window. In Chrome, with the "window management" permission (asked once),
  // it lands on the other screen at full size and asks for fullscreen; anywhere else the window
  // opens normally and one click inside it makes it fullscreen.
  const openAudience = async () => {
    if (audience.current && !audience.current.closed) {
      // Second press: "청중 화면 닫기"
      audience.current.close()
      audience.current = null
      setAudienceOpen(false)
      return
    }
    let features = 'popup,width=960,height=600'
    try {
      const getScreens = (window as any).getScreenDetails as (() => Promise<any>) | undefined
      if (getScreens) {
        const d = await getScreens()
        const other = d.screens.find((s: any) => s !== d.currentScreen)
        if (other) {
          features = `popup,fullscreen,left=${other.availLeft},top=${other.availTop},width=${other.availWidth},height=${other.availHeight}`
        }
      }
    } catch {
      /* permission refused or not supported: normal window */
    }
    const w = window.open('audience.html' + location.search, 'worship-audience', features)
    if (!w) {
      setProgress('청중 화면이 차단되었습니다. 주소창 오른쪽의 팝업 차단 표시에서 "항상 허용"을 고른 뒤 다시 누르세요.')
      return
    }
    setProgress('')
    audience.current = w
    setAudienceOpen(true)
  }

  // "휴대폰 연결": the QR page in its own small window (not a tab, so it never sticks to this one).
  // Opened first, inside the click (Safari blocks windows opened later); then we check that the hub's
  // phone server answers and say so here if it does not.
  const openConnect = () => {
    const w = window.open(`${LAN_URL}/connect`, 'worship-connect', 'popup,width=1100,height=820,left=60,top=40')
    if (!w) {
      setProgress('휴대폰 연결 창이 차단되었습니다. 주소창 오른쪽의 팝업 차단 표시에서 "항상 허용"을 고른 뒤 다시 누르세요.')
      return
    }
    w.focus()
    fetch(`${LAN_URL}/qr.svg`, { mode: 'no-cors', cache: 'no-store' })
      .then(() => setProgress((p) => (p.startsWith('통역 서버') ? '' : p)))
      .catch(() =>
        setProgress(`통역 서버(${LAN_URL})가 켜져 있지 않습니다. "예배 시작" 터미널 창의 빨간 글을 확인하고, 창을 닫은 뒤 다시 시작하세요.`),
      )
  }

  // The projector window can also be closed by hand: keep the button label right
  useEffect(() => {
    const t = window.setInterval(() => {
      const open = !!audience.current && !audience.current.closed
      setAudienceOpen((cur) => (cur === open ? cur : open))
    }, 1000)
    return () => window.clearInterval(t)
  }, [])

  // Another slide, or editing closed: nothing stays selected
  useEffect(() => setSelected(null), [index])
  useEffect(() => {
    if (!editing) setSelected(null)
  }, [editing])

  const [mainRef, mainBox] = useBox()
  const [sideRef, sideBox] = useBox()
  const stripRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    stripRef.current?.querySelector(`[data-i="${index}"]`)?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [index])

  /** Puts a changed deck on both windows. */
  const showDeck = async (d: PlayerDeck, c: CaptionFile | null, to: number, otherSlide: boolean) => {
    const fresh = [...imageUrls(d.slides)].filter((u) => !images.has(u))
    if (fresh.length) {
      const more = await preloadImages(document, fresh)
      setImages((cur) => new Map([...cur, ...more]))
    }
    window.worshipPlayer = { deck: d }
    setDeck(d)
    if (c !== captions) setCaptions(c)
    setIndex(to)
    if (otherSlide) setSlideSeq((n) => n + 1)
    setUnsaved(true)
    channel.postMessage({ type: 'deck' } satisfies ShowMessage)
  }
  /** One after another: a second edit waits until the first is on screen. */
  const queued = (run: () => Promise<void>) => {
    const next = editQueue.current.then(run).catch((e: Error) => setProgress(`고치지 못했습니다: ${e.message}`))
    editQueue.current = next
    return next
  }

  const edit = (op: EditOp) =>
    queued(async () => {
      const d = deckNow.current
      if (!d || !source.current) return
      const otherSlide = SLIDE_OPS.has(op.kind)
      const captionsBefore = otherSlide ? captionsNow.current : undefined
      const r = applyEdit(source.current, d, op)
      if (!r) return
      undoStack.current = [...undoStack.current, { file: r.before, deck: d, captions: captionsBefore, index: op.index, back: r.index }].slice(-HISTORY_MAX)
      redoStack.current = []
      deckNow.current = r.deck
      if (otherSlide) {
        setSelected(null)
        if (captionsNow.current) captionsNow.current = remapCaptionFile(captionsNow.current, r.newToOld)
      } else if (r.added) setSelected(r.added)
      else if (op.kind === 'deleteElement') setSelected(null)
      await showDeck(r.deck, captionsNow.current, r.index, otherSlide)
    })

  /** 실행 취소 / 다시 실행 */
  const travel = (from: typeof undoStack, to: typeof undoStack) =>
    queued(async () => {
      const src = source.current
      const d = deckNow.current
      const step = from.current.at(-1)
      if (!src || !d || !step) return
      from.current = from.current.slice(0, -1)
      const otherSlide = step.captions !== undefined
      to.current = [
        ...to.current,
        { file: takeSnapshot(src), deck: d, captions: otherSlide ? captionsNow.current : undefined, index: step.back, back: step.index },
      ]
      restoreSnapshot(src, step.file)
      deckNow.current = step.deck
      if (step.captions !== undefined) captionsNow.current = step.captions
      setSelected(null)
      await showDeck(step.deck, captionsNow.current, step.index, otherSlide)
    })
  const undo = () => void travel(undoStack, redoStack)
  const redo = () => void travel(redoStack, undoStack)

  // Insert menu: pick a file, read it, add it to the slide on screen
  const imageInput = useRef<HTMLInputElement>(null)
  const audioInput = useRef<HTMLInputElement>(null)
  const videoInput = useRef<HTMLInputElement>(null)
  const openInput = useRef<HTMLInputElement>(null)
  const insertFile = async (file: File | undefined, media: 'image' | 'audio' | 'video') => {
    if (!file || !deck) return
    const ext = (file.name.split('.').pop() ?? '').toLowerCase()
    const bytes = new Uint8Array(await file.arrayBuffer())
    setEditing(true)
    setProgress('넣는 중…')
    try {
      if (media === 'image') {
        const bmp = await createImageBitmap(file)
        await edit({ kind: 'addImage', index, bytes, ext, w: bmp.width, h: bmp.height, name: file.name })
      } else {
        await edit({ kind: 'addMedia', index, media, bytes, ext, name: file.name, poster: await posterPng(media, file) })
      }
      setProgress('')
    } catch (e) {
      setProgress(`넣지 못했습니다: ${(e as Error).message}`)
    }
  }
  const insertText = async () => {
    setEditing(true)
    await edit({ kind: 'addText', index, text: '글을 입력하세요' })
    focusWords()
  }
  /** Cursor into the words of the selected element (the text area in the side panel). */
  const focusWords = () =>
    window.setTimeout(() => {
      const t = document.querySelector<HTMLTextAreaElement>('.box-editor.current textarea')
      t?.focus()
      t?.select()
    }, 60)

  // Saved files get plain English names: some browsers replace a Korean download name with "download"
  const baseName = (() => {
    const own = (deck?.name ?? '').replace(/\.pptx$/i, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
    const d = new Date()
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    return /[A-Za-z0-9]{3,}/.test(own) ? own : `worship-${today}`
  })()
  const savePptxFile = async () => {
    if (!source.current) return
    setSaving('PPT 저장 중… (큰 파일은 1분쯤 걸립니다)')
    try {
      download(await savedPptx(source.current), `${baseName}-edited.pptx`)
      setUnsaved(false)
      setSaving('')
    } catch (e) {
      setSaving(`저장하지 못했습니다: ${(e as Error).message}`)
    }
  }
  const saveCaptionFile = () => {
    if (captions) download(new Blob([captionFileJson(captions)], { type: 'application/json' }), `${baseName}-captions.json`)
  }

  if (!deck) {
    return (
      <div
        className="open-screen"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          void open([...e.dataTransfer.files])
        }}
      >
        <h1>예배 발표기</h1>
        <p>호바트한인교회 · 실시간 번역 자막 · v{APP_VERSION}</p>
        <label className="big-button">
          예배 PPT 열기 (.pptx)
          <input type="file" accept=".pptx,.json" multiple hidden onChange={(e) => void open([...(e.target.files ?? [])])} />
        </label>
        <p className="hint">또는 pptx 파일을 이 창에 끌어다 놓으세요.</p>
        <p className="hint">미리 번역한 자막 파일(.json)이 있으면 pptx와 함께 고르거나 함께 끌어다 놓으세요.</p>
        {progress && <p className="progress">{progress}</p>}
      </div>
    )
  }

  const slide = deck.slides[index]!
  const nextIndex = shownFrom(index + 1, 1)
  const nextSlide = nextIndex > index ? deck.slides[nextIndex] : undefined
  const boxes = editing && source.current ? textBoxes(source.current, index) : []
  const aspect = slide.render.widthPx / slide.render.heightPx
  const items = editing && source.current ? slideItems(source.current, index) : []
  const sel = items.find((it) => it.id === selected)
  const deckSize = source.current?.opened.deck.size ?? { cx: 1, cy: 1 }
  const center = (axis: 'x' | 'y') => {
    if (!sel) return
    const box = { ...sel.box }
    if (axis === 'x') box.x = (deckSize.cx - box.cx) / 2
    else box.y = (deckSize.cy - box.cy) / 2
    void edit({ kind: 'transform', index, elementId: sel.id, box })
  }
  const format = (f: TextFormat) => sel && void edit({ kind: 'format', index, elementId: sel.id, format: f })
  const removeSelected = () => sel && void edit({ kind: 'deleteElement', index, elementId: sel.id })
  // Keys while editing; anything not handled here keeps its usual meaning (slides move with → as always)
  editKey.current = (e) => {
    const k = e.key.toLowerCase()
    if ((e.metaKey || e.ctrlKey) && !e.altKey) {
      if (k === 'z') (e.shiftKey ? redo : undo)()
      else if (k === 'y') redo()
      else if (k === 's') void savePptxFile()
      else if (sel?.text && k === 'b') format({ bold: !sel.bold })
      else if (sel?.text && k === 'i') format({ italic: !sel.italic })
      else if (sel?.text && k === 'u') format({ underline: !sel.underline })
      else return false
      return true
    }
    if (!sel || e.altKey) return false
    if (e.key === 'Escape') setSelected(null)
    else if (e.key === 'Delete' || e.key === 'Backspace') removeSelected()
    else if (e.key.startsWith('Arrow')) {
      const d = deckSize.cx * (e.shiftKey ? 0.02 : 0.004)
      const box = { ...sel.box }
      if (e.key === 'ArrowLeft') box.x -= d
      else if (e.key === 'ArrowRight') box.x += d
      else if (e.key === 'ArrowUp') box.y -= d
      else box.y += d
      void edit({ kind: 'transform', index, elementId: sel.id, box })
    } else return false
    return true
  }
  const menus: Menu[] = [
    {
      title: '파일',
      items: [
        { label: '다른 PPT 열기…', onClick: () => openInput.current?.click() },
        { label: 'PPT 저장 (.pptx)', onClick: () => void savePptxFile(), hint: unsaved ? '● 저장 안 됨' : '' },
        { label: '자막 파일 저장 (.json)', onClick: saveCaptionFile, disabled: !captions },
        { separator: true },
        { label: '휴대폰 연결', onClick: openConnect },
      ],
    },
    {
      title: '편집',
      items: [
        { label: '실행 취소', onClick: undo, disabled: !undoStack.current.length, hint: '⌘Z' },
        { label: '다시 실행', onClick: redo, disabled: !redoStack.current.length, hint: '⇧⌘Z' },
        { separator: true },
        { label: '고른 요소 삭제', onClick: () => removeSelected(), disabled: !sel, hint: 'Delete' },
        { label: editing ? '편집 끝내기' : '편집 시작', onClick: () => setEditing((v) => !v) },
      ],
    },
    {
      title: '슬라이드',
      items: [
        { label: '새 슬라이드 (이 슬라이드 뒤에)', onClick: () => { setEditing(true); void edit({ kind: 'newSlide', index }) } },
        { label: '복제', onClick: () => void edit({ kind: 'duplicate', index }) },
        { label: '삭제', onClick: () => window.confirm(`${index + 1}번 슬라이드를 지울까요? (원본 파일은 그대로입니다)`) && void edit({ kind: 'delete', index }), disabled: deck.slides.length <= 1 },
        { separator: true },
        { label: '앞으로 옮기기', onClick: () => void edit({ kind: 'move', index, to: index - 1 }), disabled: index === 0 },
        { label: '뒤로 옮기기', onClick: () => void edit({ kind: 'move', index, to: index + 1 }), disabled: index === deck.slides.length - 1 },
        { label: slide.hidden ? '숨기기 해제' : '숨기기', onClick: () => void edit({ kind: 'hide', index, hidden: !slide.hidden }) },
      ],
    },
    {
      title: '삽입',
      items: [
        { label: '글상자', onClick: () => void insertText() },
        ...SHAPES.map((s) => ({ label: `도형: ${s.label}`, onClick: () => { setEditing(true); void edit({ kind: 'addShape', index, shape: s.kind }) } })),
        { separator: true as const },
        { label: '그림 (png·jpg 등)…', onClick: () => imageInput.current?.click() },
        { label: '음악·효과음 (mp3·m4a·wav)…', onClick: () => audioInput.current?.click(), title: '이 슬라이드에 들어 있는 소리. 오른쪽의 ▶ 음악 재생으로 틉니다' },
        { label: '영상 (mp4·mov)…', onClick: () => videoInput.current?.click() },
      ],
    },
    {
      title: '서식',
      items: [
        ...(!sel ? [{ label: editing ? '(슬라이드에서 요소를 먼저 누르세요)' : '(편집을 켜고 요소를 누르세요)', onClick: () => setEditing(true), disabled: editing }, { separator: true as const }] : []),
        { label: '굵게', onClick: () => format({ bold: !sel?.bold }), disabled: !sel?.text, checked: !!sel?.bold, hint: '⌘B' },
        { label: '기울임', onClick: () => format({ italic: !sel?.italic }), disabled: !sel?.text, checked: !!sel?.italic, hint: '⌘I' },
        { label: '밑줄', onClick: () => format({ underline: !sel?.underline }), disabled: !sel?.text, checked: !!sel?.underline, hint: '⌘U' },
        { separator: true },
        { label: '글자 크게', onClick: () => format({ scale: 1.1 }), disabled: !sel?.text },
        { label: '글자 작게', onClick: () => format({ scale: 1 / 1.1 }), disabled: !sel?.text },
        { separator: true },
        ...(['left', 'center', 'right'] as const).map((a) => ({
          label: `${a === 'left' ? '왼쪽' : a === 'center' ? '가운데' : '오른쪽'} 맞춤`, onClick: () => format({ align: a }),
          disabled: !sel?.text, checked: sel?.text ? sel.align === a : false,
        })),
      ],
    },
    {
      title: '배경음악',
      items: [
        { label: '음악 파일 고르기… (여러 곡 가능)', onClick: () => bgmInput.current?.click(), title: '슬라이드를 넘겨도 계속 흐르는 음악. PPT 파일에는 저장되지 않습니다' },
        { label: bgm.on ? '멈추기' : '재생', onClick: bgm.toggle, disabled: !bgm.count, hint: 'M' },
        { label: '다음 곡', onClick: bgm.next, disabled: bgm.count < 2 },
        { label: '배경음악 빼기', onClick: bgm.clear, disabled: !bgm.count },
      ],
    },
    {
      title: '보기',
      items: [
        ...CAPTION_LAYOUTS.map((l) => ({ label: `자막 배치: ${l.label}`, onClick: () => setCapLayout(l.id), checked: capLayout === l.id, title: l.hint })),
        { separator: true as const },
        { label: fixedEnOnly ? '준비된 자막: 영어만 (누르면 모든 언어)' : '준비된 자막: 모든 언어 (누르면 영어만)', onClick: () => setFixedEnOnly((v) => !v) },
        { label: editing ? '편집 패널 닫기' : '편집 패널 열기', onClick: () => setEditing((v) => !v) },
      ],
    },
  ]
  return (
    <div className="presenter">
      <header>
        <strong>예배 발표기</strong>
        <span className="ver" title="프로그램 버전 (변경 내역: CHANGELOG.md)">v{APP_VERSION}</span>
        <span className="file">{deck.name}</span>
        <button onClick={() => void openAudience()}>{audienceOpen ? '청중 화면 닫기' : '청중 화면 열기'}</button>
        <button className={editing ? 'lang on' : ''} onClick={() => setEditing((v) => !v)} title="요소 옮기기·크기·서식, 글 고치기, 슬라이드 삭제·복제·순서">
          {editing ? '편집 끝' : '편집'}
        </button>
        {unsaved && (
          <button className="pill off" onClick={() => void savePptxFile()} title="고친 PPT를 새 파일로 저장 (원본은 그대로)">
            저장 안 됨 · PPT 저장
          </button>
        )}
        <button className={qr ? 'lang on' : ''} onClick={() => setQr((v) => !v)} title="프로젝터에 성도용 통역 QR 코드 띄우기 (Q 키)">
          통역 QR {qr ? '끄기' : '띄우기'}
        </button>
        <button onClick={openConnect} title="통역·마이크·인증서 QR 모음 (별도 창)">
          휴대폰 연결
        </button>
        <span className="langs" title={`자막 언어 (최대 ${MAX_LANGS}개, 영어는 기본)`}>
          {LANGUAGES.map((l) => {
            const on = langs.includes(l.code)
            const full = !on && langs.length >= MAX_LANGS
            return (
              <button
                key={l.code}
                className={on ? 'lang on' : 'lang'}
                disabled={l.code === 'en' || full}
                onClick={() => setLangs((cur) => toggleLang(cur, l.code))}
              >
                {l.label}
              </button>
            )
          })}
        </span>
        <button
          className={fixedEnOnly ? 'pill on' : 'pill off'}
          onClick={() => setFixedEnOnly((v) => !v)}
          title="교독문·찬양 가사 같은 준비된 자막을 프로젝터에 영어만 띄울지, 고른 언어를 모두 띄울지 (실시간 번역은 항상 고른 언어 모두)"
        >
          {fixedEnOnly ? '준비된 자막: 영어만' : '준비된 자막: 모든 언어'}
        </button>
        {fixed ? (
          <span className="pill ready" title="자막 파일의 번역을 띄우는 중 (실시간 번역 꺼짐, 비용 없음)">
            준비된 자막
          </span>
        ) : (
          <button className={live ? 'pill on' : 'pill off'} onClick={() => setTranslate((t) => !t)} title="T 키">
            {live ? '번역 켜짐' : '번역 꺼짐'}
          </button>
        )}
        <label className="caption-file" title="미리 번역한 자막 파일(.json)">
          {captions ? `자막 파일: ${captions.title || captions.slides.size + '장'}` : '자막 파일 열기'}
          <input type="file" accept=".json" hidden onChange={(e) => e.target.files?.[0] && void loadCaptions(e.target.files[0], deck)} />
        </label>
        <span className="cap-size" title="프로젝터 자막 글씨 크기 (- / + 키)">
          자막 글씨
          <button onClick={() => handleKey('-')}>A−</button>
          <b>{Math.round(capScale * 100)}%</b>
          <button onClick={() => handleKey('+')}>A+</button>
        </span>
        <span className="cap-size" title="프로젝터 자막 위치 ([ / ] 키)">
          자막 위치
          <button onClick={() => handleKey('[')}>▼</button>
          <button onClick={() => handleKey(']')}>▲</button>
        </span>
        <span className="cap-size layout-pick" title="자막과 슬라이드를 화면에 배치하는 방식">
          자막 배치
          {CAPTION_LAYOUTS.map((l) => (
            <button key={l.id} className={capLayout === l.id ? 'on' : ''} title={l.hint} onClick={() => setCapLayout(l.id)}>
              {l.label}
            </button>
          ))}
        </span>
        <span className={hubUp ? 'dot up' : 'dot down'} title="자막 서버 (caption_hub.py)">
          {hubUp ? '자막 서버 연결됨' : '자막 서버 없음'}
        </span>
        {black && <span className="pill black">화면 가림 (B)</span>}
        {(progress || captionWarn) && <span className="warn">{progress || captionWarn}</span>}
        <span className="count">
          {index + 1} / {deck.slides.length}
        </span>
      </header>
      <MenuBar menus={menus} />
      <input ref={openInput} type="file" accept=".pptx,.json" multiple hidden onChange={(e) => { void open([...(e.target.files ?? [])]); e.target.value = '' }} />
      <input ref={bgmInput} type="file" accept="audio/mpeg,audio/mp4,audio/wav,.mp3,.m4a,.wav" multiple hidden onChange={(e) => { bgm.pick([...(e.target.files ?? [])]); e.target.value = '' }} />
      <input ref={imageInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/bmp" hidden onChange={(e) => { void insertFile(e.target.files?.[0], 'image'); e.target.value = '' }} />
      <input ref={audioInput} type="file" accept="audio/mpeg,audio/mp4,audio/wav,.mp3,.m4a,.wav" hidden onChange={(e) => { void insertFile(e.target.files?.[0], 'audio'); e.target.value = '' }} />
      <input ref={videoInput} type="file" accept="video/mp4,video/quicktime,.mp4,.mov" hidden onChange={(e) => { void insertFile(e.target.files?.[0], 'video'); e.target.value = '' }} />
      <main>
        <div className="current" ref={mainRef}>
          {editing && source.current ? (
            <SlideEditor
              source={source.current} index={index} render={slide.render} images={images} width={fit(mainBox, aspect)}
              items={items} selected={selected} onSelect={setSelected}
              onBox={(id, box) => void edit({ kind: 'transform', index, elementId: id, box })}
              onEditText={(id) => { setSelected(id); focusWords() }}
            />
          ) : (
            <SlideThumb slide={slide.render} images={images} width={fit(mainBox, aspect)} />
          )}
        </div>
        <aside ref={sideRef} className={editing ? 'editing' : ''}>
          {bgm.count > 0 && (
            <div className="bgm">
              <button className={bgm.on ? 'on' : ''} onClick={bgm.toggle} title="M 키">{bgm.on ? '■' : '▶'} 배경음악</button>
              <span className="name" title={bgm.name}>{bgm.resting ? '(슬라이드 소리가 나는 동안 쉼) ' : ''}{bgm.name}</span>
              <input type="range" min={0} max={1} step={0.05} value={bgm.volume} title="배경음악 음량"
                onChange={(e) => bgm.setVolume(Number(e.target.value))} onPointerUp={(e) => e.currentTarget.blur()} />
            </div>
          )}
          {bgm.error && <div className="warn">{bgm.error}</div>}
          <div className="label">다음</div>
          {nextSlide ? (
            <SlideThumb slide={nextSlide.render} images={images} width={fit({ w: sideBox.w, h: sideBox.h * 0.4 }, aspect)} />
          ) : (
            <div className="end">마지막 슬라이드입니다</div>
          )}
          {slide.audio.map((c) => (
            <button key={c.url} className="audio" onClick={() => toggleAudio(c.url)}>
              {playing === c.url ? '■ 음악 멈추기' : '▶ 음악 재생'}
              {c.autoplay ? ' (자동 재생 슬라이드)' : ''}
            </button>
          ))}
          {slide.video.map((c) => {
            const st = videoStatus?.url === c.url ? videoStatus : null
            const started = videoCmd?.slide === index && videoCmd.url === c.url
            const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`
            return (
              <div key={c.url} className="video-ctl">
                <button
                  className="audio"
                  onClick={() => videoAction(c.url, !started || st?.ended ? 'start' : st?.playing ? 'pause' : 'resume')}
                >
                  {!started || st?.ended ? '▶ 영상 재생' : st?.playing ? '❚❚ 영상 일시정지' : '▶ 영상 이어서 재생'}
                  {c.autoplay ? ' (자동 재생)' : ' (→ 키로도 시작)'}
                </button>
                {started && st && (
                  <span className="video-time">
                    {mmss(st.time)} / {mmss(st.duration || 0)}
                    {st.ended ? ' · 끝남 (→ 다음 슬라이드)' : ''}
                  </span>
                )}
              </div>
            )
          })}
          {editing && (
            <div className="edit-panel">
              <div className="label">편집 ({index + 1}번 슬라이드)</div>
              <div className="edit-buttons">
                <button onClick={() => void edit({ kind: 'duplicate', index })}>복제</button>
                <button
                  onClick={() => window.confirm(`${index + 1}번 슬라이드를 지울까요? (원본 파일은 그대로입니다)`) && void edit({ kind: 'delete', index })}
                  disabled={deck.slides.length <= 1}
                >
                  삭제
                </button>
                <button onClick={() => void edit({ kind: 'move', index, to: index - 1 })} disabled={index === 0}>◀ 앞으로</button>
                <button onClick={() => void edit({ kind: 'move', index, to: index + 1 })} disabled={index === deck.slides.length - 1}>뒤로 ▶</button>
                <button onClick={() => void edit({ kind: 'hide', index, hidden: !slide.hidden })}>{slide.hidden ? '보이기' : '숨기기'}</button>
              </div>
              <div className="edit-buttons">
                <button onClick={undo} disabled={!undoStack.current.length}>↶ 실행 취소</button>
                <button onClick={redo} disabled={!redoStack.current.length}>↷ 다시 실행</button>
              </div>
              {sel ? (
                <FormatPanel
                  key={`${index}:${sel.id}`} item={sel} onFormat={format}
                  onFill={(color) => void edit({ kind: 'fill', index, elementId: sel.id, color })}
                  onOrder={(dir) => void edit({ kind: 'order', index, elementId: sel.id, dir })}
                  onCenter={center} onDelete={removeSelected}
                />
              ) : (
                <div className="hint">슬라이드에서 요소를 누르면 옮기기·크기·서식을 바꿀 수 있습니다. 글은 두 번 눌러 고칩니다.</div>
              )}
              {boxes.filter((b) => !sel || b.id === sel.id).map((b) => (
                <BoxEditor key={`${index}:${b.id}:${b.lines.join('\n')}`} current={b.id === sel?.id} lines={b.lines}
                  onApply={(lines) => void edit({ kind: 'text', index, elementId: b.id, lines })} />
              ))}
              {boxes.length === 0 && <div className="hint">이 슬라이드에는 고칠 수 있는 글 상자가 없습니다 (그림·표·그룹 안의 글은 안 됨).</div>}
              <div className="label">이 슬라이드의 요소 (위가 맨 앞)</div>
              <div className="item-list">
                {items.length === 0 && <div className="hint">(요소 없음)</div>}
                {[...items].reverse().map((it) => (
                  <button className={it.id === selected ? 'item-row on' : 'item-row'} key={it.id} title={it.label} onClick={() => setSelected(it.id)}>
                    {it.label}
                  </button>
                ))}
              </div>
              <div className="edit-buttons">
                <button onClick={() => void savePptxFile()}>PPT 저장 (.pptx)</button>
                <button onClick={saveCaptionFile} disabled={!captions} title="슬라이드 번호가 바뀐 자막 파일">자막 파일 저장</button>
              </div>
              {saving && <div className="hint">{saving}</div>}
            </div>
          )}
          <div className="label">노트</div>
          <div className="notes">{slide.notes || '(노트 없음)'}</div>
          <div className="label">{fixed ? '준비된 자막 (이 슬라이드)' : '최근 자막'}</div>
          <div className="last-caption">
            {fixed
              ? langs.filter((c) => fixedShown?.[c]).map((c) => <div key={c}>{fixedShown![c]}</div>)
              : lastCaption.length
                ? lastCaption.map((l, i) => <div key={i}>{l.text}</div>)
                : '(아직 없음)'}
          </div>
          <div className="keys">→ / ← 넘기기 · T 번역 켜기/끄기 · B 화면 가림 · M 배경음악 · Q 통역 QR · −/+ 자막 글씨 · [ / ] 자막 위치 · Home/End 처음/끝</div>
        </aside>
      </main>
      <div className="strip" ref={stripRef}>
        {deck.slides.map((s, i) => (
          <button
            key={i}
            data-i={i}
            className={
              (i === index ? 'thumb current ' : 'thumb ') + (s.hidden ? 'hidden-slide ' : '') +
              (captions?.slides.has(s.no) ? 'tr-fixed' : liveTranslation(carried[i]!, markers[i] ?? null, false) ? 'tr-on' : 'tr-off')
            }
            onClick={() => go(i)}
            title={s.title}
          >
            <SlideThumb slide={s.render} images={images} width={144} />
            <span>
              {s.no}
              {captions?.slides.has(s.no) ? ' · 자막' : markers[i] === true ? ' · 번역 ON' : markers[i] === false ? ' · 번역 OFF' : ''}
              {s.hidden ? ' · 숨김' : ''}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

/** One text box's words: edited in a text area, written to the slide with 적용. */
function BoxEditor({ lines, current, onApply }: { lines: string[]; current: boolean; onApply: (lines: string[]) => void }) {
  const [text, setText] = useState(lines.join('\n'))
  const changed = text !== lines.join('\n')
  return (
    <div className={current ? 'box-editor current' : 'box-editor'}>
      <textarea value={text} rows={Math.min(8, Math.max(2, text.split('\n').length))} onChange={(e) => setText(e.target.value)} />
      <div className="edit-buttons">
        <button disabled={!changed} onClick={() => onApply(text.split('\n'))}>적용</button>
        <button disabled={!changed} onClick={() => setText(lines.join('\n'))}>되돌리기</button>
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Presenter />)
