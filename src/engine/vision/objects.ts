import type { InferenceBackend } from '../ai/device'
import { waitForMediaEvent } from '../video/mediaEvents'
import { requestObjectDetection } from './visualWorkerClient'

export type ObjectBox = {
  x: number
  y: number
  width: number
  height: number
  score: number
  label: string
}
export type ObjectSample = { time: number; objects: ObjectBox[] }
export type ObjectTrack = {
  id: number
  label: string
  points: Array<ObjectBox & { time: number }>
  hits: number
  lastSeen: number
}
export type ObjectAnalysis = {
  samples: ObjectSample[]
  tracks: ObjectTrack[]
  analyzedFrames: number
  detectedObjects: number
  dominantObjects: string[]
  device: 'webgpu' | 'wasm'
  note: string
}


const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function intersectionOverUnion(a: ObjectBox, b: ObjectBox) {
  const left = Math.max(a.x, b.x)
  const top = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top)
  const union = a.width * a.height + b.width * b.height - intersection
  return union > 0 ? intersection / union : 0
}

function centerDistance(a: ObjectBox, b: ObjectBox) {
  return Math.hypot((a.x + a.width / 2) - (b.x + b.width / 2), (a.y + a.height / 2) - (b.y + b.height / 2))
}

/** Two-stage ByteTrack-style association: high-confidence matches first, then low-confidence detections recover existing tracks. */
function associateDetections(samples: ObjectSample[], interval: number): ObjectTrack[] {
  const tracks: ObjectTrack[] = []
  let nextId = 1
  for (const sample of samples) {
    const active = tracks.filter(track => sample.time - track.lastSeen <= interval * 2.5)
    const high = sample.objects.filter(object => object.score >= 0.45)
    const low = sample.objects.filter(object => object.score >= 0.22 && object.score < 0.45)
    const unmatchedHigh = new Set(high.map((_, index) => index))
    const unmatchedTracks = new Set(active.map(track => track.id))

    const match = (detections: ObjectBox[], allowNewTracks: boolean) => {
      const pairs: Array<{ track: ObjectTrack; detection: ObjectBox; cost: number; index: number }> = []
      for (const track of active) {
        if (!unmatchedTracks.has(track.id)) continue
        const previous = track.points[track.points.length - 1]
        detections.forEach((detection, index) => {
          if (allowNewTracks && !unmatchedHigh.has(index)) return
          if (detection.label !== track.label) return
          const iou = intersectionOverUnion(previous, detection)
          const distance = centerDistance(previous, detection)
          if (iou < 0.03 && distance > 0.18) return
          const cost = (1 - iou) * 0.72 + distance * 0.28
          pairs.push({ track, detection, cost, index })
        })
      }
      pairs.sort((a, b) => a.cost - b.cost)
      const usedDetections = new Set<number>()
      for (const pair of pairs) {
        if (!unmatchedTracks.has(pair.track.id) || usedDetections.has(pair.index)) continue
        pair.track.points.push({ ...pair.detection, time: sample.time })
        pair.track.hits += 1
        pair.track.lastSeen = sample.time
        unmatchedTracks.delete(pair.track.id)
        usedDetections.add(pair.index)
        if (allowNewTracks) unmatchedHigh.delete(pair.index)
      }
      return usedDetections
    }

    match(high, true)
    // Low-confidence detections can extend a confirmed trajectory but cannot create a new one.
    match(low, false)

    for (const index of unmatchedHigh) {
      const detection = high[index]
      tracks.push({ id: nextId++, label: detection.label, points: [{ ...detection, time: sample.time }], hits: 1, lastSeen: sample.time })
    }
  }
  return tracks.filter(track => track.hits >= 2).sort((a, b) => b.hits - a.hits)
}

/** Alpha-beta tracking: follows constant motion without the permanent lag of delta-only smoothing. */
export function smoothObjectTrack(track: ObjectTrack): ObjectTrack {
  const points: ObjectTrack['points'] = []
  let velocityX = 0
  let velocityY = 0
  for (const point of track.points) {
    const previous = points[points.length - 1]
    if (!previous) { points.push(point); continue }
    const dt = Math.max(0.02, point.time - previous.time)
    const previousCenterX = previous.x + previous.width / 2
    const previousCenterY = previous.y + previous.height / 2
    const predictedX = previousCenterX + velocityX * dt
    const predictedY = previousCenterY + velocityY * dt
    const residualX = (point.x + point.width / 2) - predictedX
    const residualY = (point.y + point.height / 2) - predictedY
    const residual = Math.hypot(residualX, residualY)
    const alpha = residual > 0.08 ? 0.85 : 0.62
    const beta = residual > 0.08 ? 0.4 : 0.18
    let nextVelocityX = velocityX + beta * residualX / dt
    let nextVelocityY = velocityY + beta * residualY / dt
    const speed = Math.hypot(nextVelocityX, nextVelocityY)
    if (speed > 1.4) {
      nextVelocityX *= 1.4 / speed
      nextVelocityY *= 1.4 / speed
    }
    velocityX = nextVelocityX
    velocityY = nextVelocityY
    const centerX = clamp(predictedX + alpha * residualX, 0, 1)
    const centerY = clamp(predictedY + alpha * residualY, 0, 1)
    points.push({
      ...point,
      x: clamp(centerX - point.width / 2, 0, Math.max(0, 1 - point.width)),
      y: clamp(centerY - point.height / 2, 0, Math.max(0, 1 - point.height)),
    })
  }
  return { ...track, points }
}

