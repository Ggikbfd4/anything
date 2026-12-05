import { env, pipeline } from '@huggingface/transformers'
import type { InferenceBackend } from '../engine/ai/device'

// The YOLOS object detector runs locally in this worker. Model files are cached
// by the browser after the first download; no video frames are sent to a server.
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

type DevicePreference = InferenceBackend | 'auto'
type ObjectRequest = { type: 'detect-objects'; id: number; time: number; image: Blob; device?: DevicePreference }
type WorkerMessage = ObjectRequest | { type: 'dispose' }

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerMessage>) => void) | null
  postMessage: (message: unknown) => void
}

const MODEL_ID = 'Xenova/yolos-tiny'
let objectDetector: any = null
let objectLoading: Promise<any> | null = null
let devicePreference: DevicePreference = 'auto'

function loadObjectDetector(): Promise<any> {
  if (objectDetector) return Promise.resolve(objectDetector)
  if (objectLoading) return objectLoading
  const promise = (async () => {
    const createPipeline = pipeline as any
    const progress_callback = (data: any) => scope.postMessage({
      type: 'model-progress',
      status: data.status ?? `Downloading ${MODEL_ID}`,
      progress: data.progress,
      file: data.file,
      model: MODEL_ID,
    })
    if (devicePreference !== 'wasm') {
      try {
        scope.postMessage({ type: 'status', status: `Loading ${MODEL_ID} with WebGPUâ€¦` })
        const model = await createPipeline('object-detection', MODEL_ID, { device: 'webgpu', progress_callback })
        objectDetector = model
        return model
      } catch (error) {
        console.warn(`${MODEL_ID} WebGPU initialization failed; falling back to WASM.`, error)
        if (devicePreference === 'webgpu') throw error
      }
    }
    scope.postMessage({ type: 'status', status: `Loading ${MODEL_ID} with WASMâ€¦` })
    const model = await createPipeline('object-detection', MODEL_ID, { device: 'wasm', progress_callback })
    objectDetector = model
    return model
  })().finally(() => { objectLoading = null })
  objectLoading = promise
  return promise
}

async function toRawImage(imageBlob: Blob) {
  const { RawImage } = await import('@huggingface/transformers')
  return (RawImage as any).fromBlob(imageBlob)
}

async function detectObjects(imageBlob: Blob) {
  const image = await toRawImage(imageBlob)
  const model = await loadObjectDetector()
  const device: InferenceBackend = devicePreference === 'webgpu' ? 'webgpu' : 'wasm'
  try {
    return { detections: await model(image, { threshold: 0.22 }), device }
  } catch (error) {
    if (device !== 'webgpu' || devicePreference === 'webgpu') throw error
    console.warn('YOLOS-Tiny WebGPU inference failed; retrying with WASM.', error)
    objectDetector = null
    objectLoading = null
    devicePreference = 'wasm'
    try {
      const fallback = await loadObjectDetector()
      return { detections: await fallback(image, { threshold: 0.22 }), device: 'wasm' as const }
    } finally {
      devicePreference = 'auto'
    }
  }
}

scope.onmessage = async event => {
  const message = event.data
  if (message.type === 'dispose') {
    try { objectDetector?.dispose?.() } catch { /* ignore dispose errors */ }
    objectDetector = null
    objectLoading = null
    return
  }
  if (message.device === 'webgpu' || message.device === 'wasm' || message.device === 'auto') {
    devicePreference = message.device
  }
  try {
    const result = await detectObjects(message.image)
    scope.postMessage({
      type: 'objects-result',
      id: message.id,
      time: message.time,
      device: result.device,
      detections: (result.detections as Array<{ label: string; score: number; box: { xmin: number; ymin: number; xmax: number; ymax: number } }>)
        .slice(0, 20).map(item => ({ label: item.label, score: item.score, box: item.box })),
    })
  } catch (error) {
    scope.postMessage({
      type: 'objects-error',
      id: message.id,
      message: error instanceof Error ? error.message : 'Local object detection failed.',
    })
  }
}
