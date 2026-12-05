/**
 * First-screen highlight detection: real, evidence-based clip suggestions.
 *
 * Uses multiple local tools over the already-transcribed video:
 *  1. Whisper transcript cues (already produced) — semantic/story hooks.
 *  2. Audio signal analysis — measured RMS energy, silence and emphasis peaks.
 *  3. Scene/motion detection — observed visual cuts and motion changes.
 *
 * Nothing is random, nothing is uploaded, and every score comes from measured
 * signals. Progress is reported only for real stages.
 */

import { FFmpeg } from '@ffmpeg/ffmpeg'
import coreURL from '@ffmpeg/core?url'
import wasmURL from '@ffmpeg/core/wasm?url'
import { analyzeAudioSamples } from './audio/alignment'
import { extractAudioSamples } from './audio/extract'
import { cancellationError, isCancellation } from './audio/uploadStatus'
import type { ClipAspectRatio } from './clips/cropping'
import { buildExportArgs, buildRenderPlan } from './clips/renderPlan'
import type { RenderPlan } from './clips/renderPlan'
import { generateHighlights } from './clips/scoring'
import type { Highlight } from './clips/scoring'
import { detectFacesInVideo } from './vision/detection'
import type { FaceAnalysis } from './vision/detection'
import { hasSubjectTrack } from './clips/subjectTracking'
import type { TrackingMode } from './clips/subjectTracking'
import type { ObjectAnalysis } from './vision/objects'
import { waitForMediaEvent } from './video/mediaEvents'
import { analyzeScenesAndMotion } from './video/scenes'
import type { SceneBoundary } from './video/scenes'
import type { TranscriptionSegment } from './audio/transcription'

export type ClipLengthPreset = 'short' | 'medium' | 'long'

/** Exactly the three output shapes offered by the first-screen Select Ratio control. */
export const UPLOAD_ASPECT_RATIOS = ['9:16', '16:9', '4:5'] as const
export type UploadAspectRatio = typeof UPLOAD_ASPECT_RATIOS[number]
export const ASPECT_RATIO_LABELS: Record<UploadAspectRatio, string> = {
  '9:16': '9:16 (Vertical)',
  '16:9': '16:9 (Landscape)',
  '4:5': '4:5 (Portrait)',
}

/** The exact scale filter an exported clip must contain for its chosen ratio. */
export function expectedRatioScale(ratio: UploadAspectRatio): string {
  return ratio === '9:16' ? 'scale=1080:1920' : ratio === '16:9' ? 'scale=1920:1080' : 'scale=1080:1350'
}

export const CLIP_LENGTH_PRESETS: Record<ClipLengthPreset, { label: string; minDuration: number; maxDuration: number; target: number }> = {
  short: { label: 'Short · 15–30s', minDuration: 15, maxDuration: 30, target: 22 },
  medium: { label: 'Medium · 30–60s', minDuration: 30, maxDuration: 60, target: 45 },
  long: { label: 'Long · 60–90s', minDuration: 60, maxDuration: 90, target: 75 },
}

export type HighlightPhase = 'audio' | 'scenes' | 'scoring' | 'done'

export type HighlightProgress = {
  phase: HighlightPhase
  status: string
  fraction?: number
}

export type HighlightDetectionResult = {
  highlights: Highlight[]
  tools: string[]
  elapsedMs: number
}

export type HighlightDetectionOptions = {
  file: File
  duration: number
  chunks: TranscriptionSegment[]
  clipLength: ClipLengthPreset
  onProgress?: (progress: HighlightProgress) => void
  signal?: AbortSignal
}

export { isCancellation as isHighlightCancellation }

