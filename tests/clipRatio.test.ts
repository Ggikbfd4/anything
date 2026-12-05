import assert from 'node:assert/strict'
import test from 'node:test'
import type { FaceAnalysis } from '../src/engine/vision/detection.ts'
import {
  ASPECT_RATIO_LABELS,
  UPLOAD_ASPECT_RATIOS,
  buildUploadClipPlan,
  expectedRatioScale,
} from '../src/engine/uploadHighlights.ts'
import { buildExportArgs } from '../src/engine/clips/renderPlan.ts'

test('Select Ratio offers exactly the three requested output shapes', () => {
  assert.deepEqual([...UPLOAD_ASPECT_RATIOS], ['9:16', '16:9', '4:5'])
  assert.deepEqual(ASPECT_RATIO_LABELS, {
    '9:16': '9:16 (Vertical)',
    '16:9': '16:9 (Landscape)',
    '4:5': '4:5 (Portrait)',
  })
  assert.equal(expectedRatioScale('9:16'), 'scale=1080:1920')
  assert.equal(expectedRatioScale('16:9'), 'scale=1920:1080')
  assert.equal(expectedRatioScale('4:5'), 'scale=1080:1350')
})

test('every selected ratio becomes a real crop in the exported FFmpeg filter', () => {
  const landscape = buildUploadClipPlan({
    start: 10, end: 20, aspectRatio: '9:16', videoWidth: 1920, videoHeight: 1080,
  })
  assert.match(landscape.videoFilter, /crop=606:1080:/)
  assert.ok(landscape.videoFilter.includes(expectedRatioScale('9:16')))
  assert.equal(landscape.filterComplex, null)
  assert.equal(landscape.mapVideo, '0:v:0')

  const portrait = buildUploadClipPlan({
    start: 0, end: 12, aspectRatio: '16:9', videoWidth: 1080, videoHeight: 1920,
  })
  assert.match(portrait.videoFilter, /crop=1080:606:/)
  assert.ok(portrait.videoFilter.includes(expectedRatioScale('16:9')))

  const squareish = buildUploadClipPlan({
    start: 4, end: 16, aspectRatio: '4:5', videoWidth: 1920, videoHeight: 1080,
  })
  assert.match(squareish.videoFilter, /crop=864:1080:/)
  assert.ok(squareish.videoFilter.includes(expectedRatioScale('4:5')))
})

test('export arguments carry the crop filter and keep the original audio stream', () => {
  const plan = buildUploadClipPlan({
    start: 12.5, end: 32.5, aspectRatio: '9:16', videoWidth: 1920, videoHeight: 1080,
    inputName: 'input.mp4', outputName: 'clip.mp4',
  })
  const args = buildExportArgs(plan, 'balanced')
  assert.deepEqual(args.slice(0, 5), ['-ss', '12.500', '-i', 'input.mp4', '-t'])
  assert.ok(args.includes('-vf'))
  assert.ok(args.includes(plan.videoFilter))
  assert.ok(args.includes('0:a?'))
  assert.equal(args[args.length - 1], 'clip.mp4')
  assert.ok(!args.includes('-filter_complex'))
})

test('detected face tracks move the crop toward the subject instead of the frame centre', () => {
  const faces: FaceAnalysis = {
    samples: [
      { time: 10, faces: [{ x: 0.8, y: 0.5, width: 0.12, height: 0.18, score: 0.9 }] },
      { time: 14, faces: [{ x: 0.82, y: 0.52, width: 0.12, height: 0.18, score: 0.9 }] },
      { time: 18, faces: [{ x: 0.8, y: 0.5, width: 0.12, height: 0.18, score: 0.9 }] },
    ],
    faceSamples: 3,
    dominantCenter: { x: 0.807, y: 0.507 },
    trackingPath: [
      { time: 10, x: 0.8, y: 0.5 },
      { time: 14, x: 0.82, y: 0.52 },
      { time: 18, x: 0.8, y: 0.5 },
    ],
    faceTracks: [],
    twoPersonSamples: 0,
    note: 'test face track',
  }
  const centered = buildUploadClipPlan({
    start: 10, end: 20, aspectRatio: '9:16', videoWidth: 1920, videoHeight: 1080,
  })
  const tracked = buildUploadClipPlan({
    start: 10, end: 20, aspectRatio: '9:16', videoWidth: 1920, videoHeight: 1080, faces,
  })
  assert.match(centered.videoFilter, /crop=606:1080:656:/)
  assert.match(tracked.videoFilter, /^crop=606:1080:/)
  assert.ok(tracked.videoFilter.includes('if(lt(t'), 'the crop must follow the face path over time')
  assert.ok(tracked.videoFilter.includes('1232'), 'the crop must start near the detected face at x=0.8')
  assert.ok(!tracked.videoFilter.includes('crop=606:1080:656:'))
})

test('a clip with no readable face data still receives the selected ratio', () => {
  const plan = buildUploadClipPlan({
    start: 0, end: 8, aspectRatio: '4:5', videoWidth: 1080, videoHeight: 1920, faces: null,
  })
  assert.match(plan.videoFilter, /crop=1080:1350:/)
  assert.ok(plan.videoFilter.includes(expectedRatioScale('4:5')))
})
