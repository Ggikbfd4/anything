import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_WHISPER_MODEL,
  DEFAULT_WHISPER_MODEL_ID,
  WHISPER_MODELS,
  isWhisperModelId,
} from '../src/engine/audio/whisperModels'

test('the upload tool defaults to the small Hugging Face Whisper checkpoint', () => {
  assert.equal(DEFAULT_WHISPER_MODEL_ID, 'tiny')
  assert.equal(DEFAULT_WHISPER_MODEL, 'Xenova/whisper-tiny')
})

test('both Whisper choices are real Hugging Face repositories', () => {
  assert.equal(WHISPER_MODELS.tiny.id, 'Xenova/whisper-tiny')
  assert.equal(WHISPER_MODELS.base.id, 'onnx-community/whisper-base')
  for (const model of Object.values(WHISPER_MODELS)) {
    assert.match(model.id, /^[^/\s]+\/[^/\s]+$/)
    assert.ok(model.label.length > 0)
  }
})

test('unknown model identifiers are rejected instead of silently changing backend', () => {
  assert.equal(isWhisperModelId('tiny'), true)
  assert.equal(isWhisperModelId('base'), true)
  assert.equal(isWhisperModelId('Xenova/whisper-large'), false)
  assert.equal(isWhisperModelId(''), false)
})
