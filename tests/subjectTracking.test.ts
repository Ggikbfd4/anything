import assert from 'node:assert/strict'
import test from 'node:test'
import type { FaceAnalysis } from '../src/engine/vision/detection'
import type { ObjectAnalysis } from '../src/engine/vision/objects'
import { buildCropFilter, buildAnimatedCropFilter } from '../src/engine/clips/cropping'
import { buildUploadClipPlan } from '../src/engine/uploadHighlights'
import { hasSubjectTrack, planSubjectCropPath, sampleCropPath } from '../src/engine/clips/subjectTracking'
import { smoothFaceTrack } from '../src/engine/vision/detection'
import { smoothObjectTrack } from '../src/engine/vision/objects'

const width = 1920
const height = 1080
const base = { start: 0, end: 10, sourceWidth: width, sourceHeight: height, aspectRatio: '9:16' as const }

function facePath(points: Array<{ time: number; x: number; y?: number }>): FaceAnalysis {
  return {
    samples: [],
    faceSamples: points.length,
    dominantCenter: { x: 0.5, y: 0.5 },
    trackingPath: points.map(point => ({ time: point.time, x: point.x, y: point.y ?? 0.5 })),
    faceTracks: [],
    twoPersonSamples: 0,
    note: 'test observations',
  }
}

function objectTrack(points: Array<{ time: number; x: number }>): ObjectAnalysis {
  return {
    samples: [],
    tracks: [{
      id: 1,
      label: 'person',
      hits: points.length,
      lastSeen: points[points.length - 1].time,
      points: points.map(point => ({
        time: point.time, x: point.x - 0.06, y: 0.32, width: 0.12, height: 0.36, score: 0.8, label: 'person',
      })),
    }],
    analyzedFrames: points.length,
    detectedObjects: points.length,
    dominantObjects: ['person'],
    device: 'wasm',
    note: 'test observations',
  }
}

function movingPoints(from: number, to: number, count = 21) {
  return Array.from({ length: count }, (_, index) => ({
    time: index * 10 / (count - 1),
    x: from + (to - from) * index / (count - 1),
  }))
}

test('a moving face drives a real animated crop instead of a centre crop', () => {
  const faces = facePath(movingPoints(0.2, 0.8))
  const plan = planSubjectCropPath({ ...base, faces })
  assert.equal(plan.source, 'face')
  assert.match(plan.label, /MediaPipe/)
  assert.equal(plan.observations, 21)
  assert.ok(plan.keyframes.length >= 2)
  assert.ok(plan.keyframes[0].x < 0.25, `crop should start at the subject, got ${plan.keyframes[0].x}`)
  assert.ok(plan.keyframes[plan.keyframes.length - 1].x > 0.72, 'crop should finish with the moving subject')
  assert.equal(plan.keyframes[0].time, 0)
  assert.equal(plan.keyframes[plan.keyframes.length - 1].time, 10)

  const centred = buildCropFilter(width, height, '9:16', { x: 0.5, y: 0.5 })
  const tracked = buildAnimatedCropFilter(width, height, '9:16', plan.keyframes)
  assert.ok(centred && tracked)
  assert.match(centred, /crop=606:1080:656:/)
  assert.ok(tracked.includes('if(lt(t'), 'the exported filter must interpolate the track every frame')
  assert.ok(!tracked.includes('crop=606:1080:656:'), 'the exported filter must not be a static centre crop')
})

test('the planned crop keeps the detected box inside the source frame', () => {
  const faces = facePath([
    { time: 0, x: 0.1 }, { time: 2, x: 0.12 }, { time: 4, x: 0.1 },
    { time: 6, x: 0.9 }, { time: 8, x: 0.88 }, { time: 10, x: 0.9 },
  ])
  const plan = planSubjectCropPath({ ...base, faces })
  const halfWidth = 606 / (2 * width)
  for (const point of plan.keyframes) {
    assert.ok(point.x >= halfWidth - 0.001, `crop left edge left the frame at ${point.time}`)
    assert.ok(point.x <= 1 - halfWidth + 0.001, `crop right edge left the frame at ${point.time}`)
  }
  assert.ok(plan.keyframes[0].x < 0.25)
  assert.ok(plan.keyframes[plan.keyframes.length - 1].x > 0.75)
})

