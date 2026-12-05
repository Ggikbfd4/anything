import type { FFmpeg } from '@ffmpeg/ffmpeg'

/**
 * FFmpeg.wasm ships libass but no fonts. Without a font file in its virtual
 * filesystem the `subtitles` filter exits successfully while drawing nothing,
 * which is why captions used to vanish from exported MP4s. Every selectable
 * font is bundled as an OFL file, fetched by the app and written into FFmpeg
 * before export, so the burned-in pixels do not depend on the viewer's system.
 */

export type BundledFont = {
  id: string
  family: string
  file: string
  label: string
  /** Fonts with Arabic glyph coverage; used to default the caption direction. */
  arabic?: boolean
}

export const BUNDLED_FONTS: ReadonlyArray<BundledFont> = [
  { id: 'noto-sans-arabic', family: 'Noto Sans Arabic', file: 'NotoSansArabic.ttf', label: 'Noto Sans Arabic', arabic: true },
  { id: 'cairo', family: 'Cairo', file: 'Cairo.ttf', label: 'Cairo', arabic: true },
  { id: 'roboto', family: 'Roboto', file: 'Roboto.ttf', label: 'Roboto' },
  { id: 'montserrat', family: 'Montserrat', file: 'Montserrat-700.ttf', label: 'Montserrat' },
  { id: 'inter', family: 'Inter', file: 'Inter-700.ttf', label: 'Inter' },
  { id: 'oswald', family: 'Oswald', file: 'Oswald.ttf', label: 'Oswald' },
  // Capite's display faces, vendored from Google Fonts under their OFL licences.
  { id: 'bebas-neue', family: 'Bebas Neue', file: 'BebasNeue-400.ttf', label: 'Bebas Neue' },
  { id: 'bangers', family: 'Bangers', file: 'Bangers-400.ttf', label: 'Bangers' },
  { id: 'plus-jakarta-sans', family: 'Plus Jakarta Sans', file: 'PlusJakartaSans-700.ttf', label: 'Plus Jakarta Sans' },
  { id: 'syne', family: 'Syne', file: 'Syne-700.ttf', label: 'Syne' },
  { id: 'playfair-display', family: 'Playfair Display', file: 'PlayfairDisplay-700.ttf', label: 'Playfair Display' },
  { id: 'orbitron', family: 'Orbitron', file: 'Orbitron-700.ttf', label: 'Orbitron' },
  { id: 'cinzel', family: 'Cinzel', file: 'Cinzel-700.ttf', label: 'Cinzel' },
  { id: 'jetbrains-mono', family: 'JetBrains Mono', file: 'JetBrainsMono-700.ttf', label: 'JetBrains Mono' },
  { id: 'poppins', family: 'Poppins', file: 'Poppins-700.ttf', label: 'Poppins' },
  { id: 'outfit', family: 'Outfit', file: 'Outfit-700.ttf', label: 'Outfit' },
  { id: 'permanent-marker', family: 'Permanent Marker', file: 'PermanentMarker-400.ttf', label: 'Permanent Marker' },
]

export const SUBTITLE_FONT_FILE = BUNDLED_FONTS[0].file
export const SUBTITLE_FONT_DIR = '/tmp'
export const SUBTITLE_FONT_FAMILY = BUNDLED_FONTS[0].family

export function resolveBundledFont(idOrFamily: string): BundledFont {
  const normalized = idOrFamily.trim().toLowerCase()
  return BUNDLED_FONTS.find(font =>
    font.id === normalized || font.family.toLowerCase() === normalized || font.file.toLowerCase() === normalized,
  ) ?? BUNDLED_FONTS[0]
}

/** The filter fragment shared by the first export and caption re-render. */
export function buildSubtitlesFilter(assName: string, family: string = SUBTITLE_FONT_FAMILY): string {
  return `subtitles=${assName}:fontsdir=${SUBTITLE_FONT_DIR}:force_style='FontName=${family.replace(/'/g, '')}'`
}

const fontLoaded = new WeakMap<FFmpeg, Set<string>>()

/** Writes one bundled font into an FFmpeg instance once. Returns false on failure. */
export async function ensureBundledFont(ffmpeg: FFmpeg, font: BundledFont): Promise<boolean> {
  const loaded = fontLoaded.get(ffmpeg) ?? new Set<string>()
  if (loaded.has(font.id)) return true
  try {
    const env = (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env
    const base = env?.BASE_URL ?? '/'
    const url = `${base.endsWith('/') ? base : `${base}/`}fonts/${font.file}`
    const response = await fetch(url)
    if (!response.ok) return false
    const bytes = new Uint8Array(await response.arrayBuffer())
    await ffmpeg.writeFile(`${SUBTITLE_FONT_DIR}/${font.file}`, bytes)
    loaded.add(font.id)
    fontLoaded.set(ffmpeg, loaded)
    return true
  } catch {
    return false
  }
}
