import assert from 'node:assert/strict'
import test from 'node:test'
import type { CaptionCue } from '../src/engine/captions/generator'
import { findActiveCaption, getVideoContentRect } from '../src/engine/captions/preview'
import { buildCompositionPreviewStyle } from '../src/engine/clips/preview'

const cues: CaptionCue[] = [{
  start: 12,
  end: 16,
  text: 'Hello there',
  timingSource: 'forced',
  words: [
    { text: 'Hello', start: 12, end: 14 },
    { text: 'there', start: 14, end: 16 },
  ],
}]

test('caption preview offset maps exported video time to source captions', () => {
  assert.deepEqual(findActiveCaption(cues, 2.5 + 10), { cue: cues[0], wordIndex: 0 })
  assert.deepEqual(findActiveCaption(cues, 3 + 10), { cue: cues[0], wordIndex: 0 })
  assert.deepEqual(findActiveCaption(cues, 5 + 10), { cue: cues[0], wordIndex: 1 })
  assert.deepEqual(findActiveCaption(cues, 7 + 10), { cue: null, wordIndex: -1 })
})

test('caption anchors use the painted video area, not the letterbox around it', () => {
  const portrait = getVideoContentRect(800, 600, 1080, 1920)
  assert.equal(Math.round(portrait.width), 338)
  assert.equal(Math.round(portrait.height), 600)
  assert.equal(Math.round(portrait.left), 231)

  const landscape = getVideoContentRect(800, 600, 1920, 1080)
  assert.equal(Math.round(landscape.width), 800)
  assert.equal(Math.round(landscape.height), 450)
  assert.equal(Math.round(landscape.top), 75)
})

test('composition preview guide uses target ratio and fit mode', () => {
  const crop = buildCompositionPreviewStyle({
    aspectRatio: '9:16', cropMode: 'manual', centerX: 0.8, centerY: 0.25, fitFrame: false,
  }, 1920, 1080)
  assert.equal(crop.aspectRatio, (9 / 16).toFixed(4))
  assert.equal(crop.objectFit, 'cover')
  assert.equal(crop.objectPosition, '80% 25%')

  const fit = buildCompositionPreviewStyle({
    aspectRatio: '9:16', cropMode: 'center', centerX: 0.8, centerY: 0.25, fitFrame: true,
  }, 1920, 1080)
  assert.equal(fit.objectFit, 'contain')
  assert.equal(fit.objectPosition, '50% 50%')
})
