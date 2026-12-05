import { EXPORT_QUALITY_SETTINGS } from './exportQuality'
import type { ExportQuality } from './exportQuality'
import type { FaceAnalysis } from '../vision/detection'
import type { ObjectAnalysis } from '../vision/objects'
import { planSubjectCropPath } from './subjectTracking'
import type { TrackingMode } from './subjectTracking'
import { buildAnimatedCropFilter, buildCropFilter, buildFitFilter } from './cropping'
import type { ClipAspectRatio, CropMode } from './cropping'
import { buildSubtitlesFilter } from './subtitleFont'

export type RenderClip = {
  id: number
  start: number
  end: number
  aspectRatio: ClipAspectRatio
  cropMode: CropMode
  centerX: number
  centerY: number
  fitFrame: boolean
}

export type RenderPlan = {
  inputName: string
  outputName: string
  start: number
  duration: number
  /** Kept for API compatibility; modern plans never split the video into panels. */
  filterComplex: string | null
  videoFilter: string
  mapVideo: string
  composition: string
  /** What actually moved the crop, reported from the real detections used. */
  trackingLabel: string
  trackingSource: 'face' | 'object' | 'none'
}

export type BuildRenderPlanOptions = {
  clip: RenderClip
  inputName: string
  outputName: string
  videoWidth: number
  videoHeight: number
  faces: FaceAnalysis | null
  objects: ObjectAnalysis | null
  visualLabel: string
  /** Which detections may drive the animated crop. Defaults to faces then objects. */
  trackingMode?: TrackingMode
  /** Observed scene cuts: the crop snaps instead of panning across them. */
  sceneCuts?: number[]
}

/**
 * Converts editorial intent into an explicit FFmpeg plan. Both the first export
 * and a re-render use this module, so captions and crop settings cannot silently
 * diverge between the two paths. Every plan maps one original video stream:
 * split-screen, stacked panels and duplicated blurred backgrounds are never used.
 */
export function buildRenderPlan(options: BuildRenderPlanOptions): RenderPlan {
  const { clip, videoWidth, videoHeight } = options
  const clipDuration = clip.end - clip.start
  const tracking = clip.cropMode === 'smart'
    ? planSubjectCropPath({
      start: clip.start,
      end: clip.end,
      sourceWidth: videoWidth,
      sourceHeight: videoHeight,
      aspectRatio: clip.aspectRatio,
      faces: options.faces,
      objects: options.objects,
      mode: options.trackingMode ?? 'auto',
      sceneCuts: options.sceneCuts,
    })
    : null
  const smartPath = tracking?.keyframes ?? []

  let videoFilter = ''
  let composition = 'Original frame'

  if (clip.fitFrame && clip.aspectRatio !== 'original') {
    const fitFilter = buildFitFilter(videoWidth, videoHeight, clip.aspectRatio)
    if (fitFilter) {
      videoFilter = fitFilter
      composition = 'Whole frame fit, original composition preserved'
    }
  }
  if (!videoFilter && clip.aspectRatio !== 'original') {
    const cropCenter = clip.cropMode === 'manual'
      ? { x: clip.centerX, y: clip.centerY }
      : { x: 0.5, y: 0.5 }
    const cropFilter = smartPath.length > 1
      ? buildAnimatedCropFilter(videoWidth, videoHeight, clip.aspectRatio, smartPath)
      : buildCropFilter(videoWidth, videoHeight, clip.aspectRatio, smartPath[0] ?? cropCenter)
    videoFilter = cropFilter || ''
    if (cropFilter) composition = smartPath.length > 1
      ? `${tracking?.label ?? 'Tracked crop'}, single frame`
      : 'Static crop, single frame'
  }

  return {
    inputName: options.inputName,
    outputName: options.outputName,
    start: clip.start,
    duration: clipDuration,
    filterComplex: null,
    videoFilter,
    mapVideo: '0:v:0',
    composition,
    trackingLabel: tracking?.label ?? 'Centred crop',
    trackingSource: tracking?.source ?? 'none',
  }
}

export function buildExportArgs(plan: RenderPlan, quality: ExportQuality = 'balanced'): string[] {
  const settings = EXPORT_QUALITY_SETTINGS[quality]
  return [
    '-ss',
    plan.start.toFixed(3),
    '-i',
    plan.inputName,
    '-t',
    plan.duration.toFixed(3),
    '-map',
    plan.mapVideo,
    '-map',
    '0:a?',
    '-c:v',
    'libx264',
    '-preset',
    settings.preset,
    '-crf',
    String(settings.crf),
    '-pix_fmt',
    'yuv420p',
    ...(plan.filterComplex ? ['-filter_complex', plan.filterComplex] : plan.videoFilter ? ['-vf', plan.videoFilter] : []),
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    '-avoid_negative_ts',
    'make_zero',
    plan.outputName,
  ]
}

/** Caption-only re-render of an already exported MP4. No source crop is reapplied. */
export function buildCaptionRerenderArgs(inputName: string, outputName: string, assName: string | null): string[] {
  return [
    '-i',
    inputName,
    '-map',
    '0:v:0',
    '-map',
    '0:a?',
    ...(assName ? ['-vf', buildSubtitlesFilter(assName)] : []),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    outputName,
  ]
}
