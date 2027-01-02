/**
 * A classic desktop menu bar (파일 · 슬라이드 · 삽입 · 서식 · 보기) for the presenter window:
 * click a title to drop its menu down, click an item to run it, Esc or a click elsewhere closes it.
 * Moving along the bar while a menu is open switches menus, like PowerPoint and Keynote.
 */
import React, { useEffect, useRef, useState } from 'react'

export type MenuItem =
  | { separator: true }
  | {
      label: string
      onClick: () => void
      disabled?: boolean
      /** shown at the right, e.g. "→" */
      hint?: string
      /** a check mark in front: the option is on */
      checked?: boolean
      title?: string
    }

export interface Menu {
  title: string
  items: MenuItem[]
}

export function MenuBar({ menus }: { menus: Menu[] }) {
  const [open, setOpen] = useState<number | null>(null)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (open === null) return
    const close = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(null)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null)
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', esc)
    }
  }, [open])

  return (
    <nav className="menubar" ref={root}>
      {menus.map((m, i) => (
        <div key={m.title} className={open === i ? 'menu open' : 'menu'}>
          <button
            className="menu-title"
            onClick={() => setOpen(open === i ? null : i)}
            onMouseEnter={() => open !== null && setOpen(i)}
          >
            {m.title}
          </button>
          {open === i && (
            <div className="menu-drop">
              {m.items.map((it, k) =>
                'separator' in it ? (
                  <hr key={k} />
                ) : (
                  <button
                    key={k}
                    className="menu-item"
                    disabled={it.disabled}
                    title={it.title}
                    onClick={() => {
                      setOpen(null)
                      it.onClick()
                    }}
                  >
                    <span className="check">{it.checked ? '✓' : ''}</span>
                    <span className="lab">{it.label}</span>
                    {it.hint && <span className="hint">{it.hint}</span>}
                  </button>
                ),
              )}
            </div>
          )}
        </div>
      ))}
    </nav>
  )
}
