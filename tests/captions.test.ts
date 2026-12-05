import assert from 'node:assert/strict'
import test from 'node:test'
import {
  captionsToSrt,
  captionsToVtt,
  generateCaptions,
  normalizeCue,
} from '../src/engine/captions/generator'
import type { CaptionChunk } from '../src/engine/captions/generator'

test('normalizeCue repairs overlaps and drops invalid word timings', () => {
  const cue = normalizeCue({
    start: 1,
    end: 4,
    text: 'hello world later',
    words: [
      { text: 'hello', start: 0.4, end: 1.4 },
      { text: 'bad', start: 2, end: 2 },
      { text: 'world', start: 1.2, end: 3.5 },
      { text: 'later', start: 9, end: 10 },
    ],
  })

  assert.equal(cue.words.length, 3)
  // normalizeCue expands the cue to cover valid words and clamps late words back inside it.
  assert.equal(cue.start, 0.4)
  assert.equal(cue.end, 4)
  assert.ok(cue.words.every(word => word.start >= cue.start && word.end <= cue.end))
  for (let index = 1; index < cue.words.length; index += 1) {
    assert.ok(cue.words[index].start >= cue.words[index - 1].end)
  }
})

test('generateCaptions preserves forced word timestamps and labels the track as forced', () => {
  const chunks: CaptionChunk[] = [{
    text: 'Real word timing matters',
    timestamp: [0, 3],
    timingSource: 'forced',
    words: [
      { text: 'Real', start: 0.1, end: 0.5 },
      { text: 'word', start: 0.55, end: 1.1 },
      { text: 'timing', start: 1.15, end: 2.2 },
      { text: 'matters', start: 2.25, end: 2.9 },
    ],
  }]

  const cues = generateCaptions(chunks, { maxWords: 2 })
  assert.ok(cues.length >= 2)
  assert.ok(cues.every(cue => cue.timingSource === 'forced'))
  assert.deepEqual(cues.flatMap(cue => cue.words.map(word => word.text)), ['Real', 'word', 'timing', 'matters'])
  assert.equal(cues[0].words[0].start, 0.1)
})

test('generateCaptions estimates segment timing only when no word timestamps exist', () => {
  const chunks: CaptionChunk[] = [{
    text: 'one two three',
    timestamp: [2, 5],
    timingSource: 'segment',
  }]

  const [cue] = generateCaptions(chunks)
  assert.ok(cue)
  assert.equal(cue.timingSource, 'estimated')
  assert.equal(cue.text, 'one two three')
  assert.equal(cue.words.length, 3)
  assert.ok(cue.words[0].start >= 2)
  assert.ok(cue.words[cue.words.length - 1].end <= 5)
})

test('sidecar SRT and VTT exports are well formed', () => {
  const cues = generateCaptions([{
    text: 'Hello world now',
    timestamp: [61.25, 62.5],
    timingSource: 'segment',
  }])

  const srt = captionsToSrt(cues)
  assert.match(srt, /00:01:01,250 --> 00:01:02,500/)

  const vtt = captionsToVtt(cues)
  assert.match(vtt, /^WEBVTT\n\n/)
  assert.match(vtt, /00:01:01\.250 --> 00:01:02\.500/)
})
