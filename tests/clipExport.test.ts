import assert from 'node:assert/strict'
import test from 'node:test'
import { mapClipExportProgress } from '../src/engine/uploadHighlights.ts'

test('clip export progress uses real FFmpeg output time, not estimated steps', () => {
  assert.equal(mapClipExportProgress(0, 40), 0)
  assert.equal(mapClipExportProgress(10_000_000, 40), 0.25)
  assert.equal(mapClipExportProgress(39_000_000, 40), 0.975)
  assert.equal(mapClipExportProgress(80_000_000, 40), 1)
})

test('invalid export progress never invents completion', () => {
  assert.equal(mapClipExportProgress(Number.NaN, 40), 0)
  assert.equal(mapClipExportProgress(-5_000_000, 40), 0)
  assert.equal(mapClipExportProgress(10_000_000, 0), 0)
  assert.equal(mapClipExportProgress(10_000_000, Number.POSITIVE_INFINITY), 0)
})
