/**
 * Upload → transcript, using only local inference.
 *
 * This is the first-step AI tool: it probes a real WebGPU adapter/device,
 * extracts 16 kHz mono audio with FFmpeg.wasm, then runs Whisper in a worker.
 * WebGPU is used when the probe and the model both support it; WASM is the
 * fallback. Nothing is uploaded and every progress value comes from a real
 * stage or from the model's own download callback.
 */

import { FFmpeg } from '@ffmpeg/ffmpeg'
import coreURL from '@ffmpeg/core?url'
import wasmURL from '@ffmpeg/core/wasm?url'
import { detectDevice, describeBackend, resolveInferenceDevice, setDevicePreference } from './ai/device'
import type { DevicePreference, DeviceReport, InferenceBackend } from './ai/device'
import { cancellationError, modelProgressFraction } from './audio/uploadStatus'
import { extractAudioSamples } from './audio/extract'
import { transcribeAudio } from './audio/transcription'
import type { TranscriptionResult } from './audio/transcription'
import { DEFAULT_WHISPER_MODEL } from './audio/whisperModels'

export { isCancellation } from './audio/uploadStatus'

export type UploadPhase = 'device' | 'engine' | 'audio' | 'model' | 'done'

export type UploadTranscriptionProgress = {
  phase: UploadPhase
  status: string
  /** Only present when the stage reported a measured fraction (0..1). */
  fraction?: number
  file?: string
  model?: string
}

export type UploadTranscriptionResult = {
  transcription: TranscriptionResult
  deviceReport: DeviceReport
  backend: InferenceBackend
  backendLabel: string
  audioSeconds: number
  elapsedMs: number
  modelId: string
}

export type UploadTranscriptionOptions = {
  language: 'english' | 'arabic'
  device?: DevicePreference
  /** Hugging Face Whisper repository; defaults to the small browser-ready checkpoint. */
  modelId?: string
  onProgress?: (progress: UploadTranscriptionProgress) => void
  signal?: AbortSignal
}

export const DEFAULT_UPLOAD_MODEL = DEFAULT_WHISPER_MODEL

export async function transcribeUploadedVideo(
  file: File,
  options: UploadTranscriptionOptions,
): Promise<UploadTranscriptionResult> {
  const started = Date.now()
  const signal = options.signal
  const report = (progress: UploadTranscriptionProgress) => {
    if (!signal?.aborted) options.onProgress?.(progress)
  }
  const check = () => {
    if (signal?.aborted) throw cancellationError()
  }

  if (signal?.aborted) throw cancellationError()
  const preference = options.device ?? 'auto'
  const modelId = options.modelId ?? DEFAULT_UPLOAD_MODEL
  setDevicePreference(preference)

  report({ phase: 'device', status: 'Checking for a real WebGPU device…', fraction: 0.01 })
  const deviceReport = await detectDevice(true)
  check()
  const backend = resolveInferenceDevice(deviceReport)
  const backendLabel = describeBackend(deviceReport)
  report({
    phase: 'device',
    status: backend === 'webgpu' ? `WebGPU ready · ${deviceReport.adapterInfo?.vendor || 'GPU adapter'}` : `Using CPU/WASM · ${deviceReport.reason || 'no WebGPU device'}`,
    fraction: 0.04,
  })

  report({ phase: 'engine', status: 'Loading the local video processor…', fraction: 0.06 })
  const ffmpeg = new FFmpeg()
  const onAbort = () => { ffmpeg.terminate() }
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    await ffmpeg.load({ coreURL, wasmURL })
    check()
    const samples = await extractAudioSamples(ffmpeg, file, message => {
      report({ phase: 'audio', status: message, fraction: 0.14 })
    }, signal)
    check()
    const audioSeconds = samples.length / 16000
    report({
      phase: 'audio',
      status: `Audio ready · ${audioSeconds.toFixed(1)} s at 16 kHz mono`,
      fraction: 0.22,
    })

    report({ phase: 'model', status: `Loading ${modelId} on ${backend.toUpperCase()}…`, fraction: 0.26, model: modelId })
    let transcription: TranscriptionResult
    try {
      transcription = await transcribeAudio(samples, options.language, progress => {
        const fraction = modelProgressFraction(progress.progress)
        report({ phase: 'model', status: progress.status, fraction, file: progress.file, model: progress.model ?? modelId })
      }, signal, { device: backend, wordAlignment: true, modelId })
    } catch (error) {
      if (signal?.aborted) throw cancellationError()
      throw error
    }
    check()

    report({
      phase: 'done',
      status: transcription.timingSource === 'forced'
        ? 'Transcription complete with word-level timings.'
        : 'Transcription complete with segment timings.',
      fraction: 1,
    })
    return {
      transcription,
      deviceReport,
      backend,
      backendLabel,
      audioSeconds,
      elapsedMs: Date.now() - started,
      modelId,
    }
  } catch (error) {
    if (signal?.aborted) throw cancellationError()
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
    // Release the wasm heap and worker as soon as the transcript exists.
    ffmpeg.terminate()
  }
}
