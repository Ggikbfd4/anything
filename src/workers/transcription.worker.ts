import { pipeline, env } from '@huggingface/transformers'
import type { InferenceBackend } from '../engine/ai/device'

env.allowRemoteModels = true
env.allowLocalModels = false
env.useBrowserCache = true

const ONNX_WASM_BASE_URL = 'https://pub-01bf0396b8c84b72a86c784886229b8b.r2.dev/onnx/'

const onnxWasm = env.backends.onnx.wasm

if (onnxWasm) {
  onnxWasm.wasmPaths = {
    mjs: `${ONNX_WASM_BASE_URL}ort-wasm-simd-threaded.asyncify.mjs`,
    wasm: `${ONNX_WASM_BASE_URL}ort-wasm-simd-threaded.asyncify.wasm`,
  }
}

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent) => void) | null
  postMessage: (message: unknown) => void
}

/** Default: the small multilingual Hugging Face checkpoint that loads on low-memory devices. */
export const DEFAULT_WHISPER_MODEL = 'Xenova/whisper-tiny'

const pipelines = new Map<string, any>()
let activeDevice: InferenceBackend = 'wasm'
let activeModel = DEFAULT_WHISPER_MODEL

const reportProgress = (status: string, extra: Record<string, unknown> = {}) => {
  workerScope.postMessage({ type: 'progress', data: { status, ...extra } })
}

function friendlyDownloadError(modelId: string, error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error)
  const lower = detail.toLowerCase()
  if (lower.includes('fetch') || lower.includes('network') || lower.includes('404') || lower.includes('failed to load')) {
    return new Error(
      `Could not download ${modelId} from Hugging Face. Check your connection and try again. ` +
      `The model is cached locally after the first successful download. (${detail})`,
    )
  }
  return new Error(detail)
}

async function loadWhisper(modelId: string, preference: InferenceBackend | 'auto') {
  const cachedGpu = pipelines.get(`${modelId}|webgpu`)
  const cachedWasm = pipelines.get(`${modelId}|wasm`)
  // An explicit WASM choice must never reuse a WebGPU pipeline: that would
  // report WASM while actually running on a cached GPU session.
  const cached = preference === 'wasm' ? cachedWasm : (cachedGpu ?? cachedWasm)
  if (cached) {
    activeDevice = cached === cachedGpu ? 'webgpu' : 'wasm'
    if (preference === 'webgpu' && activeDevice !== 'webgpu') {
      throw new Error('WebGPU Whisper is not available in this browser.')
    }
    return cached
  }

  const createPipeline = pipeline as any
  const progress_callback = (data: any) => reportProgress(data.status || 'Downloading Whisper modelâ€¦', {
    progress: data.progress, file: data.file, model: modelId,
  })

  if (preference !== 'wasm') {
    try {
      reportProgress('Loading Whisper with WebGPUâ€¦', { model: modelId })
      const gpu = await createPipeline('automatic-speech-recognition', modelId, {
        device: 'webgpu', progress_callback,
      })
      pipelines.set(`${modelId}|webgpu`, gpu)
      activeDevice = 'webgpu'
      return gpu
    } catch (error) {
      if (preference === 'webgpu') {
        throw friendlyDownloadError(modelId, error)
      }
      console.warn('Whisper WebGPU initialization failed; falling back to WASM.', error)
    }
  }

  reportProgress('Loading Whisper with WASMâ€¦', { model: modelId })
  try {
    const wasm = await createPipeline('automatic-speech-recognition', modelId, {
      device: 'wasm', progress_callback,
    })
    pipelines.set(`${modelId}|wasm`, wasm)
    activeDevice = 'wasm'
    return wasm
  } catch (error) {
    throw friendlyDownloadError(modelId, error)
  }
}

async function runTranscription(
  audio: Float32Array,
  language: string,
  wordAlignment: boolean,
  preference: InferenceBackend | 'auto',
  modelId: string,
) {
  const model = await loadWhisper(modelId, preference)
  activeModel = modelId
  const base = {
    sampling_rate: 16000,
    language,
    task: 'transcribe',
    chunk_length_s: 30,
    stride_length_s: 5,
  }
  if (wordAlignment) {
    try {
      const forced = await model(audio, { ...base, return_timestamps: 'word' })
      const words = (forced.chunks ?? []).filter(
        (chunk: any) => Array.isArray(chunk.timestamp) && chunk.timestamp[1] > chunk.timestamp[0],
      )
      if (words.length) return { ...forced, chunks: words, timingSource: 'forced' as const }
    } catch (error) {
      console.warn('Word-level alignment unavailable; falling back to segment timestamps.', error)
    }
  }
  const segmentResult = await model(audio, { ...base, return_timestamps: 'chunk' })
  return { ...segmentResult, timingSource: 'segment' as const }
}

workerScope.onmessage = async (event: MessageEvent) => {
  const message = event.data
  if (message.type === 'dispose') {
    pipelines.clear()
    return
  }
  if (message.type !== 'transcribe') return

  try {
    if (!(message.audio instanceof ArrayBuffer)) throw new Error('No audio was supplied to the transcription worker.')
    const audio = new Float32Array(message.audio)
    const preference: InferenceBackend | 'auto' = message.device === 'webgpu' || message.device === 'wasm' ? message.device : 'auto'
    const modelId = typeof message.modelId === 'string' && message.modelId
      ? message.modelId
      : DEFAULT_WHISPER_MODEL
    reportProgress('Transcribing audio locallyâ€¦', { model: modelId })
    let result: any
    try {
      result = await runTranscription(audio, message.language, Boolean(message.wordAlignment), preference, modelId)
    } catch (error) {
      if (activeDevice !== 'webgpu' || preference !== 'auto') throw error
      console.warn('Whisper WebGPU inference failed; retrying with WASM.', error)
      pipelines.delete(`${modelId}|webgpu`)
      activeDevice = 'wasm'
      result = await runTranscription(audio, message.language, Boolean(message.wordAlignment), 'wasm', modelId)
    }

    workerScope.postMessage({
      type: 'result',
      data: {
        text: result.text || '',
        chunks: (result.chunks || []).map((chunk: any) => {
          const timestamp = Array.isArray(chunk.timestamp) && chunk.timestamp.length >= 2
            ? [Number(chunk.timestamp[0]), Number(chunk.timestamp[1])]
            : null
          // Transformers.js usually emits one chunk per word for
          // `return_timestamps: 'word'`. Some exports nest words inside a
          // segment instead; preserve both shapes so forced timing is never
          // silently downgraded to estimated timing.
          const words = (Array.isArray(chunk.words) ? chunk.words : [])
            .map((word: any) => {
              const wordTimestamp = Array.isArray(word.timestamp) ? word.timestamp : [word.start, word.end]
              const start = Number(wordTimestamp?.[0])
              const end = Number(wordTimestamp?.[1])
              const text = String(word.text ?? '').trim()
              return text && Number.isFinite(start) && Number.isFinite(end) && end > start
                ? { text, start, end }
                : null
            })
            .filter(Boolean)
          return {
            text: String(chunk.text ?? ''),
            timestamp: timestamp && Number.isFinite(timestamp[0]) && Number.isFinite(timestamp[1]) ? timestamp : null,
            ...(words.length ? { words } : {}),
          }
        }),
        timingSource: result.timingSource ?? 'segment',
        device: activeDevice,
        model: activeModel,
      },
    })
  } catch (error) {
    workerScope.postMessage({
      type: 'error',
      message: error instanceof Error ? error.message : 'Unknown transcription error.',
    })
  }
}
