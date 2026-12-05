import assert from 'node:assert/strict'
import test from 'node:test'
import {
  deleteSegment,
  editedOffsets,
  editedToOriginal,
  normalizeSegments,
  originalToEdited,
  remapCues,
  segmentsDuration,
  splitAt,
} from '../src/engine/server/timeline'
import type { CaptionCue } from '../src/engine/captions/generator'

test('normalizeSegments clamps, sorts and merges overlapping sections', () => {
  const segments = normalizeSegments([
    { start: 5, end: 8 },
    { start: 1, end: 3 },
    { start: 2.5, end: 4 },
    { start: 9, end: 99 },
    { start: 20, end: 20.1 },
  ], 10)
  assert.deepEqual(segments, [
    { start: 1, end: 4 },
    { start: 5, end: 8 },
    { start: 9, end: 10 },
  ])
  assert.equal(segmentsDuration(segments), 7)
})

test('adjacent sections from a split are not merged', () => {
  assert.deepEqual(
    normalizeSegments([{ start: 0, end: 2 }, { start: 2, end: 4 }], 6),
    [{ start: 0, end: 2 }, { start: 2, end: 4 }],
  )
})

test('normalizeSegments rejects empty and too-short timelines', () => {
  assert.throws(() => normalizeSegments([], 10))
  assert.throws(() => normalizeSegments([{ start: 1, end: 1.1 }], 10))
})

test('original and edited time mapping skips deleted sections', () => {
  const segments = [{ start: 1, end: 3 }, { start: 5, end: 6 }]
  assert.equal(originalToEdited(segments, 1.5), 0.5)
  assert.equal(originalToEdited(segments, 4), null)
  assert.equal(originalToEdited(segments, 5.5), 2.5)
  assert.equal(editedToOriginal(segments, 0.5), 1.5)
  assert.equal(editedToOriginal(segments, 2.5), 5.5)
  assert.equal(editedToOriginal(segments, 9), null)
  assert.deepEqual(editedOffsets(segments), [{ offset: 0, span: 2 }, { offset: 2, span: 1 }])
})

test('split and delete edit the kept sections', () => {
  const segments = [{ start: 0, end: 6 }]
  const split = splitAt(segments, 2.5)
  assert.deepEqual(split, [{ start: 0, end: 2.5 }, { start: 2.5, end: 6 }])
  assert.deepEqual(splitAt(segments, 0.05), segments)
  assert.deepEqual(deleteSegment(split, 1), [{ start: 0, end: 2.5 }])
  assert.deepEqual(deleteSegment([{ start: 0, end: 2.5 }], 0), [{ start: 0, end: 2.5 }])
})

const cue: CaptionCue = {
  start: 0,
  end: 4,
  text: 'one two three four',
  timingSource: 'forced',
  words: [
    { text: 'one', start: 0, end: 1 },
    { text: 'two', start: 1, end: 2 },
    { text: 'three', start: 2, end: 3 },
    { text: 'four', start: 3, end: 4 },
  ],
}

test('remapCues removes deleted words and shifts the rest', () => {
  const oldSegments = [{ start: 0, end: 4 }]
  const newSegments = [{ start: 0, end: 2 }, { start: 3, end: 4 }]
  const cues = remapCues([cue], oldSegments, newSegments)
  const words = cues.flatMap(item => item.words.map(word => word.text))
  assert.deepEqual(words, ['one', 'two', 'four'])
  const four = cues.flatMap(item => item.words).find(word => word.text === 'four')
  assert.ok(four)
  // 3s becomes 2s after the 1s cut.
  assert.equal(four.start, 2)
  assert.equal(four.end, 3)
})

test('remapCues splits a word that spans a cut', () => {
  const spanning: CaptionCue = {
    start: 0,
    end: 4,
    text: 'long',
    words: [{ text: 'long', start: 0, end: 4 }],
    timingSource: 'forced',
  }
  const cues = remapCues([spanning], [{ start: 0, end: 4 }], [{ start: 0, end: 2 }, { start: 2, end: 4 }])
  assert.equal(cues.length, 2)
  assert.equal(cues[0].words[0].end, 2)
  // Cues stay in the continuous edited timeline; the server slices them per
  // kept section at render time.
  assert.equal(cues[1].words[0].start, 2)
  assert.equal(cues[1].words[0].end, 4)
})
