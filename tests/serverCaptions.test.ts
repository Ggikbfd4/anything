import assert from 'node:assert/strict'
import test from 'node:test'
import {
  cueAtTime,
  patchCueWord,
  previewStyle,
  rescaleCueTiming,
  rewriteCueWords,
  toCapitePreviewSettings,
} from '../src/engine/server/captions'
import type { ServerCaptionSettings } from '../src/engine/server/captions'
import type { CaptionCue } from '../src/engine/captions/generator'

const cue: CaptionCue = {
  start: 2,
  end: 5,
  text: 'hello brave world',
  words: [
    { text: 'hello', start: 2, end: 3 },
    { text: 'brave', start: 3, end: 4 },
    { text: 'world', start: 4, end: 5 },
  ],
  timingSource: 'forced',
}

test('cueAtTime finds the cue covering a clip-local time', () => {
  assert.equal(cueAtTime([cue], 1.9), null)
  assert.equal(cueAtTime([cue], 2), cue)
  assert.equal(cueAtTime([cue], 4.99), cue)
  assert.equal(cueAtTime([cue], 5), null)
})

test('rewriteCueWords keeps the cue span and redistributes real word times', () => {
  const next = rewriteCueWords(cue, 'one two')
  assert.equal(next.text, 'one two')
  assert.equal(next.words.length, 2)
  assert.equal(next.start, 2)
  assert.equal(next.end, 5)
  assert.equal(next.words[0].start, 2)
  assert.equal(next.words[1].end, 5)
  assert.ok(next.words[1].start >= next.words[0].end)
})

test('rescaleCueTiming clamps to the clip and scales every word', () => {
  const next = rescaleCueTiming(cue, -1, 99, 8)
  assert.equal(next.start, 0)
  assert.equal(next.end, 8)
  assert.equal(next.words[0].start, 0)
  assert.equal(next.words[2].end, 8)
  for (let index = 1; index < next.words.length; index += 1) {
    assert.ok(next.words[index].start >= next.words[index - 1].end - 1e-9)
  }
})

test('previewStyle maps server styles onto Capite templates', () => {
  assert.equal(previewStyle('hormozi'), 'hormozi')
  assert.equal(previewStyle('none'), 'hormozi')
  assert.equal(previewStyle('karaoke'), 'karaoke')
  assert.equal(previewStyle('mrbeast'), 'mrbeast')
})

test('patchCueWord edits one word and repairs overlaps', () => {
  const next = patchCueWord(cue, 1, { text: 'bold', start: 2.5, end: 3.2 })
  assert.equal(next.words[1].text, 'bold')
  assert.equal(next.text, 'hello bold world')
  assert.equal(next.timingSource, 'estimated')
  for (let index = 1; index < next.words.length; index += 1) {
    assert.ok(next.words[index].start >= next.words[index - 1].end)
  }
  assert.ok(next.words.every(word => word.start >= next.start && word.end <= next.end))
})

test('patchCueWord ignores an out-of-range index', () => {
  assert.equal(patchCueWord(cue, 9, { text: 'x' }), cue)
})

test('toCapitePreviewSettings carries the normalized server values into the preview', () => {
  const settings = {
    style: 'podcast-hook',
    fontId: 'cairo',
    fontFamily: 'Cairo',
    fontSize: 72,
    fontWeight: 800,
    italic: false,
    uppercase: true,
    letterSpacing: 1,
    textAlign: 'center',
    color: '#ffffff',
    highlightColor: '#ffd84d',
    outlineColor: '#101010',
    backgroundColor: '#000000',
    backgroundOpacity: 0.4,
    box: true,
    outline: true,
    outlineWidth: 3,
    shadow: 2,
    animationSpeed: 1.2,
    lineSpacing: 1.3,
    maxWords: 5,
    maxCharacters: 42,
    marginX: 0.05,
    marginY: 0.08,
    x: 0.5,
    y: 0.8,
    captionPosition: 20,
    rtl: true,
    language: 'ar',
    textCasing: 'uppercase',
    weightTransition: 'light-to-bold',
    playResX: 1080,
    playResY: 1920,
  } satisfies ServerCaptionSettings
  const options = toCapitePreviewSettings(settings)
  assert.equal(options.styleId, 'podcast-hook')
  assert.equal(options.primaryColor, '#ffffff')
  assert.equal(options.highlightColor, '#ffd84d')
  assert.equal(options.outlineColor, '#101010')
  assert.equal(options.fontSize, 72)
  assert.equal(options.box, true)
  assert.equal(options.casing, 'uppercase')
  assert.equal(options.captionPosition, 20)
  assert.equal(options.language, 'ar')
  assert.equal(options.weightTransition, 'light-to-bold')
})
