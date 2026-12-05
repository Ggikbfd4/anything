import assert from 'node:assert/strict'
import test from 'node:test'
import { cancellationError, isCancellation, modelProgressFraction } from '../src/engine/audio/uploadStatus'

test('cancellation is recognised only for the local cancellation signal', () => {
  assert.equal(isCancellation(cancellationError()), true)
  assert.equal(isCancellation(new Error('WebGPU Whisper initialization failed')), false)
  assert.equal(isCancellation('Transcription cancelled.'), false)
})

test('model download fractions map into the transcription progress slice', () => {
  assert.ok(Math.abs((modelProgressFraction(0) ?? 0) - 0.26) < 1e-9)
  assert.ok(Math.abs((modelProgressFraction(0.5) ?? 0) - 0.61) < 1e-9)
  assert.ok(Math.abs((modelProgressFraction(1) ?? 0) - 0.96) < 1e-9)
  assert.ok(Math.abs((modelProgressFraction(0.99) ?? 0) - 0.953) < 1e-9)
  assert.equal(modelProgressFraction(undefined), undefined)
  assert.equal(modelProgressFraction(Number.NaN), undefined)
  assert.equal(modelProgressFraction(2), 0.98)
})
