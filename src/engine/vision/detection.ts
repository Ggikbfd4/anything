import { waitForMediaEvent } from '../video/mediaEvents'

export type FaceDetection = { x: number; y: number; width: number; height: number; score: number }
export type FaceSample = { time: number; faces: FaceDetection[] }
export type FaceTrack = { id: number; points: Array<FaceDetection & { time: number }> }

export type FaceAnalysis = {
  samples: FaceSample[]
  faceSamples: number
  dominantCenter: { x: number; y: number } | null
  trackingPath: Array<{ time: number; x: number; y: number }>
  faceTracks: FaceTrack[]
  twoPersonSamples: number
  note: string
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/**
 * Constant-velocity (alpha-beta) smoothing of one face trajectory.
 *
 * Smoothing only the per-sample delta makes a moving subject fall further
 * behind forever (a 0.32 gain tracks 32% of its speed). Predicting position
 * from an estimated velocity first removes that systematic lag, while the
 * residual gain still rejects detector jitter.
 */
export function smoothFaceTrack(points: FaceTrack['points']) {
  const result: FaceTrack['points'] = []
  let velocityX = 0
  let velocityY = 0
  for (const point of points) {
    const previous = result[result.length - 1]
    if (!previous) {
      result.push(point)
      continue
    }
    const dt = Math.max(0.02, point.time - previous.time)
    const predictedX = previous.x + velocityX * dt
    const predictedY = previous.y + velocityY * dt
    const residualX = point.x - predictedX
    const residualY = point.y - predictedY
    const residual = Math.hypot(residualX, residualY)
    const alpha = residual > 0.08 ? 0.85 : 0.62
    const beta = residual > 0.08 ? 0.4 : 0.18
    let nextVelocityX = velocityX + beta * residualX / dt
    let nextVelocityY = velocityY + beta * residualY / dt
    const speed = Math.hypot(nextVelocityX, nextVelocityY)
    const maxSpeed = 1.4
    if (speed > maxSpeed) {
      nextVelocityX *= maxSpeed / speed
      nextVelocityY *= maxSpeed / speed
    }
    velocityX = nextVelocityX
    velocityY = nextVelocityY
    result.push({
      ...point,
      x: clamp(predictedX + alpha * residualX, 0, 1),
      y: clamp(predictedY + alpha * residualY, 0, 1),
    })
  }
  return result
}

export async function detectFacesInVideo(
  file: File,
  options: { sampleEverySeconds?: number; onProgress?: (message: string) => void; signal?: AbortSignal } = {},
): Promise<FaceAnalysis> {
  const { FaceDetector, FilesetResolver } = await import('@mediapipe/tasks-vision')
  options.onProgress?.('Loading visual AI model (face detection)...')
  const vision = await FilesetResolver.forVisionTasks(
    'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm',
  )
  const detector = await FaceDetector.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
      delegate: 'GPU',
    },
    runningMode: 'VIDEO',
    minDetectionConfidence: 0.5,
  }).catch(() => FaceDetector.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
      delegate: 'CPU',
    },
    runningMode: 'VIDEO',
    minDetectionConfidence: 0.5,
  }))

  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.muted = true
  video.preload = 'auto'
  video.src = url
  video.playsInline = true

  try {
    await waitForMediaEvent(video, 'loadedmetadata', { signal: options.signal, label: 'Face detection video metadata' })
    const duration = video.duration
    // A denser analysis cadence gives the tracker enough context without running detection on every frame.
    const interval = Math.max(0.35, options.sampleEverySeconds ?? 0.5)
    const canvas = document.createElement('canvas')
    canvas.width = Math.min(960, video.videoWidth)
    canvas.height = Math.round(canvas.width * video.videoHeight / Math.max(1, video.videoWidth))
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('Canvas is unavailable for visual analysis.')

    const samples: FaceSample[] = []
    const frameCount = Math.max(1, Math.ceil(duration / interval))
    for (let index = 0; index < frameCount; index += 1) {
      if (options.signal?.aborted) throw new Error('Face detection cancelled.')
      const time = Math.min(duration - 0.05, index * interval)
      if (time < 0) break
      if (index === 0 && video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        await waitForMediaEvent(video, 'loadeddata', { signal: options.signal, label: 'First face detection frame' })
      } else if (Math.abs(video.currentTime - time) > 0.01) {
        const settled = waitForMediaEvent(video, 'seeked', { signal: options.signal, label: 'Face detection frame seek' })
        video.currentTime = time
        await settled
      }
      context.drawImage(video, 0, 0, canvas.width, canvas.height)
      const result = detector.detectForVideo(canvas, Math.round(time * 1000))
      const faces = (result.detections ?? []).map((detection: any): FaceDetection => {
        const box = detection.boundingBox
        return {
          x: (box.originX + box.width / 2) / canvas.width,
          y: (box.originY + box.height / 2) / canvas.height,
          width: box.width / canvas.width,
          height: box.height / canvas.height,
          score: detection.categories?.[0]?.score ?? 0,
        }
      }).filter(face => face.score >= 0.5)
      samples.push({ time, faces })
      options.onProgress?.(`Visual AI analysis: ${Math.min(100, Math.round(((index + 1) / frameCount) * 100))}%`)
    }

    // Multi-object association: keep up to four independent face tracks and match detections
    // to the nearest recent track instead of switching to whichever face is largest per frame.
    const tracks: FaceTrack[] = []
    const lastSeen = new Map<number, number>()
    let nextTrackId = 1
    for (const sample of samples) {
      const activeTracks = tracks.filter(track => sample.time - (lastSeen.get(track.id) ?? -Infinity) <= interval * 2.6)
      const unmatched = new Set(sample.faces.map((_, index) => index))
      const assignments: Array<{ track: FaceTrack; faceIndex: number }> = []
      for (const track of activeTracks) {
        const previous = track.points[track.points.length - 1]
        let bestIndex = -1
        let bestCost = Infinity
        for (const faceIndex of unmatched) {
          const face = sample.faces[faceIndex]
          const distance = Math.hypot(face.x - previous.x, face.y - previous.y)
          const sizePenalty = Math.abs(Math.log(Math.max(0.01, face.width) / Math.max(0.01, previous.width))) * 0.035
          const cost = distance + sizePenalty
          if (cost < bestCost) { bestCost = cost; bestIndex = faceIndex }
        }
        if (bestIndex >= 0 && bestCost < 0.24) {
          assignments.push({ track, faceIndex: bestIndex })
          unmatched.delete(bestIndex)
        }
      }
      for (const assignment of assignments) {
        const face = sample.faces[assignment.faceIndex]
        assignment.track.points.push({ ...face, time: sample.time })
        lastSeen.set(assignment.track.id, sample.time)
      }
      for (const faceIndex of unmatched) {
        const face = sample.faces[faceIndex]
        const track: FaceTrack = { id: nextTrackId++, points: [{ ...face, time: sample.time }] }
        tracks.push(track)
        lastSeen.set(track.id, sample.time)
      }
    }

    const stableTracks = tracks
      .filter(track => track.points.length >= 2)
      .map(track => ({ ...track, points: smoothFaceTrack(track.points) }))
      .sort((a, b) => b.points.length - a.points.length)
    const primaryTrack = stableTracks[0]
    const facePoints = primaryTrack?.points.map(point => ({ time: point.time, x: point.x, y: point.y })) ?? []
    const dominantCenter = facePoints.length
      ? {
          x: facePoints.reduce((sum, point) => sum + point.x, 0) / facePoints.length,
          y: facePoints.reduce((sum, point) => sum + point.y, 0) / facePoints.length,
        }
      : null
    const twoPersonSamples = samples.filter(sample => {
      const active = stableTracks.filter(track => track.points.some(point => Math.abs(point.time - sample.time) < interval * 0.25))
      return active.length >= 2
    }).length

    return {
      samples,
      faceSamples: samples.filter(sample => sample.faces.length > 0).length,
      dominantCenter,
      trackingPath: facePoints,
      faceTracks: stableTracks,
      twoPersonSamples,
      note: 'MediaPipe visual AI detects multiple faces and tracks them independently with temporal association and motion smoothing. Tracks can guide a single animated crop, but never create a split-screen. It does not identify people or infer who is speaking.',
    }
  } finally {
    detector.close()
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}
