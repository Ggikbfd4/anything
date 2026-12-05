/**
 * Real subject-following crop planning.
 *
 * Face detections (MediaPipe) and object detections (Transformers.js/YOLOS) are
 * sampled over time, associated into tracks by the vision modules, then turned
 * into a *bounded crop path*: every planned window keeps the chosen subject
 * inside the frame when its box is smaller than the crop, follows its movement
 * with a short predictive lead, and avoids detector jitter. Nothing here is
 * invented: with no readable detections the planner returns no keyframes and
 * the caller uses an explicitly labelled centre crop.
 */
import type { FaceAnalysis } from '../vision/detection'
import type { ObjectAnalysis } from '../vision/objects'
import { getCropGeometry } from './cropping'
import type { ClipAspectRatio, CropKeyframe } from './cropping'

export type TrackingMode = 'auto' | 'face' | 'object' | 'none'

type Observation = {
  time: number
  x: number
  y: number
  width: number
  height: number
  score: number
  source: 'face' | 'object'
  trackId: number
  label: string
}

export type SubjectCropPlan = {
  /** Clip-local keyframes for the animated crop filter; empty means centre crop. */
  keyframes: CropKeyframe[]
  source: 'face' | 'object' | 'none'
  /** Honest, user-visible description of what actually drove the camera. */
  label: string
  /** Number of real detections that contributed to the path. */
  observations: number
  /** 0–1 coverage of the clip, useful for UI and diagnostics. */
  coverage: number
}

