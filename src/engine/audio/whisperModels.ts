/** Browser-ready Whisper checkpoints hosted on Hugging Face (all Apache-2.0). */

export type WhisperModelId = 'tiny' | 'base'

export const WHISPER_MODELS: Record<WhisperModelId, { id: string; label: string }> = {
  tiny: { id: 'Xenova/whisper-tiny', label: 'Fast · Whisper Tiny' },
  base: { id: 'onnx-community/whisper-base', label: 'Accurate · Whisper Base' },
}

export const DEFAULT_WHISPER_MODEL_ID: WhisperModelId = 'tiny'
export const DEFAULT_WHISPER_MODEL = WHISPER_MODELS[DEFAULT_WHISPER_MODEL_ID].id

export function isWhisperModelId(value: string): value is WhisperModelId {
  return value === 'tiny' || value === 'base'
}
