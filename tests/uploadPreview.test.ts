import assert from 'node:assert/strict'
import test from 'node:test'
import { clampPreviewTime, formatPreviewTime, isVideoFile } from '../src/uploadPreview'

test('video file detection accepts browser videos with or without a MIME type', () => {
  assert.equal(isVideoFile({ type: 'video/mp4', name: 'clip.mp4' }), true)
  assert.equal(isVideoFile({ type: '', name: 'clip.MOV' }), true)
  assert.equal(isVideoFile({ type: '', name: 'clip.webm' }), true)
  assert.equal(isVideoFile({ type: '', name: 'notes.txt' }), false)
  assert.equal(isVideoFile({ type: 'image/png', name: 'picture.png' }), false)
})

test('preview seek stays inside the real video duration', () => {
  assert.equal(clampPreviewTime(5, 10), 5)
  assert.equal(clampPreviewTime(-2, 10), 0)
  assert.equal(clampPreviewTime(50, 10), 10)
  assert.equal(clampPreviewTime(5, 0), 0)
  assert.equal(clampPreviewTime(Number.NaN, 10), 0)
  assert.equal(clampPreviewTime(5, Number.POSITIVE_INFINITY), 0)
})

test('preview clock is a stable mm:ss label', () => {
  assert.equal(formatPreviewTime(0), '0:00')
  assert.equal(formatPreviewTime(65.9), '1:05')
  assert.equal(formatPreviewTime(-4), '0:00')
  assert.equal(formatPreviewTime(Number.NaN), '0:00')
})
