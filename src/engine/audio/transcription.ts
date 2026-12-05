import type { InferenceBackend } from '../ai/device'
import type { CaptionWord } from '../captions/generator'
import { DEFAULT_WHISPER_MODEL } from './whisperModels'

export type TranscriptionSegment = {
  text: string
  timestamp: [number, number] | null
  /** Present when the model returns nested word timestamps instead of one word per chunk. */
  words?: CaptionWord[]
}

export type TranscriptionResult = {
  text: string
  chunks: TranscriptionSegment[]
  /** `forced` means Whisper returned real word timestamps; `segment` means chunk timing only. */
  timingSource: 'forced' | 'segment'
  device: InferenceBackend
  /** Hugging Face model repository that produced this transcript. */
  model?: string
}

export type TranscriptionProgress = {
  status: string
  progress?: number
  file?: string
  model?: string
}

type ActiveJob = {
  resolve: (result: TranscriptionResult) => void
  reject: (error: Error) => void
  onProgress?: (progress: TranscriptionProgress) => void
  signal?: AbortSignal
  cleanup: () => void
}

let worker: Worker | null = null
let activeJob: ActiveJob | null = null

function terminateWorker() {
  worker?.terminate()
  worker = null
  activeJob = null
}

/**
 * Terminates the cached Whisper worker, releasing its model from memory. Any
 * pending transcription is rejected so the caller cannot wait forever on a
 * promise whose worker no longer exists.
 */
export function disposeTranscriptionWorker() {
  const job = activeJob
  terminateWorker()
  if (job) {
    job.cleanup()
    job.reject(new Error('Transcription cancelled.'))
  }
}

export function transcribeAudio(
  audio: Float32Array,
  language: 'arabic' | 'english',
  onProgress?: (progress: TranscriptionProgress) => void,
  signal?: AbortSignal,
  options: { device?: InferenceBackend | 'auto'; wordAlignment?: boolean; modelId?: string } = {},
): Promise<TranscriptionResult> {
  if (activeJob) return Promise.reject(new Error('A transcription is already running.'))
  if (signal?.aborted) return Promise.reject(new Error('Transcription cancelled.'))

  return new Promise((resolve, reject) => {
    if (!worker) {
      worker = new Worker(new URL('../../workers/transcription.worker.ts', import.meta.url), { type: 'module' })
    }
    const currentWorker = worker
    const handleAbort = () => {
      // Model inference cannot be paused reliably, so cancel by terminating the worker.
      const job = activeJob
      terminateWorker()
      job?.cleanup()
      reject(new Error('Transcription cancelled.'))
    }
    const cleanup = () => {
      currentWorker.onmessage = null
      currentWorker.onerror = null
      signal?.removeEventListener('abort', handleAbort)
      activeJob = null
    }
    activeJob = { resolve, reject, onProgress, signal, cleanup }
    signal?.addEventListener('abort', handleAbort, { once: true })

    currentWorker.onmessage = (event: MessageEvent) => {
      const message = event.data
      if (message.type === 'progress') {
        activeJob?.onProgress?.(message.data)
      } else if (message.type === 'result') {
        cleanup()
        resolve(message.data as TranscriptionResult)
      } else if (message.type === 'error') {
        cleanup()
        reject(new Error(message.message))
      }
    }
    currentWorker.onerror = event => {
      cleanup()
      terminateWorker()
      reject(new Error(event.message || 'Transcription worker failed.'))
    }

    const audioCopy = audio.slice()
    try {
      currentWorker.postMessage(
        {
          type: 'transcribe',
          audio: audioCopy.buffer,
          language,
          device: options.device ?? 'auto',
          wordAlignment: options.wordAlignment ?? true,
          modelId: options.modelId ?? DEFAULT_WHISPER_MODEL,
        },
        [audioCopy.buffer],
      )
    } catch (error) {
      cleanup()
      terminateWorker()
      reject(error instanceof Error ? error : new Error('Could not send audio to the transcription worker.'))
    }
  })
}
