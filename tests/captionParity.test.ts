import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import {
  CAPITE_STYLE_CONFIGS,
  CAPITE_STYLE_IDS,
  DEFAULT_CAPITE_STYLE,
  buildLibassTextShadow,
  capitePreviewMetrics,
  resolveCapiteStyle,
} from '../src/engine/captions/capiteStyles'
import { captionsToCapiteAss } from '../src/engine/captions/capiteAss'
import { capiteLayoutMetrics, groupCapiteWords } from '../src/engine/captions/capiteLayout'
import { capiteDefaultsForStyle } from '../src/engine/captions/finalStyles'
import type { CaptionCue } from '../src/engine/captions/generator'

const cue: CaptionCue = {
  start: 0,
  end: 2,
  text: 'hello world',
  timingSource: 'forced',
  words: [
    { text: 'hello', start: 0, end: 1 },
    { text: 'world', start: 1, end: 2 },
  ],
}

test('the frontend catalogue is byte-for-byte the same style data as the server', () => {
  const server = JSON.parse(readFileSync(join(process.cwd(), 'server/app/capite-styles.config.json'), 'utf8')) as {
    styles: Record<string, Record<string, unknown>>
  }
  assert.equal(Object.keys(server.styles).length, 27)
  assert.deepEqual([...CAPITE_STYLE_IDS].sort(), Object.keys(server.styles).sort())
  for (const id of CAPITE_STYLE_IDS) {
    const expected = server.styles[id]
    const actual = CAPITE_STYLE_CONFIGS[id]
    for (const key of [
      'name', 'category', 'description', 'fontName', 'fontSize', 'primaryColor',
      'highlightColor', 'outlineColor', 'shadowColor', 'shadowAlpha', 'outlineSize',
      'shadowDepth', 'bold', 'italic', 'letterSpacing', 'wordSpacing', 'animationType',
    ] as const) {
      assert.deepEqual(actual[key], expected[key], `${id}.${key}`)
    }
  }
})

test('preview metrics follow Capite 180px-phone scaling against a 1080px video', () => {
  const style = resolveCapiteStyle(DEFAULT_CAPITE_STYLE)
  const metrics = capitePreviewMetrics(style, 180)
  assert.equal(metrics.scale, 180 / 1080)
  assert.equal(metrics.fontSize, Math.round(style.fontSize * (180 / 1080) * 10) / 10)
  assert.ok(metrics.outlineSize > 0)
})

test('the preview stroke mirrors libass eight-direction outline', () => {
  const shadow = buildLibassTextShadow('#000000', 4, 2)
  const parts = shadow.split(', ')
  assert.equal(parts.length, 9)
  assert.ok(parts.includes('4px 0 0 #000000'))
  assert.ok(parts.includes('-4px 0 0 #000000'))
  assert.ok(parts.includes('0 2px 4px rgba(0,0,0,0.6)'))
  assert.equal(buildLibassTextShadow('none', 4, 0), 'none')
})

test('Capite grouping respects the character budget and two-line limit', () => {
  const style = resolveCapiteStyle('hormozi')
  const { maxChars } = capiteLayoutMetrics('en', style.fontSize)
  const words = Array.from({ length: 40 }, (_, index) => ({
    text: `word${index}`, start: index, end: index + 1,
  }))
  const groups = groupCapiteWords(words, style, 'en')
  assert.ok(groups.length > 1)
  for (const group of groups) {
    const lines = new Set(group.words.map(word => word.line))
    assert.ok(lines.size <= 2)
    for (const line of lines) {
      const text = group.words.filter(word => word.line === line).map(word => word.word).join(' ')
      assert.ok(text.length <= maxChars + 12, 'a single long word may overflow, a line may not')
    }
  }
})

test('Capite ASS uses the template font, highlight and bottom-centre position', () => {
  const settings = { ...capiteDefaultsForStyle('hormozi'), captionPosition: 25 }
  const ass = captionsToCapiteAss([cue], settings, 2, 1080, 1920)
  assert.ok(ass)
  assert.match(ass, /PlayResX: 1080/)
  assert.match(ass, /PlayResY: 1920/)
  assert.match(ass, /Style: Default,Montserrat,/)
  assert.match(ass, /\\pos\(540,1440\)/)
  assert.match(ass, /\\c&H00FFFF00/)
  assert.match(ass, /HELLO/)
  assert.match(ass, /WORLD/)
  assert.equal((ass.match(/^Dialogue:/gm) ?? []).length, 2)
})

test('Capite ASS honours the horizontal caption anchor', () => {
  const settings = { ...capiteDefaultsForStyle('hormozi'), captionPosition: 25, x: 0.25 }
  const ass = captionsToCapiteAss([cue], settings, 2, 1080, 1920)
  assert.ok(ass)
  assert.match(ass, /\\pos\(270,1440\)/)
})

test('Capite box templates use border style 3 and a solid active-word box', () => {
  const settings = capiteDefaultsForStyle('crimson-pop')
  const ass = captionsToCapiteAss([cue], settings, 2, 1080, 1920)
  assert.ok(ass)
  const styleLine = ass.split('\n').find(line => line.startsWith('Style: Default,')) ?? ''
  const fields = styleLine.split(',')
  assert.equal(fields[15], '3')
  assert.match(ass, /\\3c&H00481DE1/)
  assert.match(ass, /\\3a&H00&/)
})

test('Arabic captions use the bundled Arabic fallback and keep the text', () => {
  const arabic: CaptionCue = {
    start: 0,
    end: 2,
    text: 'مرحبا بالعالم',
    timingSource: 'forced',
    words: [
      { text: 'مرحبا', start: 0, end: 1 },
      { text: 'بالعالم', start: 1, end: 2 },
    ],
  }
  const settings = { ...capiteDefaultsForStyle('hormozi'), language: 'ar' }
  const ass = captionsToCapiteAss([arabic], settings, 2, 1080, 1920)
  assert.ok(ass)
  assert.match(ass, /Style: Default,Noto Sans Arabic,/)
  assert.match(ass, /مرحبا/)
})
