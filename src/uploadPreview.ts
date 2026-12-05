/** Pure helpers for the first-screen upload preview. Safe to use in unit tests. */

const VIDEO_EXTENSIONS = /\.(mp4|m4v|mov|webm|ogv|ogg|mpg|mpeg|avi|mkv)$/i

/**
 * Some browsers report an empty MIME type for a perfectly usable file. Accept
 * those by extension so the real decode attempt (and its honest error) decides.
 */
export function isVideoFile(file: Pick<File, 'type' | 'name'>): boolean {
  return file.type.startsWith('video/') || VIDEO_EXTENSIONS.test(file.name)
}

/** A scrubber value must never leave the real video duration range. */
export function clampPreviewTime(time: number, duration: number): number {
  if (!Number.isFinite(time) || !Number.isFinite(duration) || duration <= 0) return 0
  return Math.min(duration, Math.max(0, time))
}

export function formatPreviewTime(seconds: number): string {
  if (!Number.isFinite(seconds)) return '0:00'
  const total = Math.max(0, Math.floor(seconds))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
