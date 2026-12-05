export type ClipAspectRatio = 'original' | '9:16' | '16:9' | '4:5' | '1:1'
export type CropMode = 'center' | 'smart' | 'manual'
export type NormalizedCenter = { x: number; y: number }
export type CropKeyframe = { time: number; x: number; y: number }

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const even = (value: number) => Math.max(2, Math.floor(value / 2) * 2)

function outputDimensions(aspectRatio: ClipAspectRatio): string | null {
  if (aspectRatio === 'original') return null
  if (aspectRatio === '9:16') return '1080:1920'
  if (aspectRatio === '16:9') return '1920:1080'
  if (aspectRatio === '4:5') return '1080:1350'
  return '1080:1080'
}

export type CropGeometry = { cropWidth: number; cropHeight: number; maxX: number; maxY: number; output: string }
export function getCropGeometry(sourceWidth: number, sourceHeight: number, aspectRatio: ClipAspectRatio): CropGeometry | null {
  const output = outputDimensions(aspectRatio)
  if (!output || sourceWidth < 2 || sourceHeight < 2) return null
  const targetRatio = aspectRatio === '9:16' ? 9 / 16 : aspectRatio === '16:9' ? 16 / 9 : aspectRatio === '4:5' ? 4 / 5 : 1
  const sourceRatio = sourceWidth / sourceHeight
  let cropWidth = sourceWidth
  let cropHeight = sourceHeight
  if (sourceRatio > targetRatio) cropWidth = even(sourceHeight * targetRatio)
  else cropHeight = even(sourceWidth / targetRatio)
  return {
    cropWidth, cropHeight,
    maxX: Math.max(0, sourceWidth - cropWidth),
    maxY: Math.max(0, sourceHeight - cropHeight),
    output,
  }
}

/** Static crop, with normalized source-frame center coordinates. */
export function buildCropFilter(
  sourceWidth: number, sourceHeight: number, aspectRatio: ClipAspectRatio,
  center: NormalizedCenter = { x: 0.5, y: 0.5 },
): string | null {
  const geometry = getCropGeometry(sourceWidth, sourceHeight, aspectRatio)
  if (!geometry) return null
  // Clamp both ends of the range. Failing to clamp the lower end produced
  // negative crop offsets for edge-centred subjects, which FFmpeg rejects.
  const x = even(clamp(center.x, 0, 1) * sourceWidth - geometry.cropWidth / 2)
  const y = even(clamp(center.y, 0, 1) * sourceHeight - geometry.cropHeight / 2)
  const cropX = clamp(x, 0, geometry.maxX)
  const cropY = clamp(y, 0, geometry.maxY)
  return `crop=${geometry.cropWidth}:${geometry.cropHeight}:${cropX}:${cropY},scale=${geometry.output}:flags=lanczos,setsar=1`
}

function expressionForKeyframes(points: CropKeyframe[], axis: 'x' | 'y', sourceSize: number, cropSize: number, maxOffset: number) {
  if (!points.length) return String(Math.floor(maxOffset / 2))
  const values = points.map(point => ({
    time: Math.max(0, point.time),
    // Even crop offsets keep yuv420 chroma aligned at every interpolated frame.
    offset: even(Math.round(clamp(point[axis], 0, 1) * sourceSize - cropSize / 2)),
  }))
  const safe = values.map(item => ({ ...item, offset: clamp(item.offset, 0, even(maxOffset)) }))
  if (safe.length === 1) return String(even(safe[0].offset))
  let expression = String(even(safe[safe.length - 1].offset))
  for (let index = safe.length - 2; index >= 0; index -= 1) {
    const a = safe[index]
    const b = safe[index + 1]
    const span = Math.max(0.001, b.time - a.time)
    const linear = `${a.offset}+(${b.offset - a.offset})*(t-${a.time.toFixed(3)})/${span.toFixed(3)}`
    expression = `if(lt(t\\,${b.time.toFixed(3)})\\,${linear}\\,${expression})`
  }
  return `max(0\\,min(${maxOffset}\\,${expression}))`
}

/** Animated crop filter. Keyframe times are clip-local seconds and are interpolated every frame. */
export function buildAnimatedCropFilter(
  sourceWidth: number, sourceHeight: number, aspectRatio: ClipAspectRatio, keyframes: CropKeyframe[],
): string | null {
  const geometry = getCropGeometry(sourceWidth, sourceHeight, aspectRatio)
  if (!geometry) return null
  if (!keyframes.length) return buildCropFilter(sourceWidth, sourceHeight, aspectRatio)
  const x = expressionForKeyframes(keyframes, 'x', sourceWidth, geometry.cropWidth, geometry.maxX)
  const y = expressionForKeyframes(keyframes, 'y', sourceHeight, geometry.cropHeight, geometry.maxY)
  return `crop=${geometry.cropWidth}:${geometry.cropHeight}:'${x}':'${y}',scale=${geometry.output}:flags=lanczos,setsar=1`
}

/**
 * Optional "fit whole frame" mode. It uses one video stream only: the original
 * frame is scaled down uniformly and placed on a plain canvas. No split, no
 * duplicated footage, no blurred copy and no side-by-side composition.
 */
export function buildFitFilter(sourceWidth: number, sourceHeight: number, aspectRatio: ClipAspectRatio): string | null {
  const output = outputDimensions(aspectRatio)
  if (!output || sourceWidth < 2 || sourceHeight < 2) return null
  const [width, height] = output.split(':').map(Number)
  return `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`
}
