/**
 * Projector window: the current slide, as large as the screen allows, with the caption band.
 * Opened by the presenter window, which owns the deck; this window only draws.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SlideThumb } from 'ieum-slides/SlideThumb'
import type { RenderSlide } from '@genoffice/pptx-render'
import { CaptionBand } from './CaptionBand'
import { imageUrls, preloadImages, type PlayerDeck, type VideoClip } from './deck'
import { registerFonts } from './fonts'
import { CHANNEL, LAN_URL, type ShowMessage, type VideoCommand } from './link'
import './player.css'

// F: fullscreen on, F again: back to a normal window. Older Safari (macOS 11) only has the webkit names.
function toggleFullscreen() {
  const d = document as any
  const el = document.documentElement as any
  if (document.fullscreenElement || d.webkitFullscreenElement) {
    void (document.exitFullscreen?.() ?? d.webkitExitFullscreen?.())
  } else {
    void (el.requestFullscreen?.() ?? el.webkitRequestFullscreen?.())
  }
}

/** The speaker icon of an audio clip is not shown on the projector (PowerPoint hides it too). */
function withoutAudioIcons(r: RenderSlide): RenderSlide {
  const nodes = r.nodes.filter((n: any) => !(n.type === 'picture' && n.media === 'audio'))
  return nodes.length === r.nodes.length ? r : { ...r, nodes }
}

/**
 * Videos of the slide on screen, laid over their poster frame. Hidden until started; after the end
 * the last frame stays (as in PowerPoint). Sound comes from this window. If the browser blocks
 * sound (no click in this window yet), the video plays muted and the presenter is told.
 */
