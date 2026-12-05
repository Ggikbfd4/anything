import { FFmpeg } from '@ffmpeg/ffmpeg'
import { toBlobURL } from '@ffmpeg/util'

const FFMPEG_ASSETS_BASE_URL =
  'https://pub-01bf0396b8c84b72a86c784886229b8b.r2.dev'

export async function loadFFmpegFromR2(ffmpeg: FFmpeg): Promise<void> {
  const [coreURL, wasmURL] = await Promise.all([
    toBlobURL(`${FFMPEG_ASSETS_BASE_URL}/ffmpeg-core.js`, 'text/javascript'),
    toBlobURL(`${FFMPEG_ASSETS_BASE_URL}/ffmpeg-core.wasm`, 'application/wasm'),
  ])

  await ffmpeg.load({ coreURL, wasmURL })
}