export type PlanSubjectCropOptions = {
  start: number
  end: number
  sourceWidth: number
  sourceHeight: number
  aspectRatio: ClipAspectRatio
  faces?: FaceAnalysis | null
  objects?: ObjectAnalysis | null
  mode?: TrackingMode
  /** Absolute source times of observed hard cuts, if scene analysis is available. */
  sceneCuts?: number[]
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const OBJECT_PRIORITY: Record<string, number> = {
  person: 0.16, car: 0.14, motorcycle: 0.12, bicycle: 0.1, bus: 0.1,
  truck: 0.1, train: 0.09, 'sports ball': 0.12, dog: 0.08, cat: 0.08,
}

function faceTracks(faces: FaceAnalysis | null | undefined, start: number, end: number): Observation[][] {
  if (!faces) return []
  const tracks: Observation[][] = []
  for (const track of faces.faceTracks ?? []) {
    const points = track.points.filter(point => point.time >= start && point.time <= end)
    if (points.length < 2) continue
    tracks.push(points.map(point => ({
      time: point.time,
      x: point.x,
      y: point.y,
      width: point.width,
      height: point.height,
      score: point.score,
      source: 'face' as const,
      trackId: track.id,
      label: 'face',
    })))
  }
  // Some analyses only expose the dominant track (and tests supply exactly that).
  if (!tracks.length && (faces.trackingPath ?? []).length >= 2) {
    const points = faces.trackingPath.filter(point => point.time >= start && point.time <= end)
    if (points.length >= 2) {
      tracks.push(points.map(point => ({
        time: point.time,
        x: point.x,
        y: point.y,
        width: 0.12,
        height: 0.18,
        score: 0.8,
        source: 'face' as const,
        trackId: 0,
        label: 'face',
      })))
    }
  }
  return tracks
}

function objectTracks(objects: ObjectAnalysis | null | undefined, start: number, end: number): Observation[][] {
  if (!objects) return []
  return (objects.tracks ?? []).flatMap(track => {
    const points = track.points.filter(point => point.time >= start && point.time <= end)
    if (points.length < 2) return []
    return [points.map(point => ({
      time: point.time,
      x: clamp(point.x + point.width / 2, 0, 1),
      y: clamp(point.y + point.height / 2, 0, 1),
      width: point.width,
      height: point.height,
      score: point.score,
      source: 'object' as const,
      trackId: track.id,
      label: track.label,
    }))]
  })
}

/** True when a real, time-distributed track exists for this clip. */
export function hasSubjectTrack(
  faces: FaceAnalysis | null | undefined,
  objects: ObjectAnalysis | null | undefined,
  start: number,
  end: number,
  mode: TrackingMode = 'auto',
): boolean {
  if (mode === 'none') return false
  if (mode !== 'object' && faceTracks(faces, start, end).length) return true
  if (mode !== 'face') return objectTracks(objects, start, end).length > 0
  return false
}

/**
 * Pick the strongest observation per 0.25 s bucket. Faces win ties, and an
 * existing track gets a continuity bonus so the crop does not jump between
 * people or objects that overlap in the same frame.
 */
function selectObservations(tracks: Observation[][]): Observation[] {
  const buckets = new Map<number, Observation[]>()
  let previous: Observation | null = null
  for (const track of tracks) {
    for (const observation of track) {
      const key = Math.round(observation.time / 0.25)
      const bucket = buckets.get(key) ?? []
      bucket.push(observation)
      buckets.set(key, bucket)
    }
  }
  const selected: Observation[] = []
  for (const key of [...buckets.keys()].sort((a, b) => a - b)) {
    const options = (buckets.get(key) ?? []).slice().sort((a, b) => a.time - b.time)
    let best = options[0]
    let bestScore = -Infinity
    for (const option of options) {
      const area = Math.min(0.6, option.width * option.height)
      const base = option.source === 'face' ? 0.55 : 0.37 + (OBJECT_PRIORITY[option.label] ?? 0)
      const continuity = previous && option.trackId === previous.trackId
        && option.source === previous.source && option.time - previous.time <= 1.6 ? 0.22 : 0
      const score = base + option.score * 0.22 + area * 0.9 + continuity
      if (score > bestScore) { bestScore = score; best = option }
    }
    selected.push(best)
    previous = best
  }
  return selected
}

type Point = { x: number; y: number; time: number }

/** Ramer–Douglas–Peucker simplification keeps long straight pans compact. */
function simplifyPath(points: Point[], tolerance: number): Point[] {
  if (points.length <= 2) return points
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const stack: Array<[number, number]> = [[0, points.length - 1]]
  while (stack.length) {
    const [first, last] = stack.pop()!
    if (last <= first + 1) continue
    const a = points[first]
    const b = points[last]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const lengthSquared = dx * dx + dy * dy
    let farthest = -1
    let distance = tolerance
    for (let index = first + 1; index < last; index += 1) {
      const point = points[index]
      const t = lengthSquared > 0 ? clamp(((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared, 0, 1) : 0
      const deviation = Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy)
      if (deviation > distance) { distance = deviation; farthest = index }
    }
    if (farthest >= 0) {
      keep[farthest] = 1
      stack.push([first, farthest], [farthest, last])
    }
  }
  return points.filter((_, index) => keep[index] === 1)
}

function moveToward(from: Point, to: Point, maxStep: number): Point {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const distance = Math.hypot(dx, dy)
  if (distance <= maxStep || distance === 0) return { ...to }
  const ratio = maxStep / distance
  return { x: from.x + dx * ratio, y: from.y + dy * ratio, time: to.time }
}

/** Interpolate a planned crop path at a clip-local time, for previews and QA. */
export function sampleCropPath(keyframes: CropKeyframe[], time: number): { x: number; y: number } {
  if (!keyframes.length) return { x: 0.5, y: 0.5 }
  if (time <= keyframes[0].time) return { x: keyframes[0].x, y: keyframes[0].y }
  const last = keyframes[keyframes.length - 1]
  if (time >= last.time) return { x: last.x, y: last.y }
  for (let index = 1; index < keyframes.length; index += 1) {
    const b = keyframes[index]
    if (time > b.time) continue
    const a = keyframes[index - 1]
    const span = Math.max(0.001, b.time - a.time)
    const ratio = Math.min(1, Math.max(0, (time - a.time) / span))
    return { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio }
  }
  return { x: last.x, y: last.y }
}

export function planSubjectCropPath(options: PlanSubjectCropOptions): SubjectCropPlan {
  const duration = options.end - options.start
  const empty: SubjectCropPlan = { keyframes: [], source: 'none', label: 'Centred crop', observations: 0, coverage: 0 }
  if (!Number.isFinite(duration) || duration <= 0) return empty
  if (options.mode === 'none') return empty
  const geometry = getCropGeometry(options.sourceWidth, options.sourceHeight, options.aspectRatio)
  if (!geometry || !geometry.maxX && !geometry.maxY) return empty

  const faces = options.mode === 'object' ? [] : faceTracks(options.faces, options.start, options.end)
  const objects = options.mode === 'face' ? [] : objectTracks(options.objects, options.start, options.end)
  const observations = selectObservations([...faces, ...objects])
  if (observations.length < 2) return empty

  const halfWidth = geometry.cropWidth / (2 * Math.max(1, options.sourceWidth))
  const halfHeight = geometry.cropHeight / (2 * Math.max(1, options.sourceHeight))
  const marginX = Math.min(0.035, halfWidth * 0.2)
  const marginY = Math.min(0.035, halfHeight * 0.2)
  const normalSpeed = 0.62       // normalized frame widths per second during normal movement
  const emergencySpeed = 1.8     // used only when a subject is about to leave the frame
  const leadSeconds = 0.22
  const cuts = (options.sceneCuts ?? []).slice().sort((a, b) => a - b)

  let previous = observations[0]
  let center: Point = {
    x: clamp(previous.x, halfWidth, Math.max(halfWidth, 1 - halfWidth)),
    y: clamp(previous.y, halfHeight, Math.max(halfHeight, 1 - halfHeight)),
    time: options.start,
  }
  const points: Point[] = [{ ...center }]
  let velocityX = 0
  let velocityY = 0

  for (const observation of observations.slice(1)) {
    const dt = Math.max(0.02, observation.time - previous.time)
    const rawVx = (observation.x - previous.x) / dt
    const rawVy = (observation.y - previous.y) / dt
    velocityX = velocityX * 0.45 + rawVx * 0.55
    velocityY = velocityY * 0.45 + rawVy * 0.55
    const predictedX = clamp(observation.x + velocityX * leadSeconds, 0, 1)
    const predictedY = clamp(observation.y + velocityY * leadSeconds, 0, 1)

    // The crop may only move inside the frame. These bounds keep the detected
    // box visible (with a small margin) even when the subject is off-centre.
    const predictedLeft = clamp(observation.x - observation.width / 2 + velocityX * leadSeconds, 0, 1)
    const predictedRight = clamp(observation.x + observation.width / 2 + velocityX * leadSeconds, 0, 1)
    const predictedTop = clamp(observation.y - observation.height / 2 + velocityY * leadSeconds, 0, 1)
    const predictedBottom = clamp(observation.y + observation.height / 2 + velocityY * leadSeconds, 0, 1)
    const minX = Math.max(halfWidth, predictedRight - halfWidth - marginX)
    const maxX = Math.min(1 - halfWidth, predictedLeft + halfWidth + marginX)
    const minY = Math.max(halfHeight, predictedBottom - halfHeight - marginY)
    const maxY = Math.min(1 - halfHeight, predictedTop + halfHeight + marginY)

    const isCut = cuts.some(cut => Math.abs(cut - observation.time) <= 0.2)
    const deltaX = predictedX - center.x
    const deltaY = predictedY - center.y
    const alpha = isCut ? 1 : Math.hypot(deltaX, deltaY) > 0.1 ? 0.82 : 0.6
    const smoothed: Point = {
      x: center.x + deltaX * alpha,
      y: center.y + deltaY * alpha,
      time: observation.time,
    }
    const target: Point = {
      x: minX <= maxX ? clamp(smoothed.x, minX, maxX) : clamp(predictedX, halfWidth, 1 - halfWidth),
      y: minY <= maxY ? clamp(smoothed.y, minY, maxY) : clamp(predictedY, halfHeight, 1 - halfHeight),
      time: observation.time,
    }
    const limited = isCut ? target : moveToward(center, target, normalSpeed * dt)
    const escaped = limited.x < minX - 0.001 || limited.x > maxX + 0.001
      || limited.y < minY - 0.001 || limited.y > maxY + 0.001
    center = escaped && minX <= maxX && minY <= maxY
      ? moveToward(center, target, emergencySpeed * dt)
      : limited
    points.push({ ...center })
    previous = observation
  }

  const first: Point = { ...points[0], time: options.start }
  const last: Point = { ...points[points.length - 1], time: options.end }
  const timeline = [first, ...points.slice(1, -1), last]
  const simplified = simplifyPath(timeline, 0.004)
  const maxPoints = 96
  const stride = Math.max(1, Math.ceil(simplified.length / maxPoints))
  const sampled = simplified.filter((_, index) => index % stride === 0 || index === simplified.length - 1)
  const keyframes: CropKeyframe[] = sampled.map(point => ({
    time: Number(Math.max(0, point.time - options.start).toFixed(3)),
    x: Number(clamp(point.x, 0, 1).toFixed(4)),
    y: Number(clamp(point.y, 0, 1).toFixed(4)),
  }))
  if (keyframes[0]?.time !== 0) keyframes.unshift({ time: 0, x: keyframes[0]?.x ?? 0.5, y: keyframes[0]?.y ?? 0.5 })
  if (keyframes[keyframes.length - 1]?.time !== Number(duration.toFixed(3))) {
    keyframes.push({ ...keyframes[keyframes.length - 1], time: Number(duration.toFixed(3)) })
  }

  const usingFaces = observations.some(observation => observation.source === 'face')
  const usingObjects = observations.some(observation => observation.source === 'object')
  const label = usingFaces && usingObjects
    ? 'MediaPipe face + YOLOS object tracking'
    : usingFaces ? 'MediaPipe face tracking' : 'YOLOS object tracking'
  return {
    keyframes,
    source: usingFaces ? 'face' : 'object',
    label,
    observations: observations.length,
    coverage: Math.min(1, observations.length / Math.max(1, duration / 0.5)),
  }
}
