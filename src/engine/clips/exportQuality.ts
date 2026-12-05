export type ExportQuality = 'fast' | 'balanced' | 'high'

/** Encoding presets shared by every single-source ClipAnything MP4 export. */
export const EXPORT_QUALITY_SETTINGS: Record<ExportQuality, { preset: string; crf: number }> = {
  fast: { preset: 'ultrafast', crf: 26 },
  balanced: { preset: 'veryfast', crf: 23 },
  high: { preset: 'fast', crf: 19 },
}