export async function detectHighlightsForUpload(
  options: HighlightDetectionOptions,
): Promise<HighlightDetectionResult> {
  const started = Date.now()
  const { file, duration, chunks, clipLength, signal } = options
  const preset = CLIP_LENGTH_PRESETS[clipLength]
  const report = (progress: HighlightProgress) => {
    if (!signal?.aborted) options.onProgress?.(progress)
  }
  const check = () => {
    if (signal?.aborted) throw cancellationError()
  }

  check()
  const tools: string[] = ['Whisper transcript analysis']
  let audioAnalysis = null as ReturnType<typeof analyzeAudioSamples> | null
  let scenes: SceneBoundary[] = []

  // 1) Audio energy analysis — real RMS/silence/emphasis measurement.
  report({ phase: 'audio', status: 'Loading the local video processor…', fraction: 0.02 })
  const ffmpeg = new FFmpeg()
  const onAbort = () => { ffmpeg.terminate() }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    await ffmpeg.load({ coreURL, wasmURL })
    check()
    report({ phase: 'audio', status: 'Extracting audio for energy analysis…', fraction: 0.08 })
    const samples = await extractAudioSamples(ffmpeg, file, message => {
      report({ phase: 'audio', status: message, fraction: 0.12 })
    }, signal)
    check()
    report({ phase: 'audio', status: 'Measuring speech energy, silence and emphasis…', fraction: 0.22 })
    audioAnalysis = analyzeAudioSamples(samples, 16000)
    tools.push('Audio energy analysis')
  } finally {
    signal?.removeEventListener('abort', onAbort)
    ffmpeg.terminate()
  }

  check()
  // 2) Scene/motion detection — observed visual cuts and movement.
  report({ phase: 'scenes', status: 'Scanning video for scene changes and motion…', fraction: 0.3 })
  try {
    const sceneAnalysis = await analyzeScenesAndMotion(file, {
      sampleEverySeconds: duration > 20 * 60 ? 0.5 : duration > 5 * 60 ? 0.35 : 0.25,
      maxFrames: duration > 20 * 60 ? 180 : 260,
      onProgress: message => report({ phase: 'scenes', status: message, fraction: 0.45 }),
      signal,
    })
    scenes = sceneAnalysis.scenes
    if (sceneAnalysis.analyzedFrames > 0) {
      sceneBoundaryCache.set(file, scenes)
      tools.push('Scene and motion detection')
    }
  } catch (error) {
    if (isCancellation(error) || signal?.aborted) throw cancellationError()
    // Scene detection is helpful but not required; transcript+audio still produce real highlights.
    report({ phase: 'scenes', status: 'Scene detection unavailable — continuing with transcript and audio.', fraction: 0.55 })
  }

  check()
  // 3) Multimodal scoring — combines transcript, audio, and scene signals.
  report({ phase: 'scoring', status: 'Scoring moments by transcript, audio and visual signals…', fraction: 0.72 })
  const maxHighlights = Math.max(4, Math.min(12, Math.floor(duration / preset.target) + 2))
  const highlights = generateHighlights(chunks, {
    audio: audioAnalysis,
    scenes,
    minDuration: preset.minDuration,
    maxDuration: Math.min(preset.maxDuration, Math.max(preset.minDuration + 1, duration - 0.5)),
    targetDuration: Math.min(preset.target, Math.max(preset.minDuration, duration - 0.5)),
    sourceDuration: duration,
    maxHighlights,
    minScore: 0,
  })

  report({ phase: 'done', status: `Found ${highlights.length} highlight${highlights.length === 1 ? '' : 's'}.`, fraction: 1 })
  return {
    highlights,
    tools,
    elapsedMs: Date.now() - started,
  }
}

export type ClipExportProgress = {
  /** Real FFmpeg output time divided by the requested clip length, 0–1. */
  fraction: number
  status: string
  /** The real detection source driving the crop, once the plan is known. */
  trackingLabel?: string
  trackingSource?: 'face' | 'object' | 'none'
}

/**
 * FFmpeg reports `time` in microseconds. Convert it to a clip-local fraction;
 * `-ss` before `-i` makes FFmpeg's own `progress` field relative to the whole
 * source, so it cannot be shown as clip progress. Invalid values stay at zero.
 */
export function mapClipExportProgress(timeMicroseconds: number, clipSeconds: number): number {
  if (!Number.isFinite(timeMicroseconds) || !Number.isFinite(clipSeconds) || clipSeconds <= 0) return 0
  const seconds = timeMicroseconds / 1_000_000
  return Math.min(1, Math.max(0, seconds / clipSeconds))
}

// One face analysis is reused for every clip from the same source file. MediaPipe
// loads a real detector from its CDN; a failure is handled by the caller with an
// explicit centred-crop fallback, never with invented detections.
const faceAnalysisCache = new WeakMap<File, Promise<FaceAnalysis | null>>()

// One object analysis is reused for every clip from the same source. YOLOS is
// loaded only when face tracking found nothing usable (or the owner asked for
// object tracking explicitly), so ordinary talking-head videos do not download
// a second model. Failures are returned as null, never as invented detections.
const objectAnalysisCache = new WeakMap<File, Promise<ObjectAnalysis | null>>()
const sceneBoundaryCache = new WeakMap<File, SceneBoundary[]>()

