import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { buildFinalExportArgs } from '../src/engine/captions/finalExport'
import { DEFAULT_FINAL_CAPTION_SETTINGS, captionMergeFingerprint, capiteDefaultsForStyle } from '../src/engine/captions/finalStyles'
import { captionsToCapiteAss } from '../src/engine/captions/capiteAss'
import type { CaptionCue } from '../src/engine/captions/generator'

const root = process.cwd()
const read = (path: string) => readFileSync(join(root, path), 'utf8')

const cues: CaptionCue[] = [{
  start: 0,
  end: 2,
  text: 'move with me',
  words: [
    { text: 'move', start: 0, end: 0.7 },
    { text: 'with', start: 0.7, end: 1.4 },
    { text: 'me', start: 1.4, end: 2 },
  ],
  timingSource: 'forced',
}]

test('final caption settings flow into a Capite ASS track with position and timing', () => {
  const settings = {
    ...capiteDefaultsForStyle('hormozi'),
    fontSize: 88,
    fontWeight: 600,
    italic: true,
    uppercase: false,
    textCasing: 'original' as const,
    letterSpacing: 3,
    color: '#112233',
    highlightColor: '#ffcc00',
    outlineColor: '#101010',
    backgroundColor: '#101010',
    box: false,
    outline: true,
    outlineWidth: 5,
    shadow: 3,
    captionPosition: 30,
    language: 'en',
  }
  const ass = captionsToCapiteAss(cues, settings, 2, 1080, 1920)
  assert.ok(ass)
  assert.match(ass, /Style: Default,Montserrat,88/)
  assert.match(ass, /\\pos\(540,1344\)/)
  assert.match(ass, /Style: Default,Montserrat,88\.0,[^,]+,&H000000FF,[^,]+,&H80000000,-1,1,/)
  assert.match(ass, /PlayResX: 1080/)
  assert.match(ass, /PlayResY: 1920/)
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:00\.69,Default/)
})

test('final export args burn captions with the bundled font and preserve audio', () => {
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
})

test('the post-render editor merges captions before revealing the final download', () => {
  const editor = read('src/components/FinalVideoStudio.tsx')
  assert.match(editor, /exportFinalCaptionedClip/)
  assert.match(editor, /Merge Captions/)
  assert.match(editor, /Download with Captions/)
  assert.match(editor, /onClick=\{\(\) => void mergeCaptions\(\)\}/)
  assert.match(editor, /onClick=\{downloadMerged\}/)
  assert.match(editor, /downloadBlob\(merged\.blob/)
  assert.ok(editor.indexOf('Merge Captions') < editor.indexOf('Download with Captions'))
  // The download handler is the only place that saves the final MP4: merging
  // itself must never trigger a download.
  assert.doesNotMatch(editor, /downloadBlob\(result\.blob/)
  assert.match(editor, /captionMergeFingerprint\(settings, effectiveCues\)/)
  assert.match(editor, /if \(!merged \|\| busy\) return/)
  assert.match(editor, /src=\{merged \? merged\.url : sourceUrl\}/)
  assert.match(editor, /hideCaptions=\{Boolean\(merged\)\}/)
  assert.match(editor, /<CapiteCaptionStage/)
})

test('a caption edit invalidates the merged MP4 fingerprint', () => {
  const base = captionMergeFingerprint(DEFAULT_FINAL_CAPTION_SETTINGS, cues)
  assert.equal(base, captionMergeFingerprint({ ...DEFAULT_FINAL_CAPTION_SETTINGS }, cues))
  assert.notEqual(base, captionMergeFingerprint({ ...DEFAULT_FINAL_CAPTION_SETTINGS, fontSize: 80 }, cues))
  assert.notEqual(base, captionMergeFingerprint({ ...DEFAULT_FINAL_CAPTION_SETTINGS, captionPosition: 20 }, cues))
  assert.notEqual(base, captionMergeFingerprint(DEFAULT_FINAL_CAPTION_SETTINGS, [{
    ...cues[0],
    words: [{ text: 'move', start: 1, end: 1.7 }],
  }]))
  assert.notEqual(base, captionMergeFingerprint(DEFAULT_FINAL_CAPTION_SETTINGS, [{
    ...cues[0],
    text: 'move now',
  }]))
})

test('the first screen opens the retained editor with the real rendered clip', () => {
  const first = read('src/FirstStep.tsx')
  assert.match(first, /autoDownload: false/)
  assert.match(first, /setFinalStudio\(\{/)
  assert.match(first, /generateCaptions\(/)
  assert.match(first, /<FinalVideoStudio/)
  assert.match(first, /<CapiteStyleGallery/)
})

test('caption sidecar downloads use a short-lived object URL', () => {
  const helper = read('src/engine/clips/download.ts')
  assert.match(helper, /URL\.createObjectURL\(blob\)/)
  assert.match(helper, /URL\.revokeObjectURL\(url\)/)
})
