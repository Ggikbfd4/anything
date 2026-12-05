import type { CaptionCue } from '../captions/generator'
import { normalizeCue } from '../captions/generator'

/**
 * Edited Reel timeline. Segments are clip-local seconds (relative to the
 * original rendered clip window), sorted and non-overlapping. The same model
 * is stored by the server in the caption state and drives the final render.
 */

export type TimelineSegment = { start: number; end: number }

export const MIN_SEGMENT_SECONDS = 0.2
export const MIN_TOTAL_SECONDS = 0.5
export const MAX_SEGMENTS = 30

const round = (value: number) => Math.round(value * 1000) / 1000

export function segmentsDuration(segments: TimelineSegment[]): number {
  return round(segments.reduce((total, segment) => total + Math.max(0, segment.end - segment.start), 0))
}

export function normalizeSegments(raw: TimelineSegment[], duration: number): TimelineSegment[] {
  const total = Math.max(0, Number.isFinite(duration) ? duration : 0)
  if (total <= 0) throw new Error('The clip has no duration.')
  const cleaned = raw
    .filter(segment => Number.isFinite(segment.start) && Number.isFinite(segment.end))
    .map(segment => ({
      start: round(Math.max(0, Math.min(total, segment.start))),
      end: round(Math.max(0, Math.min(total, segment.end))),
    }))
    .filter(segment => segment.end - segment.start >= MIN_SEGMENT_SECONDS - 1e-6)
    .sort((a, b) => a.start - b.start || a.end - b.end)

  if (!cleaned.length) throw new Error('Keep at least one section of the clip.')

  const merged: TimelineSegment[] = []
  for (const segment of cleaned) {
    const last = merged[merged.length - 1]
    // Touching segments come from a split and must stay separate; only merge
    // genuine overlaps.
    if (last && segment.start < last.end - 1e-6) last.end = Math.max(last.end, segment.end)
    else merged.push({ ...segment })
  }
  if (merged.length > MAX_SEGMENTS) throw new Error(`The timeline supports at most ${MAX_SEGMENTS} sections.`)
  if (segmentsDuration(merged) < MIN_TOTAL_SECONDS - 1e-6) throw new Error('Keep at least half a second of the clip.')
  return merged
}

export function fullSegment(duration: number): TimelineSegment[] {
  return [{ start: 0, end: round(Math.max(0, duration)) }]
}

/** Edited start offset and span for every kept segment. */
export function editedOffsets(segments: TimelineSegment[]): Array<{ offset: number; span: number }> {
  const result: Array<{ offset: number; span: number }> = []
  let cursor = 0
  for (const segment of segments) {
    const span = Math.max(0, segment.end - segment.start)
    result.push({ offset: round(cursor), span: round(span) })
    cursor += span
  }
  return result
}

/** Original clip-local time -> edited time, or null when the time was deleted. */
export function originalToEdited(segments: TimelineSegment[], time: number): number | null {
  let cursor = 0
  for (const segment of segments) {
    if (time >= segment.start && time <= segment.end) return round(cursor + (time - segment.start))
    cursor += Math.max(0, segment.end - segment.start)
  }
  return null
}

/** Edited time -> original clip-local time, or null past the end. */
export function editedToOriginal(segments: TimelineSegment[], time: number): number | null {
  if (time < 0) return null
  let cursor = 0
  for (const segment of segments) {
    const span = Math.max(0, segment.end - segment.start)
    if (time <= cursor + span) return round(segment.start + (time - cursor))
    cursor += span
  }
  return null
}

export function splitAt(segments: TimelineSegment[], time: number): TimelineSegment[] {
  const result: TimelineSegment[] = []
  let changed = false
  for (const segment of segments) {
    if (!changed && time >= segment.start + MIN_SEGMENT_SECONDS && time <= segment.end - MIN_SEGMENT_SECONDS) {
      result.push({ start: segment.start, end: round(time) }, { start: round(time), end: segment.end })
      changed = true
    } else {
      result.push({ ...segment })
    }
  }
  return changed ? result : segments.map(segment => ({ ...segment }))
}

export function deleteSegment(segments: TimelineSegment[], index: number): TimelineSegment[] {
  if (segments.length <= 1 || index < 0 || index >= segments.length) return segments.map(segment => ({ ...segment }))
  return segments.filter((_, position) => position !== index).map(segment => ({ ...segment }))
}

type Piece = { oldStart: number; oldEnd: number; newStart: number }

/**
 * Rebuilds cues when the timeline changes: each kept section of the old
 * timeline is mapped onto the new one, cues are clipped at cuts and shifted.
 */
export function remapCues(cues: CaptionCue[], oldSegments: TimelineSegment[], newSegments: TimelineSegment[]): CaptionCue[] {
  const oldOffsets = editedOffsets(oldSegments)
  const newOffsets = editedOffsets(newSegments)
  const pieces: Piece[] = []

  oldSegments.forEach((oldSegment, oldIndex) => {
    newSegments.forEach((newSegment, newIndex) => {
      const start = Math.max(oldSegment.start, newSegment.start)
      const end = Math.min(oldSegment.end, newSegment.end)
      if (end - start <= 0.01) return
      pieces.push({
        oldStart: oldOffsets[oldIndex].offset + (start - oldSegment.start),
        oldEnd: oldOffsets[oldIndex].offset + (end - oldSegment.start),
        newStart: newOffsets[newIndex].offset + (start - newSegment.start),
      })
    })
  })
  pieces.sort((a, b) => a.oldStart - b.oldStart)

  const result: CaptionCue[] = []
  for (const cue of cues) {
    for (const piece of pieces) {
      const start = Math.max(cue.start, piece.oldStart)
      const end = Math.min(cue.end, piece.oldEnd)
      if (end - start <= 0.02) continue
      const shift = piece.newStart - piece.oldStart
      const words = cue.words
        .map(word => ({
          ...word,
          start: round(Math.max(word.start, start) + shift),
          end: round(Math.min(word.end, end) + shift),
        }))
        .filter(word => word.end - word.start > 0.01)
      const text = words.length ? words.map(word => word.text).join(' ') : cue.text
      if (!text.trim()) continue
      const next = normalizeCue({
        ...cue,
        start: round(start + shift),
        end: round(end + shift),
        text,
        words,
        timingSource: 'estimated',
      })
      if (next.end > next.start) result.push(next)
    }
  }
  return result.sort((a, b) => a.start - b.start)
}

/** Next kept segment start at or after an original-local time. */
export function nextSegmentStart(segments: TimelineSegment[], time: number): number | null {
  for (const segment of segments) {
    if (segment.start > time + 0.01) return segment.start
    if (time < segment.end) return Math.max(segment.start, time)
  }
  return null
}

export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const minutes = Math.floor(safe / 60)
  const rest = safe % 60
  return `${minutes}:${rest.toFixed(2).padStart(5, '0')}`
}
