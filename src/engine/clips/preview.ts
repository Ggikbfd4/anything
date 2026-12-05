import type { ClipAspectRatio, CropMode } from './cropping'

export type CompositionPreviewInput = {
  aspectRatio: ClipAspectRatio
  cropMode: CropMode
  centerX: number
  centerY: number
  fitFrame: boolean
}

export type CompositionPreviewStyle = {
  aspectRatio: string
  objectFit: 'cover' | 'contain'
  objectPosition: string
}

const ratioValue: Record<Exclude<ClipAspectRatio, 'original'>, number> = {
  '9:16': 9 / 16,
  '16:9': 16 / 9,
  '4:5': 4 / 5,
  '1:1': 1,
}

/**
 * Approximate CSS guide for pending composition edits. It cannot reconstruct
 * source pixels from an already-exported MP4, so the UI labels it as a guide.
 */
export function buildCompositionPreviewStyle(
  clip: CompositionPreviewInput,
  sourceWidth: number,
  sourceHeight: number,
): CompositionPreviewStyle {
  const ratio = clip.aspectRatio === 'original'
    ? (sourceWidth > 0 && sourceHeight > 0 ? sourceWidth / sourceHeight : 16 / 9)
    : ratioValue[clip.aspectRatio]
  const x = clip.cropMode === 'manual' ? Math.max(0, Math.min(1, clip.centerX)) : 0.5
  const y = clip.cropMode === 'manual' ? Math.max(0, Math.min(1, clip.centerY)) : 0.5
  return {
    aspectRatio: ratio.toFixed(4),
    objectFit: clip.fitFrame ? 'contain' : 'cover',
    objectPosition: `${Math.round(x * 100)}% ${Math.round(y * 100)}%`,
  }
}
