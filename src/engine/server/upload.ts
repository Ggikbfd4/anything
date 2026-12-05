/**
 * Uploads a multipart form with real byte progress.
 *
 * `fetch` cannot report upload progress, and a 500 MB video with an
 * indeterminate bar feels broken. XMLHttpRequest exposes the browser's own
 * upload events; this wrapper keeps the same abort semantics as fetch.
 */

export type UploadProgress = {
  loaded: number
  total: number
  /** 0–1; 0 when the browser does not report a total size. */
  fraction: number
}

export type UploadOptions = {
  signal?: AbortSignal
  onProgress?: (progress: UploadProgress) => void
}

export class UploadError extends Error {
  status: number
  constructor(message: string, status = 0) {
    super(message)
    this.name = 'UploadError'
    this.status = status
  }
}

export function postFormWithProgress<T>(
  url: string,
  form: FormData,
  token: string,
  options: UploadOptions = {},
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new DOMException('The upload was cancelled.', 'AbortError'))
      return
    }

    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    const cleanup = () => options.signal?.removeEventListener('abort', abort)

    xhr.open('POST', url)
    xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.responseType = 'text'

    xhr.upload.onprogress = event => {
      if (!event.lengthComputable) return
      options.onProgress?.({
        loaded: event.loaded,
        total: event.total,
        fraction: event.total > 0 ? event.loaded / event.total : 0,
      })
    }
    xhr.onerror = () => {
      cleanup()
      reject(new UploadError('The upload could not reach the server.'))
    }
    xhr.onabort = () => {
      cleanup()
      reject(new DOMException('The upload was cancelled.', 'AbortError'))
    }
    xhr.ontimeout = () => {
      cleanup()
      reject(new UploadError('The upload timed out.'))
    }
    xhr.onload = () => {
      cleanup()
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as T)
        } catch {
          reject(new UploadError('The server returned an unexpected response.', xhr.status))
        }
        return
      }
      let message = xhr.responseText || `Upload failed (${xhr.status})`
      try {
        const parsed = JSON.parse(xhr.responseText) as { detail?: string }
        if (parsed.detail) message = parsed.detail
      } catch {
        // Keep the raw response text.
      }
      reject(new UploadError(message, xhr.status))
    }

    options.signal?.addEventListener('abort', abort, { once: true })
    xhr.send(form)
  })
}
