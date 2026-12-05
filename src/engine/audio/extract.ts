/** FFmpeg.wasm audio extraction for the ClipAnything upload transcription flow. */

import type { FFmpeg } from '@ffmpeg/ffmpeg'

let assetSequence = 0
const assetName = (prefix: string, extension: string) => `clipanything-${prefix}-${Date.now()}-${++assetSequence}.${extension}`

/** Extracts 16 kHz mono float samples with FFmpeg; temporary files are always removed. */
export async function extractAudioSamples(
  ffmpeg: FFmpeg,
  file: File,
  onStatus?: (message: string) => void,
  signal?: AbortSignal,
): Promise<Float32Array> {
  const inputName = assetName('audio-input', file.name.split('.').pop()?.toLowerCase() || 'mp4')
  const outputName = assetName('audio-pcm', 'f32')
  try {
    onStatus?.('Loading your video into the local processor…')
    await ffmpeg.writeFile(inputName, new Uint8Array(await file.arrayBuffer()))
    if (signal?.aborted) throw new Error('Transcription cancelled.')
    onStatus?.('Extracting 16 kHz mono audio…')
    const exitCode = await ffmpeg.exec(['-i', inputName, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', outputName])
    if (signal?.aborted) throw new Error('Transcription cancelled.')
    if (exitCode !== 0) throw new Error('Could not extract audio. Check that your video has an audio track.')
    const data = await ffmpeg.readFile(outputName)
    if (typeof data === 'string' || data.byteLength < 4) throw new Error('The extracted audio was empty.')
    const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
    if (buffer.byteLength % 4 !== 0) throw new Error('The extracted audio had an invalid format.')
    return new Float32Array(buffer)
  } finally {
    try { await ffmpeg.deleteFile(inputName) } catch { /* already removed */ }
    try { await ffmpeg.deleteFile(outputName) } catch { /* already removed */ }
  }
}
