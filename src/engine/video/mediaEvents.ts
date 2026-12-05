/** Abortable, time-bounded waits for browser media events used by local analysis. */

export type MediaWaitOptions = {
  signal?: AbortSignal
  timeoutMs?: number
  label?: string
}

/**
 * Resolves on the requested event and rejects on media error, cancellation,
 * timeout or an already-aborted signal. Every listener is removed on settle so a
 * late event cannot leak into a later analysis run.
 */
export function waitForMediaEvent(
  video: HTMLVideoElement,
  event: 'loadedmetadata' | 'loadeddata' | 'seeked',
  options: MediaWaitOptions = {},
): Promise<void> {
  const label = options.label ?? `Video ${event}`
  if (options.signal?.aborted) {
    return Promise.reject(new Error(`${label} was cancelled.`))
  }
  return new Promise<void>((resolve, reject) => {
    let timer: number | undefined
    const cleanup = () => {
      video.removeEventListener(event, onEvent)
      video.removeEventListener('error', onError)
      video.removeEventListener('abort', onAbort)
      options.signal?.removeEventListener('abort', onAbort)
      if (timer !== undefined) window.clearTimeout(timer)
    }
    const onEvent = () => { cleanup(); resolve() }
    const onError = () => { cleanup(); reject(new Error(`${label} failed because the video could not be decoded.`)) }
    const onAbort = () => { cleanup(); reject(new Error(`${label} was cancelled.`)) }
    video.addEventListener(event, onEvent, { once: true })
    video.addEventListener('error', onError, { once: true })
    video.addEventListener('abort', onAbort, { once: true })
    options.signal?.addEventListener('abort', onAbort, { once: true })
    timer = window.setTimeout(() => {
      cleanup()
      reject(new Error(`${label} timed out. The browser could not decode this video in time.`))
    }, options.timeoutMs ?? 30000)
  })
}
