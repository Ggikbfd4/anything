import assert from 'node:assert/strict'
import test from 'node:test'
import type { CaptionCue } from '../src/engine/captions/generator'
import {
  DEFAULT_FINAL_CAPTION_SETTINGS,
  FINAL_CAPTION_STYLES,
  capiteDefaultsForStyle,
  clipLocalCues,
} from '../src/engine/captions/finalStyles'
import { captionsToCapiteAss } from '../src/engine/captions/capiteAss'
import { CAPITE_STYLE_IDS } from '../src/engine/captions/capiteStyles'
import { buildFinalExportArgs, buildFinalVideoFilter } from '../src/engine/captions/finalExport'
import { resolveBundledFont } from '../src/engine/clips/subtitleFont'

const cue = (): CaptionCue => ({
  start: 0,
  end: 2,
  text: 'move with me',
  words: [
    { text: 'move', start: 0, end: 0.6 },
    { text: 'with', start: 0.6, end: 1.3 },
    { text: 'me', start: 1.3, end: 2 },
  ],
  timingSource: 'forced',
})

const assFor = (style: string) => {
  const settings = capiteDefaultsForStyle(style as typeof DEFAULT_FINAL_CAPTION_SETTINGS.style)
  return captionsToCapiteAss([cue()], settings, 2, 1080, 1920)
}

test('final studio offers all 27 Capite templates', () => {
  assert.equal(FINAL_CAPTION_STYLES.length, 27)
  assert.deepEqual(FINAL_CAPTION_STYLES.map(style => style.id), [...CAPITE_STYLE_IDS])
  assert.equal(new Set(FINAL_CAPTION_STYLES.map(style => style.id)).size, 27)
})

test('the selected font id maps to a bundled TTF family used by libass', () => {
  const font = resolveBundledFont('oswald')
  assert.equal(font.family, 'Oswald')
  assert.equal(font.file, 'Oswald.ttf')
  const capiteFont = resolveBundledFont('bebas-neue')
  assert.equal(capiteFont.family, 'Bebas Neue')
  assert.equal(capiteFont.file, 'BebasNeue-400.ttf')
})

test('each Capite animation engine writes its own real libass tags', () => {
  assert.match(assFor('hormozi') ?? '', /\\c&H00FFFF00/)
  assert.match(assFor('crimson-pop') ?? '', /\\3c&H00481DE1/)
  assert.match(assFor('karaoke') ?? '', /\\kf\d+/)
  assert.match(assFor('mrbeast') ?? '', /\\c&H000066FF/)
  assert.match(assFor('minimal') ?? '', /\\fscx110\\fscy110/)
  assert.match(assFor('cyberpunk') ?? '', /\\blur4/)
  assert.match(assFor('bounce') ?? '', /\\t\(0,50,\\fscx/)
  assert.match(assFor('ali-abdaal') ?? '', /\\t\(0,40,\\fscx/)
})

test('clip-local cues keep only overlapping speech and rebase word times', () => {
  const local = clipLocalCues([{
    start: 8,
    end: 12,
    text: 'inside outside',
    words: [
      { text: 'inside', start: 8, end: 10 },
      { text: 'outside', start: 10, end: 12 },
    ],
  }], 9, 11)

  assert.equal(local.length, 1)
  assert.equal(local[0].start, 0)
  assert.equal(local[0].end, 2)
  assert.deepEqual(local[0].words.map(word => [word.start, word.end]), [[0, 1], [1, 2]])
  assert.equal(clipLocalCues([cue()], 5, 8).length, 0)
})

test('final export arguments burn captions with the bundled font and keep audio', () => {
  const args = buildFinalExportArgs({
    inputName: 'clip-input.mp4',
    outputName: 'clip-final.mp4',
    assName: 'final-captions.ass',
    fontFamily: 'Montserrat',
    width: 1080,
    height: 1920,
    duration: 22.5,
  })

  assert.match(args.join(' '), /subtitles=final-captions\.ass:fontsdir=\/tmp:force_style='FontName=Montserrat'/)
  assert.match(args.join(' '), /scale=1080:1920:flags=lanczos/)
  assert.ok(args.includes('0:v:0'))
  assert.ok(args.includes('0:a?'))
  assert.ok(args.includes('aac'))
  assert.ok(args.includes('22.500'))
  assert.equal(args.at(-1), 'clip-final.mp4')
  assert.equal(buildFinalVideoFilter(1080, 1920, null, 'Roboto'), 'scale=1080:1920:flags=lanczos')
})