function seekTo(video: HTMLVideoElement, time: number, signal?: AbortSignal) {
  const settled = waitForMediaEvent(video, 'seeked', { signal, label: 'Object detection frame seek' })
  video.currentTime = time
  return settled
}

export async function analyzeObjectsInVideo(
  file: File,
  options: {
    sampleEverySeconds?: number
    maxFrames?: number
    onProgress?: (message: string) => void
    signal?: AbortSignal
    device?: InferenceBackend | 'auto'
  } = {},
): Promise<ObjectAnalysis> {
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.preload = 'auto'
  video.muted = true
  video.playsInline = true
  video.src = url
  try {
    await waitForMediaEvent(video, 'loadedmetadata', { signal: options.signal, label: 'Object detection video metadata' })
    if (!video.videoWidth || !video.videoHeight || !Number.isFinite(video.duration)) {
      throw new Error('The uploaded video has no readable visual stream.')
    }
    const maxFrames = Math.max(1, options.maxFrames ?? 72)
    const interval = Math.max(options.sampleEverySeconds ?? 1, video.duration / maxFrames)
    const frameCount = Math.min(maxFrames, Math.max(1, Math.ceil(video.duration / interval)))
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight))
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas is unavailable for object detection.')

    let device: 'webgpu' | 'wasm' = 'wasm'
    const samples: ObjectSample[] = []

    for (let index = 0; index < frameCount; index += 1) {
      if (options.signal?.aborted) throw new Error('Object detection cancelled.')
      const time = Math.min(Math.max(0, video.duration - 0.06), index * interval + Math.min(0.2, interval * 0.15))
      if (index === 0 && video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        await waitForMediaEvent(video, 'loadeddata', { signal: options.signal, label: 'First object detection frame' })
      }
      if (Math.abs(video.currentTime - time) > 0.01) await seekTo(video, time, options.signal)
      context.drawImage(video, 0, 0, canvas.width, canvas.height)
      const image = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not encode a frame for YOLO.')), 'image/jpeg', 0.78)
      })
      options.onProgress?.(`YOLO object detection · frame ${index + 1}/${frameCount}`)
      const result = await requestObjectDetection<{
        device: 'webgpu' | 'wasm'
        detections: Array<{ label: string; score: number; box: { xmin: number; ymin: number; xmax: number; ymax: number } }>
      }>({ type: 'detect-objects', id: index, time, image }, {
        device: options.device,
        signal: options.signal,
        onProgress: options.onProgress,
      })
      device = result.device
      const objects = result.detections.map(detection => {
        const box = detection.box
        return {
          x: clamp(box.xmin / canvas.width, 0, 1),
          y: clamp(box.ymin / canvas.height, 0, 1),
          width: clamp((box.xmax - box.xmin) / canvas.width, 0, 1),
          height: clamp((box.ymax - box.ymin) / canvas.height, 0, 1),
          score: detection.score,
          label: detection.label,
        }
      }).filter(object => object.width > 0.005 && object.height > 0.005)
      samples.push({ time, objects })
      options.onProgress?.(`YOLO detected ${objects.length} objects · frame ${index + 1}/${frameCount}`)
    }

    const tracks = associateDetections(samples, interval).map(smoothObjectTrack)
    const counts = new Map<string, number>()
    for (const track of tracks) counts.set(track.label, (counts.get(track.label) ?? 0) + track.hits)
    const dominantObjects = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([label]) => label)
    return {
      samples,
      tracks,
      analyzedFrames: samples.length,
      detectedObjects: samples.reduce((sum, sample) => sum + sample.objects.length, 0),
      dominantObjects,
      device,
      note: 'YOLOS-Tiny is a Vision Transformer detector, not a YOLO-family model. Tracks use two-stage high/low-confidence IoU association inspired by ByteTrack; this is not the official ByteTrack implementation. Classes are limited to the model COCO vocabulary.',
    }
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

export function getObjectTrackingPath(analysis: ObjectAnalysis | null, start: number, end: number) {
  if (!analysis) return [] as Array<{ time: number; x: number; y: number }>
  const candidates = analysis.tracks
    .map(track => {
      const points = track.points.filter(point => point.time >= start && point.time <= end)
      const priorities: Record<string, number> = {
        person: 2.7, car: 2.8, motorcycle: 2.6, bicycle: 2.2, bus: 2.4,
        truck: 2.4, train: 2.2, boat: 2.0, 'sports ball': 2.5, skateboard: 2.2,
      }
      const priority = priorities[track.label] ?? 1
      const averageArea = points.length ? points.reduce((sum, point) => sum + point.width * point.height, 0) / points.length : 0
      const first = points[0]
      const last = points[points.length - 1]
      const movement = first && last
        ? Math.hypot((last.x + last.width / 2) - (first.x + first.width / 2), (last.y + last.height / 2) - (first.y + first.height / 2))
        : 0
      // Favor persistent, prominent, moving subjects (e.g. a vehicle in gameplay)
      // rather than automatically following whichever person detector sees first.
      const weight = points.length * priority * (1 + Math.min(averageArea, 0.6)) * (1 + Math.min(movement, 0.4))
      return { track, points, weight }
    })
    .filter(item => item.points.length >= 2)
    .sort((a, b) => b.weight - a.weight)
  const selected = candidates[0]
  if (!selected) return [] as Array<{ time: number; x: number; y: number }>
  const points = selected.points.map(point => ({ time: point.time, x: point.x + point.width / 2, y: point.y + point.height / 2 }))
  const first = points[0]
  const last = points[points.length - 1]
  return [
    ...(first.time > start ? [{ ...first, time: start }] : []),
    ...points,
    ...(last.time < end ? [{ ...last, time: end }] : []),
  ]
}
