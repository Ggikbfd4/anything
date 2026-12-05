/**
 * Scene and motion analysis from real decoded video frames.
 *
 * Frames are sampled (never every frame), downscaled, and compared with the
 * previous sample. Motion intensity comes from measured pixel differences, a
 * luminance-histogram delta detects hard cuts, and a small block search estimates
 * global camera drift. This is signal analysis, not semantic action recognition.
 */

export type MotionSample = {
  time: number
  /** Mean absolute luminance change since the previous sample, 0..1. */
  intensity: number
  /** Histogram delta, 0..1. High on hard cuts. */
  histogramDelta: number
  /** Estimated global frame shift in source pixels. */
  cameraDx: number
  cameraDy: number
  /** True when this sample was classified as a scene cut. */
  sceneCut: boolean
}

export type SceneBoundary = { start: number; end: number; score: number }

export type SceneAnalysis = {
  samples: MotionSample[]
  scenes: SceneBoundary[]
  averageMotion: number
  peakMotion: number
  analyzedFrames: number
  interval: number
  note: string
}

import { waitForMediaEvent } from './mediaEvents'

type Frame = { gray: Uint8Array; histogram: Float32Array }

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function seekTo(video: HTMLVideoElement, time: number, signal?: AbortSignal) {
  const settled = waitForMediaEvent(video, 'seeked', { signal, label: 'Scene analysis frame seek' })
  video.currentTime = time
  return settled
}

function readFrame(image: ImageData, width: number, height: number): Frame {
  const gray = new Uint8Array(width * height)
  const histogram = new Float32Array(16)
  for (let index = 0; index < gray.length; index += 1) {
    const offset = index * 4
    // Rec. 601 luma, good enough for difference measurement.
    const value = Math.round(0.299 * image.data[offset] + 0.587 * image.data[offset + 1] + 0.114 * image.data[offset + 2])
    gray[index] = value
    histogram[Math.min(15, value >> 4)] += 1
  }
  for (let bin = 0; bin < histogram.length; bin += 1) histogram[bin] /= gray.length
  return { gray, histogram }
}

function frameDelta(previous: Frame, current: Frame) {
  let absolute = 0
  for (let index = 0; index < previous.gray.length; index += 1) {
    absolute += Math.abs(previous.gray[index] - current.gray[index])
  }
  let histogramDelta = 0
  for (let bin = 0; bin < previous.histogram.length; bin += 1) {
    histogramDelta += Math.abs(previous.histogram[bin] - current.histogram[bin])
  }
  return {
    intensity: absolute / (255 * previous.gray.length),
    histogramDelta: histogramDelta / 2,
  }
}

/** Coarse translation estimate from the central block; only used away from cuts. */
function estimateCameraShift(previous: Frame, current: Frame, width: number, height: number) {
  const blockWidth = Math.min(24, Math.floor(width / 3))
  const blockHeight = Math.min(18, Math.floor(height / 3))
  const left = Math.floor((width - blockWidth) / 2)
  const top = Math.floor((height - blockHeight) / 2)
  let best = { dx: 0, dy: 0, cost: Number.POSITIVE_INFINITY }
  for (let dy = -3; dy <= 3; dy += 1) {
    for (let dx = -3; dx <= 3; dx += 1) {
      let cost = 0
      for (let y = 2; y < blockHeight - 2; y += 2) {
        for (let x = 2; x < blockWidth - 2; x += 2) {
          const a = previous.gray[(top + y) * width + left + x]
          const b = current.gray[(top + y + dy) * width + left + x + dx]
          cost += Math.abs(a - b)
        }
      }
      if (cost < best.cost) best = { dx, dy, cost }
    }
  }
  return best
}

function median(values: number[]) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

