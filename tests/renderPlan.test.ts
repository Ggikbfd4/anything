import assert from 'node:assert/strict'
import test from 'node:test'
import { buildCaptionRerenderArgs, buildExportArgs, buildRenderPlan } from '../src/engine/clips/renderPlan'
import type { RenderClip } from '../src/engine/clips/renderPlan'

const clip: RenderClip = {
  id: 7,
  start: 10,
  end: 20,
  aspectRatio: '9:16',
  cropMode: 'center',
  centerX: 0.5,
  centerY: 0.5,
  fitFrame: false,
}

function planWith(overrides: Partial<RenderClip> = {}) {
  return buildRenderPlan({
    clip: { ...clip, ...overrides },
    inputName: 'source.mp4',
    outputName: 'output.mp4',
    videoWidth: 1920,
    videoHeight: 1080,
    faces: null,
    objects: null,
    visualLabel: 'podcast interview',
  })
}

test('render plan keeps the clip-local crop composition', () => {
  const plan = planWith()
  assert.equal(plan.inputName, 'source.mp4')
  assert.equal(plan.start, 10)
  assert.equal(plan.duration, 10)
  assert.equal(plan.mapVideo, '0:v:0')
  assert.match(plan.videoFilter, /crop=/)
})

test('every plan keeps one source stream: no split screen, stack or duplicated background', () => {
  const cropPlan = planWith()
  const fitPlan = planWith({ fitFrame: true })
  for (const plan of [cropPlan, fitPlan]) {
    assert.equal(plan.filterComplex, null)
    assert.equal(plan.mapVideo, '0:v:0')
    assert.ok(!plan.videoFilter.includes('split='))
    assert.ok(!plan.videoFilter.includes('vstack'))
    assert.ok(!plan.videoFilter.includes('overlay'))
    assert.ok(!plan.videoFilter.includes('boxblur'))
  }
  assert.match(fitPlan.videoFilter, /^scale=.*pad=/)
  assert.match(fitPlan.composition, /Whole frame fit/)
})

test('export args map video and audio and use the planned filter', () => {
  const args = buildExportArgs(planWith())
  assert.deepEqual(args.slice(0, 4), ['-ss', '10.000', '-i', 'source.mp4'])
  assert.ok(args.includes('-filter_complex') === false)
  assert.ok(args.includes('-vf'))
  assert.match(args[args.indexOf('-vf') + 1], /crop=/)
  assert.ok(args.includes('0:a?'))
  assert.equal(args[args.indexOf('-preset') + 1], 'veryfast')
  assert.equal(args[args.indexOf('-crf') + 1], '23')
  assert.equal(args[args.length - 1], 'output.mp4')
})

test('export quality changes the single-frame encoder settings', () => {
  const fast = buildExportArgs(planWith(), 'fast')
  const high = buildExportArgs(planWith(), 'high')
  assert.equal(fast[fast.indexOf('-preset') + 1], 'ultrafast')
  assert.equal(fast[fast.indexOf('-crf') + 1], '26')
  assert.equal(high[high.indexOf('-preset') + 1], 'fast')
  assert.equal(high[high.indexOf('-crf') + 1], '19')
})

test('caption re-render args use the exported MP4 with a resolvable subtitle font', () => {
  const args = buildCaptionRerenderArgs('exported.mp4', 'updated.mp4', 'captions.ass')
  assert.deepEqual(args.slice(0, 2), ['-i', 'exported.mp4'])
  assert.ok(!args.includes('-ss'))
  assert.deepEqual(args.slice(6, 8), ['-vf', "subtitles=captions.ass:fontsdir=/tmp:force_style='FontName=Noto Sans Arabic'"])
  assert.equal(args[args.length - 1], 'updated.mp4')

  const withoutCaptions = buildCaptionRerenderArgs('exported.mp4', 'updated.mp4', null)
  assert.ok(!withoutCaptions.includes('-vf'))
})
