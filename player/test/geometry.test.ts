// Run: node --experimental-strip-types --test test/geometry.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyFormat, hits, moveBox, resizeBox } from '../src/geometry.ts'

const b = { x: 100, y: 100, cx: 200, cy: 100 }
const near = (a: number, e: number) => assert.ok(Math.abs(a - e) < 1e-6, `${a} != ${e}`)

test('resize keeps the opposite corner', () => {
  assert.deepEqual(resizeBox(b, 0, { h: 1, v: 1 }, 50, 20, false, 1), { x: 100, y: 100, cx: 250, cy: 120 })
  assert.deepEqual(resizeBox(b, 0, { h: -1, v: -1 }, 50, 20, false, 1), { x: 150, y: 120, cx: 150, cy: 80 })
  const r = resizeBox(b, 0, { h: -1, v: -1 }, -100, 0, true, 1) // proportions kept
  assert.deepEqual(r, { x: 0, y: 50, cx: 300, cy: 150 })
})

test('resize stops at the smallest size and never flips', () => {
  const r = resizeBox(b, 0, { h: 1, v: 0 }, -900, 0, false, 10)
  assert.deepEqual(r, { x: 100, y: 100, cx: 10, cy: 100 })
  // a flat line stays flat
  assert.equal(resizeBox({ x: 0, y: 5, cx: 50, cy: 0 }, 0, { h: 1, v: 0 }, 10, 9, false, 10).cy, 0)
})

test('resize of a box turned 90 degrees follows the pointer', () => {
  // turned clockwise, the right handle points down: dragging down makes it longer, its left edge stays
  const r = resizeBox(b, 90, { h: 1, v: 0 }, 0, 40, false, 1)
  near(r.cx, 240)
  near(r.x + r.cx / 2, 200)
  near(r.y + r.cy / 2, 170)
})

test('pointer inside a turned box', () => {
  assert.equal(hits(b, 0, 110, 150), true)
  assert.equal(hits(b, 90, 110, 150), false)
  assert.equal(hits(b, 90, 200, 60), true)
})

test('moving catches the centre', () => {
  const m = moveBox(b, 105, 0, { cx: 600, cy: 600 }, 8)
  assert.equal(m.box.x, 200)
  assert.equal(m.snapX, true)
  assert.equal(m.snapY, false)
})

test('formatting clears the inherited marks, so the file keeps the change', () => {
  const run = { text: '가', fontSize: 20, fontSizeImplicit: true, color: '#000000', colorFollowsTheme: true, boldImplicit: true }
  const el: any = { text: { paragraphs: [{ runs: [run] }] } }
  assert.equal(applyFormat(el, { color: '#FF0000', scale: 1.5, bold: true }), true)
  assert.deepEqual(run, { text: '가', fontSize: 30, color: '#FF0000', bold: true })
  assert.equal(el.dirty, true)
  const only: any = { text: { paragraphs: [{ runs: [{ text: 'a' }] }] } }
  applyFormat(only, { align: 'right' })
  assert.equal(only.dirty, undefined)
  assert.deepEqual(only.dirtyPPr, { align: true })
})
