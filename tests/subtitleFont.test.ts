import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSubtitlesFilter, SUBTITLE_FONT_FAMILY, SUBTITLE_FONT_FILE } from '../src/engine/clips/subtitleFont'

test('subtitle filter points libass at the bundled font directory', () => {
  const filter = buildSubtitlesFilter('captions.ass')
  assert.equal(filter, `subtitles=captions.ass:fontsdir=/tmp:force_style='FontName=${SUBTITLE_FONT_FAMILY}'`)
  assert.match(filter, /fontsdir=\/tmp/)
  assert.ok(SUBTITLE_FONT_FILE.endsWith('.ttf'))
})
