import type { InferenceBackend } from '../ai/device'

/**
 * One long-lived worker for the YOLOS object detector used by subject tracking.
 * Downloaded model weights are reused across analyses. Cancellation terminates
 * the worker so a late result can never be delivered to the next job.
 */

type PendingJob = {
  resolve: (value: any) => void
  reject: (error: Error) => void
  onProgress?: (message: string) => void
  cleanup: () => void
}

let worker: Worker | null = null
let job: PendingJob | null = null

function ensureWorker() {
  if (!worker) {
    worker = new Worker(new URL('../../workers/visual.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = event => {
      const message = event.data
      if (message.type === 'status' || message.type === 'model-progress') {
        job?.onProgress?.(message.status || `Downloading model${typeof message.progress === 'number' ? ` · ${Math.round(message.progress)}%` : '…'}`)
        return
      }
      if (!job) return
      const current = job
      job = null
      current.cleanup()
      if (message.type === 'objects-result') current.resolve(message)
      else if (message.type === 'objects-error') current.reject(new Error(message.message || 'Object detection failed.'))
    }
    worker.onerror = event => {
      const current = job
      job = null
      current?.cleanup()
      current?.reject(new Error(event.message || 'Object detection worker failed.'))
      terminate()
    }
  }
  return worker
}

function terminate() {
  worker?.terminate()
  worker = null
}

export function requestObjectDetection<T>(
  message: { type: 'detect-objects'; id: number; time: number; image: Blob },
  options: {
    device?: InferenceBackend | 'auto'
    signal?: AbortSignal
    onProgress?: (message: string) => void
  } = {},
): Promise<T> {
  if (job) return Promise.reject(new Error('Another object detection is already running.'))
  if (options.signal?.aborted) return Promise.reject(new Error('Object detection cancelled.'))
  const activeWorker = ensureWorker()
  return new Promise<T>((resolve, reject) => {
    const handleAbort = () => {
      job = null
      removeListener()
      // Transformers.js inference cannot be paused mid-frame. Terminating the
      // worker also prevents a late result from reaching a later detection.
      terminate()
      reject(new Error('Object detection cancelled.'))
    }
    const removeListener = () => options.signal?.removeEventListener('abort', handleAbort)
    job = {
      resolve: value => resolve(value as T),
      reject: error => { removeListener(); reject(error) },
      onProgress: options.onProgress,
      cleanup: removeListener,
    }
    options.signal?.addEventListener('abort', handleAbort, { once: true })
    activeWorker.postMessage({ ...message, device: options.device ?? 'auto' })
  })
}
