import test from 'node:test'
import assert from 'node:assert/strict'
import { CLIP_LENGTH_PRESETS } from '../src/engine/uploadHighlights.ts'

test('clip length presets give highlight detection bounded real durations', () => {
  const keys = Object.keys(CLIP_LENGTH_PRESETS)
  assert.deepEqual(keys, ['short', 'medium', 'long'])
  for (const preset of Object.values(CLIP_LENGTH_PRESETS)) {
    assert.ok(preset.minDuration > 0)
    assert.ok(preset.maxDuration > preset.minDuration)
    assert.ok(preset.target >= preset.minDuration)
    assert.ok(preset.target <= preset.maxDuration)
  }
  assert.equal(CLIP_LENGTH_PRESETS.short.maxDuration, CLIP_LENGTH_PRESETS.medium.minDuration)
  assert.equal(CLIP_LENGTH_PRESETS.medium.maxDuration, CLIP_LENGTH_PRESETS.long.minDuration)
})
