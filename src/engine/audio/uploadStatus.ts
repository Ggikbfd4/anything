/** Pure helpers for the upload transcription UI, kept separate from browser-only modules. */

const CANCEL_MESSAGE = 'Transcription cancelled.'

export function cancellationError(): Error {
  return new Error(CANCEL_MESSAGE)
}

export function isCancellation(error: unknown): boolean {
  return error instanceof Error && error.message === CANCEL_MESSAGE
}

/** Maps a model download fraction into the transcription slice of the overall progress bar. */
export function modelProgressFraction(progress: unknown): number | undefined {
  if (typeof progress !== 'number' || !Number.isFinite(progress)) return undefined
  return Math.min(0.98, 0.26 + Math.max(0, progress) * 0.7)
}
