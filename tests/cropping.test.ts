import assert from 'node:assert/strict'
import test from 'node:test'
import { buildAnimatedCropFilter, buildCropFilter, buildFitFilter } from '../src/engine/clips/cropping'

test('static vertical crop is even-dimensioned and clamped to the source', () => {
  const centered = buildCropFilter(1920, 1080, '9:16', { x: 0.5, y: 0.5 })
  assert.ok(centered)
  assert.match(centered, /^crop=\d+:\d+:\d+:\d+,scale=1080:1920:flags=lanczos,setsar=1$/)
  const dimensions = centered.match(/crop=(\d+):(\d+)/)
  assert.ok(dimensions)
  assert.equal(Number(dimensions[1]) % 2, 0)
  assert.equal(Number(dimensions[2]) % 2, 0)

  const left = buildCropFilter(1920, 1080, '9:16', { x: 0, y: 0 })
  const right = buildCropFilter(1920, 1080, '9:16', { x: 1, y: 1 })
  assert.ok(left && right)
  assert.ok(Number(left.match(/crop=\d+:\d+:(\d+):\d+/)?.[1]) <= 2)
  assert.ok(Number(right.match(/crop=\d+:\d+:(\d+):\d+/)?.[1]) > 1000)
  assert.equal(buildCropFilter(1920, 1080, 'original'), null)
})

test('static crop offsets never become negative for edge-centred subjects', () => {
  for (const aspect of ['9:16', '16:9', '4:5', '1:1'] as const) {
    for (const center of [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: -0.5, y: 1.5 }]) {
      const filter = buildCropFilter(1920, 1080, aspect, center)
      assert.ok(filter)
      const offsets = filter.match(/crop=\d+:\d+:(-?\d+):(-?\d+)/)
      assert.ok(offsets)
      assert.ok(Number(offsets[1]) >= 0, `${aspect} x offset was negative`)
      assert.ok(Number(offsets[2]) >= 0, `${aspect} y offset was negative`)
    }
  }
})

test('animated crop interpolates keyframes with escaped FFmpeg expressions', () => {
  const filter = buildAnimatedCropFilter(1920, 1080, '9:16', [
    { time: 0, x: 0.25, y: 0.5 },
    { time: 2, x: 0.75, y: 0.5 },
  ])

  assert.ok(filter)
  assert.match(filter, /if\(lt\(t\\,2\.000\)\\,/)
  assert.match(filter, /max\(0\\,min\(/)
  assert.match(filter, /scale=1080:1920:flags=lanczos/)
})

test('fit mode keeps one frame: no split, stack, overlay or duplicated streams', () => {
  const fit = buildFitFilter(1920, 1080, '9:16')
  assert.ok(fit)
  assert.match(fit, /^scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920/)
  assert.ok(!fit.includes('split') && !fit.includes('vstack') && !fit.includes('overlay'))
  assert.equal(buildFitFilter(1920, 1080, 'original'), null)
})