export function getCachedObjectAnalysis(
  file: File,
  onProgress?: (message: string) => void,
  signal?: AbortSignal,
): Promise<ObjectAnalysis | null> {
  const cached = objectAnalysisCache.get(file)
  if (cached) return cached
  const pending = (async () => {
    const { analyzeObjectsInVideo } = await import('./vision/objects')
    return analyzeObjectsInVideo(file, {
      sampleEverySeconds: 0.6,
      maxFrames: 96,
      onProgress,
      signal,
    })
  })().catch(reason => {
    objectAnalysisCache.delete(file)
    if (signal?.aborted) throw reason
    return null
  })
  objectAnalysisCache.set(file, pending)
  return pending
}

export function getCachedFaceAnalysis(
  file: File,
  onProgress?: (message: string) => void,
  signal?: AbortSignal,
): Promise<FaceAnalysis | null> {
  const cached = faceAnalysisCache.get(file)
  if (cached) return cached
  const pending = detectFacesInVideo(file, {
    sampleEverySeconds: 0.75,
    onProgress,
    signal,
  }).catch(reason => {
    faceAnalysisCache.delete(file)
    if (signal?.aborted) throw reason
    return null
  })
  faceAnalysisCache.set(file, pending)
  return pending
}

/** Read real source dimensions when the first screen has not decoded them yet. */
export async function readVideoDimensions(file: File, signal?: AbortSignal): Promise<{ width: number; height: number }> {
  if (signal?.aborted) throw cancellationError()
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.preload = 'metadata'
  video.muted = true
  video.src = url
  try {
    await waitForMediaEvent(video, 'loadedmetadata', { signal, label: 'Clip crop video metadata' })
    return { width: video.videoWidth || 0, height: video.videoHeight || 0 }
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

/**
 * Build the single-source FFmpeg plan used by every ClipAnything export. The selected ratio
 * always produces a real crop/scale filter; real face/object tracks move that
 * crop frame by frame, and a missing detector falls back to an honest centre crop.
 */
export function buildUploadClipPlan(options: {
  start: number
  end: number
  aspectRatio: UploadAspectRatio
  videoWidth: number
  videoHeight: number
  faces?: FaceAnalysis | null
  objects?: ObjectAnalysis | null
  trackingMode?: TrackingMode
  sceneCuts?: number[]
  inputName?: string
  outputName?: string
}): RenderPlan {
  const mode = options.trackingMode ?? 'auto'
  const hasTracks = hasSubjectTrack(options.faces, options.objects, options.start, options.end, mode)
  return buildRenderPlan({
    clip: {
      id: 0,
      start: options.start,
      end: options.end,
      aspectRatio: options.aspectRatio as ClipAspectRatio,
      cropMode: hasTracks ? 'smart' : 'center',
      centerX: 0.5,
      centerY: 0.5,
      fitFrame: false,
    },
    inputName: options.inputName ?? 'input',
    outputName: options.outputName ?? 'clip.mp4',
    videoWidth: options.videoWidth,
    videoHeight: options.videoHeight,
    faces: options.faces ?? null,
    objects: options.objects ?? null,
    visualLabel: '',
    trackingMode: mode,
    sceneCuts: options.sceneCuts,
  })
}

/**
 * Export a single clip range as an MP4 file and trigger a browser download.
 * With `retainBlob`, the encoded blob is also returned so the caller can show a
 * post-export preview without a second render.
 */
export async function downloadClipSegment(options: {
  file: File
  start: number
  end: number
  fileName: string
  /** The user's Select Ratio choice; every exported clip is cropped to this shape. */
  aspectRatio: UploadAspectRatio
  /** Source dimensions from the preview, when already measured. */
  videoWidth?: number
  videoHeight?: number
  /** Auto uses real face tracks first, then real object tracks when faces are absent. */
  trackingMode?: TrackingMode
  retainBlob?: boolean
  /** Set false when the post-render editor will trigger the final download. */
  autoDownload?: boolean
  signal?: AbortSignal
  onProgress?: (progress: ClipExportProgress) => void
}): Promise<Blob | null> {
  const { file, start, end, fileName, aspectRatio, signal, onProgress } = options
  const trackingMode = options.trackingMode ?? 'auto'
  const report = (fraction: number, status: string, tracking?: Pick<ClipExportProgress, 'trackingLabel' | 'trackingSource'>) => {
    if (!signal?.aborted) onProgress?.({ fraction: Math.min(1, Math.max(0, fraction)), status, ...tracking })
  }
  const check = () => {
    if (signal?.aborted) throw cancellationError()
  }
  check()
  const ffmpeg = new FFmpeg()
  const onAbort = () => { ffmpeg.terminate() }
  signal?.addEventListener('abort', onAbort, { once: true })
  let trackingInfo: Pick<ClipExportProgress, 'trackingLabel' | 'trackingSource'> | undefined
  const onProgressEvent = ({ time }: { time: number }) => {
    report(0.1 + mapClipExportProgress(time, Math.max(0.1, end - start)) * 0.88, 'Rendering your clip…', trackingInfo)
  }
  const ext = file.name.split('.').pop()?.toLowerCase() || 'mp4'
  const inputName = `input.${ext}`
  const outputName = 'clip.mp4'
  try {
    report(0.01, 'Loading the local video processor…')
    await ffmpeg.load({ coreURL, wasmURL })
    check()
    ffmpeg.on('progress', onProgressEvent)
    report(0.03, 'Preparing the source video…')
    await ffmpeg.writeFile(inputName, new Uint8Array(await file.arrayBuffer()))
    check()

    let width = options.videoWidth ?? 0
    let height = options.videoHeight ?? 0
    if (!width || !height) {
      report(0.04, 'Reading the source frame size for the selected ratio…')
      const measured = await readVideoDimensions(file, signal)
      width = measured.width
      height = measured.height
    }
    if (!width || !height) throw new Error('The video frame size could not be read, so the selected ratio cannot be applied.')

    report(0.05, 'Finding the subject to keep in frame…')
    let faces: FaceAnalysis | null = null
    if (trackingMode !== 'object') {
      try {
        faces = await getCachedFaceAnalysis(file, message => report(0.06, message), signal)
      } catch (reason) {
        if (signal?.aborted) throw reason
        report(0.07, 'Face detection unavailable — trying object tracking.')
      }
    }
    check()
    let objects: ObjectAnalysis | null = null
    const duration = Math.max(0.1, end - start)
    if (trackingMode !== 'none' && (trackingMode === 'object' || !hasSubjectTrack(faces, null, start, start + duration, 'face'))) {
      try {
        objects = await getCachedObjectAnalysis(file, message => report(0.08, message), signal)
      } catch (reason) {
        if (signal?.aborted) throw reason
        report(0.09, 'Object detection unavailable — using a centred crop.')
      }
    }
    check()
    const plan = buildUploadClipPlan({
      start,
      end: start + duration,
      aspectRatio,
      videoWidth: width,
      videoHeight: height,
      faces,
      objects,
      trackingMode,
      sceneCuts: (sceneBoundaryCache.get(file) ?? []).map(cut => cut.start),
      inputName,
      outputName,
    })
    trackingInfo = { trackingLabel: plan.trackingLabel, trackingSource: plan.trackingSource }
    report(0.1, plan.trackingSource === 'none'
      ? 'No subject was detected — exporting a centred crop.'
      : `Following ${plan.trackingLabel.toLowerCase()}…`, trackingInfo)
    if (!plan.videoFilter.includes(expectedRatioScale(aspectRatio))) {
      throw new Error('The selected ratio could not be applied to this video.')
    }
    const args = buildExportArgs(plan, 'balanced')
    // Re-encode from the original source with the selected ratio burned in.
    const exitCode = await ffmpeg.exec(args)
    check()
    if (exitCode !== 0) throw new Error('Could not export this clip.')
    const data = await ffmpeg.readFile(outputName)
    if (typeof data === 'string' || data.byteLength === 0) throw new Error('The exported clip was empty.')
    const bytes = new Uint8Array(data.byteLength)
    bytes.set(data)
    const blob = new Blob([bytes.buffer], { type: 'video/mp4' })
    if (options.autoDownload !== false) {
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = fileName.endsWith('.mp4') ? fileName : `${fileName}.mp4`
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
    report(1, options.autoDownload === false
      ? 'Clip ready. Open the editor to style and download it.'
      : 'Clip ready. Your download has started.', trackingInfo)
    return options.retainBlob ? blob : null
  } finally {
    ffmpeg.off('progress', onProgressEvent)
    signal?.removeEventListener('abort', onAbort)
    try { await ffmpeg.deleteFile(inputName) } catch { /* ignore */ }
    try { await ffmpeg.deleteFile(outputName) } catch { /* ignore */ }
    ffmpeg.terminate()
  }
}
