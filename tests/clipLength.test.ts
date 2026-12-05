import assert from 'node:assert/strict'
import test from 'node:test'
import { CLIP_LENGTH_PRESETS } from '../src/engine/uploadHighlights.ts'
import { generateHighlights } from '../src/engine/clips/scoring.ts'
import type { TranscriptionSegment } from '../src/engine/audio/transcription.ts'

/** A realistic transcript of short, sentence-aligned Whisper chunks with small pauses. */
function makeTranscript(count: number, seconds = 6, gap = 0.5): TranscriptionSegment[] {
  return Array.from({ length: count }, (_, index) => {
    const start = index * (seconds + gap)
    const end = start + seconds
    return {
      text: `Sentence number ${index + 1} explains another useful detail.`,
      timestamp: [start, end],
      words: [
        { text: 'Sentence', start: start + 0.1, end: start + 0.6 },
        { text: 'number', start: start + 0.7, end: start + 1.1 },
        { text: `${index + 1}`, start: start + 1.2, end: start + 1.5 },
        { text: 'explains', start: start + 1.6, end: start + 2.4 },
        { text: 'another', start: start + 2.5, end: start + 3.1 },
        { text: 'useful', start: start + 3.2, end: start + 3.8 },
        { text: 'detail.', start: start + 3.9, end: seconds > 4 ? end - 0.1 : end },
      ],
    }
  })
}

test('medium clips chosen in the UI are actually 30–60 seconds', () => {
  const preset = CLIP_LENGTH_PRESETS.medium
  const chunks = makeTranscript(20)
  const highlights = generateHighlights(chunks, {
    minDuration: preset.minDuration,
    maxDuration: preset.maxDuration,
    targetDuration: preset.target,
    sourceDuration: 129,
    maxHighlights: 6,
  })
  assert.ok(highlights.length > 0)
  for (const highlight of highlights) {
    const length = highlight.end - highlight.start
    assert.ok(length >= preset.minDuration - 0.05, `${highlight.id} was only ${length}s`)
    assert.ok(length <= preset.maxDuration + 0.05, `${highlight.id} was ${length}s`)
  }
})

test('short and long presets constrain their own clip lengths', () => {
  for (const key of ['short', 'long'] as const) {
    const preset = CLIP_LENGTH_PRESETS[key]
    const chunks = makeTranscript(36)
    const highlights = generateHighlights(chunks, {
      minDuration: preset.minDuration,
      maxDuration: preset.maxDuration,
      targetDuration: preset.target,
      sourceDuration: 233,
      maxHighlights: 5,
    })
    assert.ok(highlights.length > 0)
    for (const highlight of highlights) {
      const length = highlight.end - highlight.start
      assert.ok(length >= preset.minDuration - 0.05, `${key}: ${highlight.id} was ${length}s`)
      assert.ok(length <= preset.maxDuration + 0.05, `${key}: ${highlight.id} was ${length}s`)
    }
  }
})

test('a single 5–10s sentence is combined with its neighbours, not returned alone', () => {
  const preset = CLIP_LENGTH_PRESETS.medium
  const chunks = makeTranscript(8, 8, 1)
  const highlights = generateHighlights(chunks, {
    minDuration: preset.minDuration,
    maxDuration: preset.maxDuration,
    targetDuration: preset.target,
    sourceDuration: 71,
    maxHighlights: 4,
  })
  assert.ok(highlights.length > 0)
  assert.ok(highlights.every(highlight => highlight.end - highlight.start >= preset.minDuration - 0.05))
})

test('short scene boundaries no longer truncate a clip below the chosen minimum', () => {
  const preset = CLIP_LENGTH_PRESETS.medium
  const chunks = makeTranscript(14)
  const highlights = generateHighlights(chunks, {
    audio: null,
    scenes: [{ start: 0, end: 13 }, { start: 26, end: 39 }],
    minDuration: preset.minDuration,
    maxDuration: preset.maxDuration,
    targetDuration: preset.target,
    sourceDuration: 90,
    maxHighlights: 4,
  })
  assert.ok(highlights.length > 0)
  assert.ok(highlights.every(highlight => highlight.end - highlight.start >= preset.minDuration - 0.05))
})

test('a video shorter than the preset is labelled honestly instead of inventing duration', () => {
  const preset = CLIP_LENGTH_PRESETS.medium
  const chunks = makeTranscript(3, 6, 0.5)
  const highlights = generateHighlights(chunks, {
    minDuration: preset.minDuration,
    maxDuration: preset.maxDuration,
    targetDuration: preset.target,
    sourceDuration: 19,
    maxHighlights: 4,
  })
  assert.ok(highlights.length > 0)
  for (const highlight of highlights) {
    assert.ok(highlight.end <= 19.01)
    assert.ok(highlight.reasons.some(reason => /Source is shorter than the selected/.test(reason)))
  }
})
