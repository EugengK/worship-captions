/** Look of the selected element: text size and style, colours, order, position. */
import React, { useEffect, useRef, useState } from 'react'
import type { SlideItem } from './edit'
import type { TextFormat } from './geometry'

/** Colour picker that reports once the hand rests: the browser fires on every step inside the picker. */
function ColorInput({ value, title, onPick }: { value: string; title: string; onPick: (color: string) => void }) {
  const [v, setV] = useState(value)
  const timer = useRef(0)
  const latest = useRef(onPick)
  latest.current = onPick
  useEffect(() => setV(value), [value])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return (
    <input
      type="color"
      value={v || '#ffffff'}
      title={title}
      onChange={(e) => {
        const c = e.target.value
        setV(c)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => latest.current(c.toUpperCase()), 250)
      }}
    />
  )
}

/** Size box: typed sizes apply with Enter or on leaving the box. */
function SizeInput({ value, onSet }: { value: number | null; onSet: (pt: number) => void }) {
  const shown = value === null ? '' : String(Math.round(value * 10) / 10)
  const [v, setV] = useState(shown)
  useEffect(() => setV(shown), [shown])
  const apply = () => {
    const n = Number(v)
    if (v !== shown && n >= 6 && n <= 400) onSet(n)
    else setV(shown)
  }
  return (
    <input
      type="number" min={6} max={400} className="size" title="글자 크기 (pt)" value={v}
      onChange={(e) => setV(e.target.value)} onBlur={apply}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  )
}

export function FormatPanel({
  item, onFormat, onFill, onOrder, onCenter, onDelete,
}: {
  item: SlideItem
  onFormat: (f: TextFormat) => void
  onFill: (color: string) => void
  onOrder: (dir: 'front' | 'back' | 'forward' | 'backward') => void
  onCenter: (axis: 'x' | 'y') => void
  onDelete: () => void
}) {
  const on = (b: boolean) => (b ? 'on' : '')
  return (
    <div className="format-panel">
      <div className="label">고른 요소 — {item.label}</div>
      {item.text && (
        <div className="edit-buttons">
          <button title="글자 작게" onClick={() => onFormat({ scale: 1 / 1.1 })}>가−</button>
          <SizeInput value={item.size} onSet={(size) => onFormat({ size })} />
          <button title="글자 크게" onClick={() => onFormat({ scale: 1.1 })}>가+</button>
          <button className={on(item.bold)} title="굵게" onClick={() => onFormat({ bold: !item.bold })}><b>굵게</b></button>
          <button className={on(item.italic)} title="기울임" onClick={() => onFormat({ italic: !item.italic })}><i>기울임</i></button>
          <button className={on(item.underline)} title="밑줄" onClick={() => onFormat({ underline: !item.underline })}><u>밑줄</u></button>
          {(['left', 'center', 'right'] as const).map((a) => (
            <button key={a} className={on(item.align === a)} onClick={() => onFormat({ align: a })}>
              {a === 'left' ? '왼쪽' : a === 'center' ? '가운데' : '오른쪽'}
            </button>
          ))}
        </div>
      )}
      {(item.text || item.fill) && (
        <div className="edit-buttons">
          {item.text && <label>글자 색 <ColorInput value={item.color} title="글자 색" onPick={(color) => onFormat({ color })} /></label>}
          {item.fill && <label>채우기 <ColorInput value={item.fillColor} title="채우기 색" onPick={onFill} /></label>}
          {item.fill && <button onClick={() => onFill('none')}>채우기 없음</button>}
        </div>
      )}
      <div className="edit-buttons">
        <button onClick={() => onOrder('front')}>맨 앞으로</button>
        <button onClick={() => onOrder('forward')}>앞으로</button>
        <button onClick={() => onOrder('backward')}>뒤로</button>
        <button onClick={() => onOrder('back')}>맨 뒤로</button>
        <button onClick={() => onCenter('x')}>가로 가운데</button>
        <button onClick={() => onCenter('y')}>세로 가운데</button>
        <button className="danger" onClick={onDelete}>요소 삭제</button>
      </div>
    </div>
  )
}