test('object tracks drive the crop when no face exists, and explicit modes are respected', () => {
  const objects = objectTrack(movingPoints(0.25, 0.75))
  const auto = planSubjectCropPath({ ...base, objects })
  assert.equal(auto.source, 'object')
  assert.match(auto.label, /YOLOS/)
  assert.ok(auto.keyframes[auto.keyframes.length - 1].x > auto.keyframes[0].x + 0.25)

  assert.equal(planSubjectCropPath({ ...base, objects, mode: 'face' }).source, 'none')
  assert.equal(planSubjectCropPath({ ...base, objects, mode: 'none' }).source, 'none')
  assert.equal(planSubjectCropPath({ ...base, objects: null, faces: null }).source, 'none')
  assert.equal(hasSubjectTrack(null, objects, 0, 10, 'auto'), true)
  assert.equal(hasSubjectTrack(null, objects, 0, 10, 'face'), false)
})

test('long jittery tracks stay bounded and compact for FFmpeg expressions', () => {
  const points = Array.from({ length: 240 }, (_, index) => ({
    time: index * 60 / 239,
    x: 0.3 + 0.4 * Math.sin(index / 20) + (index % 3) * 0.001,
  }))
  const plan = planSubjectCropPath({ ...base, end: 60, faces: facePath(points) })
  assert.ok(plan.keyframes.length <= 96, `too many crop keyframes: ${plan.keyframes.length}`)
  assert.ok(plan.keyframes.every(point => point.x >= 0 && point.x <= 1))
  const ids = plan.keyframes.map(point => point.time)
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b))
})

test('crop path sampling follows the interpolated subject between keyframes', () => {
  const path = [
    { time: 0, x: 0.2, y: 0.5 },
    { time: 2, x: 0.8, y: 0.5 },
  ]
  assert.deepEqual(sampleCropPath(path, 1), { x: 0.5, y: 0.5 })
  assert.deepEqual(sampleCropPath(path, -1), { x: 0.2, y: 0.5 })
  assert.deepEqual(sampleCropPath(path, 99), { x: 0.8, y: 0.5 })
  assert.deepEqual(sampleCropPath([], 1), { x: 0.5, y: 0.5 })
})

test('face and object smoothers follow steady motion without permanent lag', () => {
  const rawFaces = Array.from({ length: 20 }, (_, index) => ({
    time: index * 0.5, x: 0.2 + index * 0.025, y: 0.5, width: 0.12, height: 0.18, score: 0.9,
  }))
  const faces = smoothFaceTrack(rawFaces)
  const lastFace = faces[faces.length - 1]
  assert.ok(Math.abs(lastFace.x - rawFaces[rawFaces.length - 1].x) < 0.02,
    `smoothed face lagged the real subject: ${lastFace.x} vs ${rawFaces[rawFaces.length - 1].x}`)

  const smoothedObjects = smoothObjectTrack({
    id: 1, label: 'person', hits: 20, lastSeen: 9.5,
    points: rawFaces.map(point => ({ ...point, label: 'person', x: point.x - 0.06, y: 0.32 })),
  })
  const lastObject = smoothedObjects.points[smoothedObjects.points.length - 1]
  const trueCenter = rawFaces[rawFaces.length - 1].x
  assert.ok(Math.abs(lastObject.x + lastObject.width / 2 - trueCenter) < 0.03,
    `smoothed object lagged the real subject: ${lastObject.x + lastObject.width / 2} vs ${trueCenter}`)
})

test('the first-screen export reports the real tracking source and chooses animated crop', () => {
  const faces = facePath(movingPoints(0.22, 0.78))
  const upload = { start: base.start, end: base.end, aspectRatio: base.aspectRatio, videoWidth: width, videoHeight: height }
  const plan = buildUploadClipPlan({ ...upload, faces, inputName: 'in.mp4', outputName: 'out.mp4' })
  assert.equal(plan.trackingSource, 'face')
  assert.match(plan.trackingLabel, /MediaPipe/)
  assert.match(plan.composition, /MediaPipe face tracking/)
  assert.match(plan.videoFilter, /if\(lt\(t/)

  const centre = buildUploadClipPlan({ ...upload, faces, trackingMode: 'none' })
  assert.equal(centre.trackingSource, 'none')
  assert.equal(centre.trackingLabel, 'Centred crop')
  assert.match(centre.videoFilter, /crop=606:1080:\d+:\d+/)
  assert.ok(!centre.videoFilter.includes('if(lt(t'))
})
