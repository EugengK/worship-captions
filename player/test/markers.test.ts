// Run: node --experimental-strip-types --test test/markers.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { autoplayIds, notesMarker, translationStates } from '../src/markers.ts'

test('notes markers', () => {
  assert.equal(notesMarker('설교 시작 [번역 ON]'), true)
  assert.equal(notesMarker('[번역 off] 찬송'), false)
  assert.equal(notesMarker('[ 번역 ON ]'), true)
  assert.equal(notesMarker('[번역 ON] 실수로 [번역 OFF]'), false)
  assert.equal(notesMarker('그냥 메모'), null)
})

test('markers carry forward; off before the first marker', () => {
  assert.deepEqual(translationStates([null, false, null, true, null, null, false, null]),
    [false, false, false, true, true, true, false, false])
  assert.deepEqual(translationStates([null, null]), [true, true]) // no markers: always on
})

test('audio that PowerPoint starts by itself', () => {
  const auto = '<p:cTn id="5" presetID="1" presetClass="mediacall" presetSubtype="0" fill="hold" nodeType="afterEffect"><p:stCondLst/><p:childTnLst><p:cmd type="call" cmd="playFrom(0.0)"><p:cBhvr><p:cTn id="6"/><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cBhvr></p:cmd></p:childTnLst></p:cTn>'
  const click = auto.replace('afterEffect', 'clickEffect').replace('spid="2"', 'spid="7"')
  assert.deepEqual([...autoplayIds(auto + click)], ['2'])
})

test('prepared caption file', async () => {
  const { parseCaptionFile, mismatchedSlides, liveTranslation } = await import('../src/markers.ts')
  const f = parseCaptionFile(JSON.stringify({
    title: '2026-11-01',
    slides: { '38': { ko: '교독문 1 시편 1편', en: 'Blessed is the one\nwho does not walk', th: '' }, x: { en: 'bad' }, '0': { en: 'bad' } },
  }))
  assert.equal(f.title, '2026-11-01')
  assert.deepEqual([...f.slides.keys()], [38])
  assert.deepEqual(f.slides.get(38), { en: 'Blessed is the one\nwho does not walk' }) // empty th dropped, ko is a check
  assert.deepEqual(mismatchedSlides(f, () => '교독문 1  시편 1편 복 있는 사람은'), [])
  assert.deepEqual(mismatchedSlides(f, () => '찬송 300장'), [38])
  assert.throws(() => parseCaptionFile('{"x":1}'))
  assert.equal(liveTranslation(true, null, true), false) // prepared captions: no live cost
  assert.equal(liveTranslation(true, true, true), true) // unless the notes ask for it
  assert.equal(liveTranslation(false, null, false), false)
})

test('caption file can switch live translation per slide', async () => {
  const { parseCaptionFile, translationStates } = await import('../src/markers.ts')
  const f = parseCaptionFile(JSON.stringify({ slides: { '2': { live: false }, '4': { live: true, en: 'x' } } }))
  assert.deepEqual([...f.live], [[2, false], [4, true]])
  assert.deepEqual([...f.slides.keys()], [4])
  const markers = [1, 2, 3, 4, 5].map((no) => f.live.get(no) ?? null)
  assert.deepEqual(translationStates(markers), [false, false, false, true, true])
})

test('video volume and click-to-play from the slide timing', async () => {
  const { mediaVolume } = await import('../src/markers.ts')
  // As PowerPoint wrote it for the 2026-11-01 children's talk video (shape id 3)
  const xml =
    '<p:cTn id="5" presetID="1" presetClass="mediacall" presetSubtype="0" fill="hold" nodeType="clickEffect"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:cmd type="call" cmd="playFrom(0.0)"><p:cBhvr><p:cTn id="6" dur="99221" fill="hold"/><p:tgtEl><p:spTgt spid="3"/></p:tgtEl></p:cBhvr></p:cmd></p:childTnLst></p:cTn>' +
    '<p:video><p:cMediaNode vol="80000"><p:cTn id="7" fill="hold" display="0"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="3"/></p:tgtEl></p:cMediaNode></p:video>'
  assert.equal(mediaVolume(xml, '3'), 0.8)
  assert.equal(mediaVolume(xml, '9'), 1)
  assert.deepEqual([...autoplayIds(xml)], []) // starts on a click, not by itself
})

test('captions follow slides that are deleted, duplicated or moved', async () => {
  const { parseCaptionFile, remapCaptionFile, captionFileJson } = await import('../src/markers.ts')
  const f = parseCaptionFile(JSON.stringify({ title: 't', slides: { '1': { live: false }, '2': { en: 'two' }, '3': { live: true, en: 'three' } } }))
  // delete slide 2
  const d = remapCaptionFile(f, [1, 3])
  assert.deepEqual([...d.slides], [[2, { en: 'three' }]])
  assert.deepEqual([...d.live], [[1, false], [2, true]])
  // duplicate slide 2: the copy (new slide 3) has no prepared caption
  const c = remapCaptionFile(f, [1, 2, null, 3])
  assert.deepEqual([...c.slides.keys()], [2, 4])
  // move slide 3 to the front, and back to JSON
  const m = remapCaptionFile(f, [3, 1, 2])
  assert.deepEqual(JSON.parse(captionFileJson(m)).slides, { '1': { live: true, en: 'three' }, '2': { live: false }, '3': { en: 'two' } })
  assert.deepEqual(parseCaptionFile(captionFileJson(m)).slides, m.slides)
})

test('a short title box is no mismatch; another slide is', async () => {
  const { parseCaptionFile, mismatchedSlides } = await import('../src/markers.ts')
  const f = parseCaptionFile(JSON.stringify({ slides: { '1': { ko: '고백기도인도자성부하나님께' }, '2': { ko: '고백기도인도자' }, '3': { ko: '봉헌' } } }))
  assert.deepEqual(mismatchedSlides(f, (no) => ['고백 기도', '교회 소식', ''][no - 1]), [2, 3])
})
