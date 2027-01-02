/**
 * Background music that keeps playing while slides change: files picked from this computer, played in
 * turn and repeated, separate from the sounds inside the .pptx (it is not saved into the deck).
 * It fades in and out, and gives way while a slide's own music or video is playing.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

const FADE_MS = 1500
const STEP_MS = 50

export interface Bgm {
  /** name of the piece, '' when none is picked */
  name: string
  count: number
  on: boolean
  volume: number
  /** quiet because the slide itself is making sound */
  resting: boolean
  error: string
  pick: (files: File[]) => void
  toggle: () => void
  next: () => void
  setVolume: (v: number) => void
  clear: () => void
}

export function useBgm(slideSounding: boolean): Bgm {
  const audio = useRef<HTMLAudioElement | null>(null)
  const [list, setList] = useState<{ name: string; url: string }[]>([])
  const [at, setAt] = useState(0)
  const [on, setOn] = useState(false)
  const [volume, setVolume] = useState(0.5)
  const [error, setError] = useState('')
  const urls = useRef<string[]>([])

  const load = (url: string) => {
    if (!audio.current) audio.current = new Audio()
    audio.current.src = url
    audio.current.volume = 0
  }
  const step = useCallback(() => {
    const a = audio.current
    if (list.length > 1) setAt((i) => (i + 1) % list.length)
    else if (a) {
      a.currentTime = 0
      void a.play().catch(() => {})
    }
  }, [list])

  // Another piece: same player, new file
  useEffect(() => {
    if (!list[at]) return
    load(list[at]!.url)
    const a = audio.current!
    a.onended = step
    a.onerror = () => {
      setError(`재생할 수 없는 파일입니다: ${list[at]!.name}`)
      setOn(false)
    }
  }, [list, at, step])

  // Fade towards the wanted loudness; pause once silent
  const audible = on && !slideSounding
  useEffect(() => {
    const a = audio.current
    if (!a || !list.length) return
    if (audible && a.paused) {
      a.play().catch((e: Error) => {
        if (e.name === 'AbortError') return
        setError('배경음악을 시작하지 못했습니다. 다시 눌러 주세요.')
        setOn(false)
      })
    }
    const target = audible ? volume : 0
    const timer = window.setInterval(() => {
      const d = target - a.volume
      const max = STEP_MS / FADE_MS
      a.volume = Math.max(0, Math.min(1, Math.abs(d) <= max ? target : a.volume + Math.sign(d) * max))
      if (a.volume === target) {
        window.clearInterval(timer)
        if (!audible) a.pause()
      }
    }, STEP_MS)
    return () => window.clearInterval(timer)
  }, [audible, volume, list, at])

  const drop = () => {
    audio.current?.pause()
    for (const u of urls.current) URL.revokeObjectURL(u)
    urls.current = []
  }
  return {
    name: list[at]?.name ?? '',
    count: list.length,
    on,
    volume,
    resting: on && slideSounding,
    error,
    pick: (files) => {
      if (!files.length) return
      drop()
      const next = files.map((f) => ({ name: f.name, url: URL.createObjectURL(f) }))
      urls.current = next.map((n) => n.url)
      setError('')
      setList(next)
      setAt(0)
      setOn(true)
    },
    toggle: () => {
      setError('')
      setOn((v) => list.length > 0 && !v)
    },
    next: step,
    setVolume,
    clear: () => {
      drop()
      setOn(false)
      setList([])
      setAt(0)
    },
  }
}
