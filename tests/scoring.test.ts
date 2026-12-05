import assert from 'node:assert/strict'
import test from 'node:test'
import { generateHighlights, generateVisualHighlights } from '../src/engine/clips/scoring'
import type { TranscriptionSegment } from '../src/engine/audio/transcription'

test('generateHighlights scores grounded transcript windows without inventing timestamps', () => {
  const chunks: TranscriptionSegment[] = [
    { text: 'This is ordinary filler.', timestamp: [0, 2] },
    { text: 'The secret is that most people miss this important detail!', timestamp: [5, 18] },
    { text: 'Another ordinary sentence follows.', timestamp: [21, 28] },
  ]

  const highlights = generateHighlights(chunks, { minDuration: 5, maxDuration: 30 })
  assert.ok(highlights.length > 0)
  const insight = highlights.find(highlight => highlight.category === 'insight')
  assert.ok(insight)
  assert.match(insight.text, /The secret/)
  assert.ok(insight.start >= 4.5 && insight.end <= 18.6)
  assert.ok(insight.score > 32)
  assert.ok(insight.reasons.some(reason => /Insight/.test(reason)))
  assert.ok(highlights.every(highlight => Number.isFinite(highlight.start) && Number.isFinite(highlight.end)))
})

test('highlight boundaries prefer sentence ends and real word timestamps', () => {
  const chunks: TranscriptionSegment[] = [
    {
      text: 'The first complete sentence ends here.',
      timestamp: [1, 4],
      words: [
        { text: 'The', start: 1.05, end: 1.25 },
        { text: 'first', start: 1.3, end: 1.7 },
        { text: 'complete', start: 1.75, end: 2.2 },
        { text: 'sentence', start: 2.25, end: 2.8 },
        { text: 'ends', start: 2.85, end: 3.2 },
        { text: 'here.', start: 3.25, end: 3.9 },
      ],
    },
    {
      text: 'The secret is that most people miss this important detail!',
      timestamp: [4.2, 12],
      words: [
        { text: 'The', start: 4.3, end: 4.5 },
        { text: 'secret', start: 4.6, end: 5.1 },
        { text: 'is', start: 5.2, end: 5.4 },
        { text: 'that', start: 5.5, end: 5.8 },
        { text: 'most', start: 5.9, end: 6.2 },
        { text: 'people', start: 6.3, end: 6.9 },
        { text: 'miss', start: 7, end: 7.4 },
        { text: 'this', start: 7.5, end: 7.8 },
        { text: 'important', start: 7.9, end: 8.6 },
        { text: 'detail!', start: 8.7, end: 9.4 },
      ],
    },
  ]

  const highlights = generateHighlights(chunks, { minDuration: 5, maxDuration: 20 })
  const insight = highlights.find(highlight => highlight.category === 'insight')
  assert.ok(insight)
  assert.ok(insight.reasons.some(reason => /sentence boundary/.test(reason)))
  assert.ok(insight.reasons.some(reason => /word timestamps/.test(reason)))
  assert.ok(Math.abs(insight.start - 4.3) < 0.01)
  assert.ok(Math.abs(insight.end - 9.4) < 0.01)
})

test('generateVisualHighlights anchors candidates to observed transitions only', () => {
  const highlights = generateVisualHighlights({
    duration: 40,
    scenes: [{ start: 6, end: 12 }, { start: 24, end: 31 }],
    visualFrames: [
      { time: 1, predictions: [{ label: 'talking head', score: 0.6 }] },
      { time: 24, predictions: [{ label: 'gameplay', score: 0.7 }] },
    ],
    minDuration: 8,
    maxDuration: 12,
    maxHighlights: 5,
  })

  assert.ok(highlights.length > 0)
  assert.ok(highlights.every(highlight => highlight.reasons.some(reason => /observed scene or visual-context transition/.test(reason))))
  assert.ok(highlights.every(highlight => highlight.reasons.some(reason => /No transcript was available/.test(reason))))
  assert.ok(highlights.some(highlight => Math.abs(highlight.start - 6) < 0.01))
  assert.ok(highlights.every(highlight => highlight.end - highlight.start >= 8 && highlight.end - highlight.start <= 12))
})

test('highlight score floor and preferred content type are honored', () => {
  const chunks: TranscriptionSegment[] = [
    { text: 'What if the whole plan changes in one second?', timestamp: [0, 8] },
    { text: 'This is ordinary filler.', timestamp: [12, 20] },
  ]

  const preferred = generateHighlights(chunks, {
    minDuration: 5,
    maxDuration: 20,
    preferredCategory: 'question',
  })
  const question = preferred.find(highlight => highlight.category === 'question')
  assert.ok(question)
  assert.ok(question.reasons.some(reason => /preferred content type: question/.test(reason)))

  const plain = generateHighlights(chunks, { minDuration: 5, maxDuration: 20 })
  const plainQuestion = plain.find(highlight => highlight.category === 'question')
  assert.ok(plainQuestion)
  assert.ok(question.score > plainQuestion.score)

  const filtered = generateHighlights(chunks, { minDuration: 5, maxDuration: 20, minScore: 101 })
  assert.equal(filtered.length, 0)
})
