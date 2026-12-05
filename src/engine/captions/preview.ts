import type { CaptionCue } from './generator'

export type ActiveCaption = {
  cue: CaptionCue | null
  wordIndex: number
}

/** Finds the cue visible at an absolute timeline position and its active word. */
export function findActiveCaption(cues: CaptionCue[], time: number): ActiveCaption {
  const cue = cues.find(item => time >= item.start && time <= item.end) ?? null
  if (!cue) return { cue: null, wordIndex: -1 }
  return {
    cue,
    wordIndex: cue.words.findIndex(word => time >= word.start && time <= word.end),
  }
}

export type VideoContentRect = { left: number; top: number; width: number; height: number }

/**
 * Returns the area actually painted by a video inside an object-fit:contain
 * element. Captions must be anchored to this rectangle, not to the letterbox
 * around it, or a dragged caption lands somewhere else in the exported MP4.
 */
export function getVideoContentRect(
  containerWidth: number,
  containerHeight: number,
  videoWidth: number,
  videoHeight: number,
): VideoContentRect {
  if (!(containerWidth > 0) || !(containerHeight > 0) || !(videoWidth > 0) || !(videoHeight > 0)) {
    return { left: 0, top: 0, width: containerWidth, height: containerHeight }
  }
  const scale = Math.min(containerWidth / videoWidth, containerHeight / videoHeight)
  const width = videoWidth * scale
  const height = videoHeight * scale
  return {
    left: (containerWidth - width) / 2,
    top: (containerHeight - height) / 2,
    width,
    height,
  }
}