export async function analyzeScenesAndMotion(
  file: File,
  options: {
    sampleEverySeconds?: number
    maxFrames?: number
    sensitivity?: number
    onProgress?: (message: string) => void
    signal?: AbortSignal
  } = {},
): Promise<SceneAnalysis> {
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.preload = 'auto'
  video.muted = true
  video.playsInline = true
  video.src = url
  try {
    await waitForMediaEvent(video, 'loadedmetadata', { signal: options.signal, label: 'Scene analysis video metadata' })
    const duration = video.duration
    if (!Number.isFinite(duration) || duration <= 0 || !video.videoWidth || !video.videoHeight) {
      throw new Error('The video has no readable duration or visual stream.')
    }
    const requestedInterval = Math.max(0.08, options.sampleEverySeconds ?? 0.25)
    const maxFrames = Math.max(4, options.maxFrames ?? 260)
    const interval = Math.max(requestedInterval, duration / maxFrames)
    const frameCount = Math.min(maxFrames, Math.max(2, Math.ceil(duration / interval)))
    const width = 96
    const height = Math.max(2, Math.round(width * video.videoHeight / Math.max(1, video.videoWidth)))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('Canvas is unavailable for scene analysis.')

    const frames: Array<{ time: number; frame: Frame }> = []
    for (let index = 0; index < frameCount; index += 1) {
      if (options.signal?.aborted) throw new Error('Scene analysis cancelled.')
      const time = Math.min(Math.max(0, duration - 0.02), index * interval)
      if (index === 0 && video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        await waitForMediaEvent(video, 'loadeddata', { signal: options.signal, label: 'First scene analysis frame' })
      }
      if (Math.abs(video.currentTime - time) > 0.01) await seekTo(video, time, options.signal)
      context.drawImage(video, 0, 0, width, height)
      frames.push({ time, frame: readFrame(context.getImageData(0, 0, width, height), width, height) })
      if (index % 8 === 0 || index === frameCount - 1) {
        options.onProgress?.(`Scene and motion analysis · frame ${index + 1}/${frameCount}`)
      }
    }

    const deltas = frames.slice(1).map((item, index) => frameDelta(frames[index].frame, item.frame))
    const baseline = median(deltas.map(delta => delta.intensity + delta.histogramDelta))
    const sensitivity = clamp(options.sensitivity ?? 1, 0.5, 2)
    const cutThreshold = Math.max(0.1, baseline * (2.6 / sensitivity))

    const samples: MotionSample[] = [{ time: frames[0].time, intensity: 0, histogramDelta: 0, cameraDx: 0, cameraDy: 0, sceneCut: false }]
    for (let index = 1; index < frames.length; index += 1) {
      const delta = deltas[index - 1]
      const cut = delta.intensity + delta.histogramDelta >= cutThreshold && delta.histogramDelta >= 0.045
      const shift = cut ? { dx: 0, dy: 0 } : estimateCameraShift(frames[index - 1].frame, frames[index].frame, width, height)
      samples.push({
        time: Number(frames[index].time.toFixed(3)),
        intensity: Number(delta.intensity.toFixed(4)),
        histogramDelta: Number(delta.histogramDelta.toFixed(4)),
        cameraDx: shift.dx,
        cameraDy: shift.dy,
        sceneCut: cut,
      })
    }

    const cuts = samples.filter(sample => sample.sceneCut)
    const scenes: SceneBoundary[] = []
    let sceneStart = 0
    for (const cut of cuts) {
      if (cut.time - sceneStart >= 0.2) scenes.push({ start: Number(sceneStart.toFixed(2)), end: cut.time, score: Number(cut.intensity.toFixed(3)) })
      sceneStart = cut.time
    }
    if (duration - sceneStart >= 0.2) scenes.push({ start: Number(sceneStart.toFixed(2)), end: Number(duration.toFixed(2)), score: 0 })

    const motion = samples.map(sample => sample.intensity)
    return {
      samples,
      scenes: scenes.length ? scenes : [{ start: 0, end: Number(duration.toFixed(2)), score: 0 }],
      averageMotion: Number((motion.reduce((sum, value) => sum + value, 0) / Math.max(1, motion.length)).toFixed(4)),
      peakMotion: Number(Math.max(0, ...motion).toFixed(4)),
      analyzedFrames: frames.length,
      interval: Number(interval.toFixed(3)),
      note: `Measured from ${frames.length} decoded frames. Cuts use a luminance-histogram delta relative to the recording's own median; camera drift is a coarse block-match estimate. No semantic event or person identity is inferred.`,
    }
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

/** Motion and cut signals inside a clip window, used by highlight and crop scoring. */
export function getSceneSignals(analysis: SceneAnalysis | null, start: number, end: number) {
  if (!analysis) return { averageMotion: 0, peakMotion: 0, cuts: 0, cameraTravel: 0 }
  const selected = analysis.samples.filter(sample => sample.time >= start && sample.time <= end)
  if (!selected.length) return { averageMotion: 0, peakMotion: 0, cuts: 0, cameraTravel: 0 }
  return {
    averageMotion: selected.reduce((sum, sample) => sum + sample.intensity, 0) / selected.length,
    peakMotion: Math.max(...selected.map(sample => sample.intensity)),
    cuts: selected.filter(sample => sample.sceneCut).length,
    cameraTravel: selected.reduce((sum, sample) => sum + Math.hypot(sample.cameraDx, sample.cameraDy), 0),
  }
}
