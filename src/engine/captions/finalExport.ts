import { FFmpeg } from '@ffmpeg/ffmpeg'
import coreURL from '@ffmpeg/core?url'
import wasmURL from '@ffmpeg/core/wasm?url'
import { cancellationError } from '../audio/uploadStatus'
import { ensureBundledFont, resolveBundledFont, SUBTITLE_FONT_DIR } from '../clips/subtitleFont'
import type { CaptionCue } from './generator'
import { captionsToCapiteAss } from './capiteAss'
import type { FinalCaptionSettings } from './finalStyles'

/**
 * Final burn-in for the automatic post-render editor. The input is the already
 * cropped clip, so no source crop is reapplied: only the chosen caption pixels
 * are added. The selected OFL font is fetched from the app bundle and written
 * into FFmpeg's virtual filesystem before libass runs, so the exported MP4 does
 * not depend on fonts installed on the viewer's machine.
 */

export type FinalExportRequest = {
  /** The rendered clip returned by downloadClipSegment, not the original file. */
  sourceBlob: Blob
  cues: CaptionCue[]
  settings: FinalCaptionSettings
  width: number
  height: number
  /** Clip duration in seconds, used for truthful progress and exact output length. */
  duration: number
  signal?: AbortSignal
  onProgress?: (fraction: number, status: string) => void
}

export type FinalExportResult = {
  blob: Blob
  width: number
  height: number
  fontFamily: string
}

/** Pure filter builder, exported so arg generation can be tested without WASM. */
export function buildFinalVideoFilter(width: number, height: number, assName: string | null, fontFamily: string): string {
  const scale = `scale=${Math.round(width)}:${Math.round(height)}:flags=lanczos`
  if (!assName) return scale
  const family = fontFamily.replace(/[':,]/g, '')
  return `${scale},subtitles=${assName}:fontsdir=${SUBTITLE_FONT_DIR}:force_style='FontName=${family}'`
}

/** Pure FFmpeg argument builder for the final captioned MP4. */
export function buildFinalExportArgs(options: {
  inputName: string
  outputName: string
  assName: string | null
  fontFamily: string
  width: number
  height: number
  duration: number
}): string[] {
  return [
    '-i',
    options.inputName,
    '-t',
    Math.max(0.1, options.duration).toFixed(3),
    '-map',
    '0:v:0',
    '-map',
    '0:a?',
    '-vf',
    buildFinalVideoFilter(options.width, options.height, options.assName, options.fontFamily),
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '160k',
    '-movflags',
    '+faststart',
    '-avoid_negative_ts',
    'make_zero',
    options.outputName,
  ]
}

export async function exportFinalCaptionedClip(request: FinalExportRequest): Promise<FinalExportResult> {
  const { sourceBlob, cues, settings, width, height, duration, signal, onProgress } = request
  const check = () => {
    if (signal?.aborted) throw cancellationError()
  }
  const report = (fraction: number, status: string) => {
    if (!signal?.aborted) onProgress?.(Math.min(1, Math.max(0, fraction)), status)
  }
  check()
  if (!(width > 0) || !(height > 0)) throw new Error('The clip frame size is unknown, so captions cannot be burned in.')

  const font = resolveBundledFont(settings.fontId)
  const assName = cues.length ? 'final-captions.ass' : null
  const assContent = assName
    ? captionsToCapiteAss(cues, { ...settings, fontFamily: font.family }, duration, width, height)
    : null
  const args = buildFinalExportArgs({
    inputName: 'clip-input.mp4',
    outputName: 'clip-final.mp4',
    assName,
    fontFamily: font.family,
    width,
    height,
    duration,
  })

  const ffmpeg = new FFmpeg()
  const onAbort = () => { ffmpeg.terminate() }
  signal?.addEventListener('abort', onAbort, { once: true })
  const onProgressEvent = ({ time }: { time: number }) => {
    const fraction = duration > 0 ? time / duration : 0
    report(0.12 + Math.min(1, Math.max(0, fraction)) * 0.84, 'Burning your captions into the video…')
  }

  try {
    report(0.02, 'Loading the local video processor…')
    await ffmpeg.load({ coreURL, wasmURL })
    check()
    if (assName && assContent) {
      report(0.05, `Preparing the ${font.label} font…`)
      const ready = await ensureBundledFont(ffmpeg, font)
      if (!ready) throw new Error(`The bundled ${font.label} font could not be loaded for export.`)
      await ffmpeg.writeFile(assName, new Uint8Array(new TextEncoder().encode(assContent)))
    }
    check()
    report(0.08, 'Preparing the rendered clip…')
    await ffmpeg.writeFile('clip-input.mp4', new Uint8Array(await sourceBlob.arrayBuffer()))
    check()
    ffmpeg.on('progress', onProgressEvent)
    report(0.12, 'Burning your captions into the video…')
    const exitCode = await ffmpeg.exec(args)
    check()
    if (exitCode !== 0) throw new Error('The final caption render failed. Please try again.')
    const data = await ffmpeg.readFile('clip-final.mp4')
    if (typeof data === 'string' || data.byteLength === 0) throw new Error('The final video was empty.')
    const bytes = new Uint8Array(data.byteLength)
    bytes.set(data)
    report(1, 'Your final video is ready.')
    return {
      blob: new Blob([bytes.buffer], { type: 'video/mp4' }),
      width,
      height,
      fontFamily: font.family,
    }
  } finally {
    ffmpeg.off('progress', onProgressEvent)
    signal?.removeEventListener('abort', onAbort)
    try { await ffmpeg.deleteFile('clip-input.mp4') } catch { /* ignore */ }
    try { await ffmpeg.deleteFile('clip-final.mp4') } catch { /* ignore */ }
    if (assName) {
      try { await ffmpeg.deleteFile(assName) } catch { /* ignore */ }
    }
    ffmpeg.terminate()
  }
}