function SlideVideos({
  clips, cmd, slide, channel,
}: { clips: VideoClip[]; cmd: VideoCommand | null; slide: number; channel: BroadcastChannel }) {
  const refs = useRef(new Map<string, HTMLVideoElement>())
  const [shown, setShown] = useState(new Set<string>())

  const report = (v: HTMLVideoElement, url: string) =>
    channel.postMessage({
      type: 'video-status', url, playing: !v.paused && !v.ended, time: v.currentTime,
      duration: Number.isFinite(v.duration) ? v.duration : 0, ended: v.ended, muted: v.muted,
    } satisfies ShowMessage)

  useEffect(() => {
    if (!cmd || cmd.slide !== slide) return
    const v = refs.current.get(cmd.url)
    if (!v) return
    if (cmd.action === 'pause') {
      v.pause()
      return
    }
    if (cmd.action === 'start') v.currentTime = 0
    setShown((s) => new Set(s).add(cmd.url))
    v.muted = false
    v.play().catch((e) => {
      if ((e as DOMException)?.name !== 'NotAllowedError') return
      v.muted = true
      void v.play().catch(() => {})
      report(v, cmd.url)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cmd?.seq])

  // A click in this window lets the browser play sound: unmute a video that had to start muted
  useEffect(() => {
    const on = () => {
      for (const [url, v] of refs.current) if (v.muted && !v.paused) { v.muted = false; report(v, url) }
    }
    window.addEventListener('pointerdown', on)
    return () => window.removeEventListener('pointerdown', on)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <>
      {clips.map((c) => (
        <video
          key={c.url}
          ref={(el) => {
            if (el) {
              el.volume = c.volume
              refs.current.set(c.url, el)
            } else refs.current.delete(c.url)
          }}
          src={c.url}
          preload="auto"
          playsInline
          style={{
            left: `${c.box.left}%`, top: `${c.box.top}%`, width: `${c.box.width}%`, height: `${c.box.height}%`,
            visibility: shown.has(c.url) ? 'visible' : 'hidden',
          }}
          onTimeUpdate={(e) => report(e.currentTarget, c.url)}
          onPlay={(e) => report(e.currentTarget, c.url)}
          onPause={(e) => report(e.currentTarget, c.url)}
          onEnded={(e) => report(e.currentTarget, c.url)}
          onLoadedMetadata={(e) => report(e.currentTarget, c.url)}
        />
      ))}
    </>
  )
}

function useWindowSize() {
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight })
  useEffect(() => {
    const on = () => setSize({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return size
}

function Audience() {
  const [deck, setDeck] = useState<PlayerDeck | null>(null)
  const [images, setImages] = useState(new Map<string, HTMLImageElement>())
  const [state, setState] = useState<Omit<Extract<ShowMessage, { type: 'state' }>, 'type'>>({
    index: 0, translate: false, black: false, langs: ['en'], fixed: null, scale: 1, lift: 8, video: null, qr: false,
  })
  const [fullscreen, setFullscreen] = useState(false)
  const { w, h } = useWindowSize()
  const channel = useMemo(() => new BroadcastChannel(CHANNEL), [])

  useEffect(() => {
    const load = async () => {
      const d: PlayerDeck | undefined = (window.opener as any)?.worshipPlayer?.deck
      if (!d) return
      await registerFonts(document, d.fonts)
      setImages(await preloadImages(document, imageUrls(d.slides)))
      setDeck(d)
    }
    channel.onmessage = (ev: MessageEvent<ShowMessage>) => {
      const m = ev.data
      if (m.type === 'deck') void load()
      else if (m.type === 'state') setState(m)
    }
    void load()
    channel.postMessage({ type: 'hello' } satisfies ShowMessage)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'f' || e.key === 'F') {
        toggleFullscreen()
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return
      e.preventDefault()
      channel.postMessage({ type: 'key', key: e.key } satisfies ShowMessage)
    }
    window.addEventListener('keydown', onKey)
    // Safety net: if the presenter window is gone (closed, crashed), close this one as well
    const watch = window.setInterval(() => {
      if (!window.opener || window.opener.closed) window.close()
    }, 1000)
    // A fullscreen popup (Chrome) fills the screen without document fullscreen; count it too
    const onResize = () =>
      setFullscreen(!!document.fullscreenElement || (window.innerWidth >= screen.width && window.innerHeight >= screen.height))
    onResize()
    window.addEventListener('resize', onResize)
    document.addEventListener('fullscreenchange', onResize)
    return () => {
      window.clearInterval(watch)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onResize)
      document.removeEventListener('fullscreenchange', onResize)
    }
  }, [channel])

  const slide = deck?.slides[state.index]
  const render = useMemo(() => (slide ? withoutAudioIcons(slide.render) : null), [slide])
  if (!deck || !render) {
    return (
      <div className="audience-wait" onClick={() => !document.fullscreenElement && void document.documentElement.requestFullscreen?.()}>
        청중 화면입니다. 노트북의 발표자 화면에서 예배 PPT를 열어 주세요.
        <br />이 창이 프로젝터 화면에 있으면 한 번 눌러 전체 화면으로 만드세요 (F 키도 가능).
      </div>
    )
  }
  // As large as fits; on a 16:10 projector the spare space stays below the slide for captions
  const width = Math.min(w, (h * render.widthPx) / render.heightPx)
  return (
    <div className="audience" onClick={() => !document.fullscreenElement && void document.documentElement.requestFullscreen?.()}>
      {!fullscreen && <div className="fs-hint">화면을 한 번 누르면 전체 화면이 됩니다 (F 키도 가능)</div>}
      <div className="audience-slide" style={{ width, visibility: state.black ? 'hidden' : 'visible' }}>
        <SlideThumb slide={render} images={images} width={width} />
        {/* keyed by slide: leaving the slide removes its videos, which stops them */}
        {slide!.video.length > 0 && (
          <SlideVideos key={state.index} clips={slide!.video} cmd={state.video} slide={state.index} channel={channel} />
        )}
      </div>
      {state.qr && (
        // Drawn in this page (not an iframe): an iframe over the slide left the window looking washed out in Safari
        <div className="qr-overlay">
          <div className="qr-title">실시간 통역 · Live interpretation</div>
          <img src={`${LAN_URL}/qr.svg`} alt="통역 QR" />
          <div className="qr-url">{LAN_URL}</div>
          <div className="qr-note">교회 Wi-Fi에 연결한 뒤 휴대폰 카메라로 찍으세요 · Connect to the church Wi-Fi, then scan</div>
        </div>
      )}
      <CaptionBand translate={state.translate} langs={state.langs} fixed={state.fixed} scale={state.scale} lift={state.lift} />
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Audience />)
