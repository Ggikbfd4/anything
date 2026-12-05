/**
 * Capite caption style catalogue.
 *
 * The data below is Capite's own `caption-styles.config.json` (MIT licensed,
 * https://github.com/muneebkhan08/Capite). It is kept verbatim so the style
 * gallery, the editor preview and the server-side ASS renderer all describe the
 * same 27 templates: same fonts, colours, outline sizes and animation engines.
 */

export type CapiteCategory = 'trending' | 'clean-tech' | 'editorial-film' | 'pop-expressive'
export type CapiteAnimation = 'highlight' | 'karaoke' | 'scale' | 'bounce' | 'pop' | 'glow' | 'box'
export type TextCasing = 'default' | 'uppercase' | 'title' | 'original'
export type WeightTransition = 'none' | 'light-to-bold' | 'bold-to-light'
export type FontWeightOption = 'default' | 'light' | 'regular' | 'medium' | 'bold' | 'extra-bold'

export type CapiteStyleConfig = {
  id: string
  name: string
  category: CapiteCategory
  description: string
  fontName: string
  fontNameFallback: string
  fontSize: number
  primaryColor: string
  highlightColor: string
  outlineColor: string
  shadowColor: string
  shadowAlpha: number
  outlineSize: number
  shadowDepth: number
  bold: boolean
  italic: boolean
  letterSpacing: number
  wordSpacing: number
  animationType: CapiteAnimation
  previewText: string
  bestFor: string
}

export const CAPITE_STYLE_CONFIGS = {
  'hormozi': {
    id: "hormozi",
    name: "Hormozi",
    category: "trending",
    description: "Bold cyan highlights with thick outline",
    fontName: "Montserrat",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 105,
    primaryColor: "#FFFFFF",
    highlightColor: "#00FFFF",
    outlineColor: "#000000",
    shadowColor: "#000000",
    shadowAlpha: 128,
    outlineSize: 5,
    shadowDepth: 4.5,
    bold: true,
    italic: false,
    letterSpacing: 0,
    wordSpacing: 100,
    animationType: "highlight",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "Business & motivation",
  },
  'mrbeast': {
    id: "mrbeast",
    name: "MrBeast",
    category: "trending",
    description: "Yellow text with orange highlights and extra thick outline",
    fontName: "Bebas Neue",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 120,
    primaryColor: "#FFFF00",
    highlightColor: "#FF6600",
    outlineColor: "#000000",
    shadowColor: "#000000",
    shadowAlpha: 0,
    outlineSize: 8,
    shadowDepth: 6,
    bold: true,
    italic: false,
    letterSpacing: 0,
    wordSpacing: 100,
    animationType: "highlight",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "Gaming & entertainment",
  },
  'crimson-pop': {
    id: "crimson-pop",
    name: "Crimson Pop",
    category: "trending",
    description: "Active word red highlight box with crisp typography",
    fontName: "Montserrat",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 105,
    primaryColor: "#FFFFFF",
    highlightColor: "#E11D48",
    outlineColor: "#000000",
    shadowColor: "#000000",
    shadowAlpha: 0,
    outlineSize: 10,
    shadowDepth: 0,
    bold: true,
    italic: false,
    letterSpacing: 0.5,
    wordSpacing: 105,
    animationType: "box",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "High impact hooks, story reels & viral shorts",
  },
  'podcast-hook': {
    id: "podcast-hook",
    name: "Podcast Viral",
    category: "trending",
    description: "Electric lime pop on modern grotesque sans, inspired by DOAC & top podcasts",
    fontName: "Plus Jakarta Sans",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 108,
    primaryColor: "#FFFFFF",
    highlightColor: "#D4FF00",
    outlineColor: "#0F172A",
    shadowColor: "#000000",
    shadowAlpha: 160,
    outlineSize: 5.5,
    shadowDepth: 4.5,
    bold: true,
    italic: false,
    letterSpacing: -0.5,
    wordSpacing: 100,
    animationType: "pop",
    previewText: "THIS CHANGED MY ENTIRE LIFE",
    bestFor: "Podcasts, interviews, founder stories & talking-head insights",
  },
  'wealth-hustle': {
    id: "wealth-hustle",
    name: "Fintech & Wealth",
    category: "trending",
    description: "Pure white typography with vibrant cash emerald green highlights",
    fontName: "Montserrat",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 110,
    primaryColor: "#FFFFFF",
    highlightColor: "#00E676",
    outlineColor: "#000000",
    shadowColor: "#000000",
    shadowAlpha: 180,
    outlineSize: 6.5,
    shadowDepth: 5,
    bold: true,
    italic: false,
    letterSpacing: 0.5,
    wordSpacing: 105,
    animationType: "scale",
    previewText: "HOW TO BUILD REAL WEALTH",
    bestFor: "Finance, crypto, real estate & business mindset reels",
  },
  'magnates-mystery': {
    id: "magnates-mystery",
    name: "Dark Documentary",
    category: "editorial-film",
    description: "Dramatic high-contrast serif with dossier hazard gold highlights",
    fontName: "Cinzel",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 102,
    primaryColor: "#F8F6F0",
    highlightColor: "#F59E0B",
    outlineColor: "#0A0A0A",
    shadowColor: "#000000",
    shadowAlpha: 200,
    outlineSize: 4.5,
    shadowDepth: 6,
    bold: true,
    italic: false,
    letterSpacing: 1.5,
    wordSpacing: 110,
    animationType: "highlight",
    previewText: "THE UNTOLD STORY BEHIND IT",
    bestFor: "Investigative video essays, mysteries & historical true crime",
  },
  'typewriter-vibe': {
    id: "typewriter-vibe",
    name: "Submagic Storyteller",
    category: "pop-expressive",
    description: "Aesthetic typewriter rhythm with warm coral highlight wipe",
    fontName: "JetBrains Mono",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 98,
    primaryColor: "#FFFDF7",
    highlightColor: "#FB7185",
    outlineColor: "#292524",
    shadowColor: "#000000",
    shadowAlpha: 120,
    outlineSize: 4,
    shadowDepth: 3,
    bold: true,
    italic: false,
    letterSpacing: 0,
    wordSpacing: 100,
    animationType: "karaoke",
    previewText: "SOMEDAY YOU WILL UNDERSTAND WHY",
    bestFor: "Storytelling, BookTok, personal journals & poetry",
  },
  'dark-psychology': {
    id: "dark-psychology",
    name: "Dark Psychology",
    category: "pop-expressive",
    description: "Cold technical typography with sinister blood red glow",
    fontName: "Orbitron",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 96,
    primaryColor: "#F1F5F9",
    highlightColor: "#DC2626",
    outlineColor: "#050505",
    shadowColor: "#DC2626",
    shadowAlpha: 90,
    outlineSize: 5.5,
    shadowDepth: 7,
    bold: true,
    italic: false,
    letterSpacing: 1,
    wordSpacing: 105,
    animationType: "glow",
    previewText: "THEY NEVER SAW THIS COMING",
    bestFor: "Stoic philosophy, dark psychology & thriller hooks",
  },
  'classic': {
    id: "classic",
    name: "Classic",
    category: "trending",
    description: "Executive grotesque with warm amber gold highlights",
    fontName: "Plus Jakarta Sans",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 105,
    primaryColor: "#FFFFFF",
    highlightColor: "#F59E0B",
    outlineColor: "#18181B",
    shadowColor: "#000000",
    shadowAlpha: 150,
    outlineSize: 5,
    shadowDepth: 3.5,
    bold: true,
    italic: false,
    letterSpacing: 0.5,
    wordSpacing: 100,
    animationType: "highlight",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "Modern viral & brand reels",
  },
  'ali-abdaal': {
    id: "ali-abdaal",
    name: "Ali Abdaal",
    category: "clean-tech",
    description: "Clean neo-grotesque with bright highlighter yellow accent",
    fontName: "Inter",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 100,
    primaryColor: "#F8FAFC",
    highlightColor: "#FFDE59",
    outlineColor: "#0F172A",
    shadowColor: "#000000",
    shadowAlpha: 120,
    outlineSize: 4,
    shadowDepth: 3.5,
    bold: true,
    italic: false,
    letterSpacing: 0.5,
    wordSpacing: 100,
    animationType: "pop",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "Productivity, podcasts & tech",
  },
  'vox': {
    id: "vox",
    name: "Vox Explainer",
    category: "editorial-film",
    description: "Punchy structural sans with bold gold contrast",
    fontName: "Syne",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 105,
    primaryColor: "#FFFFFF",
    highlightColor: "#FFE600",
    outlineColor: "#000000",
    shadowColor: "#000000",
    shadowAlpha: 160,
    outlineSize: 5.5,
    shadowDepth: 4,
    bold: true,
    italic: false,
    letterSpacing: 0.5,
    wordSpacing: 100,
    animationType: "highlight",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "Video essays & documentaries",
  },
  'luxury': {
    id: "luxury",
    name: "Iman Luxury",
    category: "editorial-film",
    description: "Editorial serif with champagne text and warm gold highlights",
    fontName: "Playfair Display",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 102,
    primaryColor: "#FBF7F0",
    highlightColor: "#E5B869",
    outlineColor: "#1A1A1A",
    shadowColor: "#000000",
    shadowAlpha: 140,
    outlineSize: 4,
    shadowDepth: 3.5,
    bold: true,
    italic: true,
    letterSpacing: 1,
    wordSpacing: 105,
    animationType: "scale",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "Luxury, finance & mindset",
  },
  'cyberpunk': {
    id: "cyberpunk",
    name: "Cyberpunk Neon",
    category: "pop-expressive",
    description: "Futuristic techno sans with glowing cyan and hot pink neon",
    fontName: "Orbitron",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 96,
    primaryColor: "#00F0FF",
    highlightColor: "#FF007F",
    outlineColor: "#050515",
    shadowColor: "#00F0FF",
    shadowAlpha: 80,
    outlineSize: 5,
    shadowDepth: 6,
    bold: true,
    italic: false,
    letterSpacing: 2,
    wordSpacing: 100,
    animationType: "glow",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "AI, tech, crypto & gaming",
  },
  'cinema-noir': {
    id: "cinema-noir",
    name: "Cinema Noir",
    category: "editorial-film",
    description: "Majestic Roman serif with crimson flame highlight and dark shadow",
    fontName: "Cinzel",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 98,
    primaryColor: "#E2E8F0",
    highlightColor: "#E11D48",
    outlineColor: "#0A0A0A",
    shadowColor: "#000000",
    shadowAlpha: 200,
    outlineSize: 4.5,
    shadowDepth: 5,
    bold: true,
    italic: false,
    letterSpacing: 2.5,
    wordSpacing: 105,
    animationType: "highlight",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "True crime, history & drama",
  },
  'terminal': {
    id: "terminal",
    name: "Code Terminal",
    category: "clean-tech",
    description: "Crisp monospace with matrix green glow",
    fontName: "JetBrains Mono",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 92,
    primaryColor: "#CBD5E1",
    highlightColor: "#22C55E",
    outlineColor: "#020617",
    shadowColor: "#16A34A",
    shadowAlpha: 100,
    outlineSize: 4,
    shadowDepth: 4,
    bold: true,
    italic: false,
    letterSpacing: 0,
    wordSpacing: 100,
    animationType: "pop",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "Coding tutorials & dev content",
  },
  'creator-pop': {
    id: "creator-pop",
    name: "Creator Pop",
    category: "pop-expressive",
    description: "Punchy rounded bold sans with electric purple accents",
    fontName: "Poppins",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 105,
    primaryColor: "#FFFFFF",
    highlightColor: "#A855F7",
    outlineColor: "#000000",
    shadowColor: "#000000",
    shadowAlpha: 160,
    outlineSize: 6,
    shadowDepth: 4.5,
    bold: true,
    italic: false,
    letterSpacing: 0,
    wordSpacing: 100,
    animationType: "pop",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "High-retention shorts & comedy",
  },
  'warm-pastel': {
    id: "warm-pastel",
    name: "Warm Pastel",
    category: "editorial-film",
    description: "Gentle oat and warm coral tones with soft diffuse shadow",
    fontName: "Outfit",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 102,
    primaryColor: "#FFFBF5",
    highlightColor: "#FF8A65",
    outlineColor: "#2D2321",
    shadowColor: "#1A0E0B",
    shadowAlpha: 90,
    outlineSize: 3.5,
    shadowDepth: 4,
    bold: true,
    italic: false,
    letterSpacing: 1,
    wordSpacing: 100,
    animationType: "scale",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "Vlogs, wellness, food & ASMR",
  },
  'urban-rebel': {
    id: "urban-rebel",
    name: "Urban Rebel",
    category: "pop-expressive",
    description: "Raw handwritten marker with caution yellow highlight and deep stroke",
    fontName: "Permanent Marker",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 96,
    primaryColor: "#F8FAFC",
    highlightColor: "#FACC15",
    outlineColor: "#000000",
    shadowColor: "#000000",
    shadowAlpha: 180,
    outlineSize: 6,
    shadowDepth: 5,
    bold: false,
    italic: false,
    letterSpacing: 1.5,
    wordSpacing: 100,
    animationType: "bounce",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "Fitness, sports & motivation",
  },
  'nordic-clean': {
    id: "nordic-clean",
    name: "Nordic Clean",
    category: "clean-tech",
    description: "Swiss executive minimalism with dimmed inactive focus reading",
    fontName: "Inter",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 104,
    primaryColor: "#94A3B8",
    highlightColor: "#FFFFFF",
    outlineColor: "#000000",
    shadowColor: "#000000",
    shadowAlpha: 120,
    outlineSize: 4,
    shadowDepth: 3,
    bold: true,
    italic: false,
    letterSpacing: -0.5,
    wordSpacing: 100,
    animationType: "highlight",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "SaaS launches & keynotes",
  },
  'kapwing-viral': {
    id: "kapwing-viral",
    name: "Kapwing Viral",
    category: "trending",
    description: "High-contrast bright yellow highlights with punchy spring pop",
    fontName: "Montserrat",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 110,
    primaryColor: "#FFFFFF",
    highlightColor: "#FACC15",
    outlineColor: "#000000",
    shadowColor: "#000000",
    shadowAlpha: 140,
    outlineSize: 6.5,
    shadowDepth: 4,
    bold: true,
    italic: false,
    letterSpacing: 0.5,
    wordSpacing: 105,
    animationType: "pop",
    previewText: "STOP SCROLLING RIGHT NOW",
    bestFor: "Viral shorts, hooks & high-energy content",
  },
  'neon-cyber': {
    id: "neon-cyber",
    name: "Neon Cyber",
    category: "clean-tech",
    description: "Electric cyan with radioactive green pulse and glowing neon",
    fontName: "Orbitron",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 100,
    primaryColor: "#00F0FF",
    highlightColor: "#39FF14",
    outlineColor: "#0A0A1A",
    shadowColor: "#00F0FF",
    shadowAlpha: 120,
    outlineSize: 5,
    shadowDepth: 6,
    bold: true,
    italic: false,
    letterSpacing: 1.2,
    wordSpacing: 105,
    animationType: "glow",
    previewText: "THE FUTURE IS HERE",
    bestFor: "AI demos, tech tutorials & gaming reels",
  },
  'retro-glitch': {
    id: "retro-glitch",
    name: "Retro Glitch",
    category: "pop-expressive",
    description: "Vivid hot magenta and electric yellow with spring bounce",
    fontName: "Bebas Neue",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 115,
    primaryColor: "#FF007F",
    highlightColor: "#FFE600",
    outlineColor: "#050510",
    shadowColor: "#000000",
    shadowAlpha: 160,
    outlineSize: 7,
    shadowDepth: 5,
    bold: true,
    italic: false,
    letterSpacing: 0.8,
    wordSpacing: 100,
    animationType: "bounce",
    previewText: "GLITCH IN THE MATRIX",
    bestFor: "Entertainment, memes & fast pacing",
  },
  'cinema-gold': {
    id: "cinema-gold",
    name: "Cinema Gold",
    category: "editorial-film",
    description: "Luxurious crisp white with metallic gold zoom highlight",
    fontName: "Playfair Display",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 98,
    primaryColor: "#F8FAFC",
    highlightColor: "#FFD700",
    outlineColor: "#0B0C10",
    shadowColor: "#B8860B",
    shadowAlpha: 80,
    outlineSize: 4,
    shadowDepth: 4.5,
    bold: true,
    italic: true,
    letterSpacing: 1.5,
    wordSpacing: 110,
    animationType: "scale",
    previewText: "THE SECRET TO SUCCESS",
    bestFor: "Documentary, finance, podcasts & luxury",
  },
  'tiktok-hype': {
    id: "tiktok-hype",
    name: "TikTok Hype",
    category: "trending",
    description: "Bold white typography with active word red pill box highlight",
    fontName: "Poppins",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 105,
    primaryColor: "#FFFFFF",
    highlightColor: "#EF4444",
    outlineColor: "#000000",
    shadowColor: "#000000",
    shadowAlpha: 0,
    outlineSize: 9,
    shadowDepth: 0,
    bold: true,
    italic: false,
    letterSpacing: 0.5,
    wordSpacing: 105,
    animationType: "box",
    previewText: "WATCH UNTIL THE END",
    bestFor: "Trending TikTok challenges & retention hooks",
  },
  'karaoke': {
    id: "karaoke",
    name: "Karaoke",
    category: "pop-expressive",
    description: "Color wipe animation from left to right",
    fontName: "Montserrat",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 105,
    primaryColor: "#FFFFFF",
    highlightColor: "#0080FF",
    outlineColor: "#000000",
    shadowColor: "#000000",
    shadowAlpha: 128,
    outlineSize: 4,
    shadowDepth: 3,
    bold: true,
    italic: false,
    letterSpacing: 0,
    wordSpacing: 100,
    animationType: "karaoke",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "Music & sing-alongs",
  },
  'minimal': {
    id: "minimal",
    name: "Minimal",
    category: "clean-tech",
    description: "Mature Swiss minimalism with subtle platinum scaling",
    fontName: "Inter",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 105,
    primaryColor: "#F8FAFC",
    highlightColor: "#FFFFFF",
    outlineColor: "#0F172A",
    shadowColor: "#000000",
    shadowAlpha: 110,
    outlineSize: 3.5,
    shadowDepth: 3,
    bold: true,
    italic: false,
    letterSpacing: 0.5,
    wordSpacing: 100,
    animationType: "scale",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "Professional & executive",
  },
  'bounce': {
    id: "bounce",
    name: "Bounce",
    category: "pop-expressive",
    description: "Playful bounce animation with bright colors",
    fontName: "Bangers",
    fontNameFallback: "IBM Plex Sans",
    fontSize: 110,
    primaryColor: "#00FF88",
    highlightColor: "#FF00FF",
    outlineColor: "#000000",
    shadowColor: "#000000",
    shadowAlpha: 0,
    outlineSize: 5,
    shadowDepth: 5,
    bold: true,
    italic: false,
    letterSpacing: 0,
    wordSpacing: 100,
    animationType: "bounce",
    previewText: "MOVE ME UP OR DOWN",
    bestFor: "Fun & energetic",
  },
} as const satisfies Record<string, CapiteStyleConfig>

export type CapiteStyleId = keyof typeof CAPITE_STYLE_CONFIGS

/** Capite's own catalogue order, used by its style picker. */
export const CAPITE_STYLE_IDS = Object.keys(CAPITE_STYLE_CONFIGS) as CapiteStyleId[]

export const DEFAULT_CAPITE_STYLE: CapiteStyleId = 'hormozi'
export const DEFAULT_CAPTION_POSITION = 10
/** Capite's documented template range. */
export const CAPTION_POSITION_MIN = 5
export const CAPTION_POSITION_MAX = 50
/** The editor lets the caption be dragged anywhere while template defaults stay Capite's. */
export const CAPTION_EDITOR_POSITION_MIN = 2
export const CAPTION_EDITOR_POSITION_MAX = 90
export const CAPTION_EDITOR_X_MIN = 0.1
export const CAPTION_EDITOR_X_MAX = 0.9

export const CAPITE_CATEGORIES: ReadonlyArray<{ id: CapiteCategory | 'all'; label: string }> = [
  { id: 'all', label: 'All styles' },
  { id: 'trending', label: 'Trending' },
  { id: 'clean-tech', label: 'Clean & Tech' },
  { id: 'editorial-film', label: 'Editorial & Film' },
  { id: 'pop-expressive', label: 'Pop & Expressive' },
]

export function isCapiteStyle(id: string | null | undefined): id is CapiteStyleId {
  return Boolean(id && id in CAPITE_STYLE_CONFIGS)
}

export function capiteStyle(id: string | null | undefined): CapiteStyleConfig | null {
  return id && id in CAPITE_STYLE_CONFIGS
    ? CAPITE_STYLE_CONFIGS[id as CapiteStyleId]
    : null
}

export function resolveCapiteStyle(id: string | null | undefined): CapiteStyleConfig {
  return capiteStyle(id) ?? CAPITE_STYLE_CONFIGS[DEFAULT_CAPITE_STYLE]
}

export function capiteStyleLabel(id: string | null | undefined): string {
  return capiteStyle(id)?.name ?? 'No captions'
}

/** Capite previews are rendered at a 180px phone width against a 1080px video. */
export function capitePreviewMetrics(style: CapiteStyleConfig, phoneWidth = 180) {
  const scale = phoneWidth / 1080
  return {
    scale,
    fontSize: Math.round(style.fontSize * scale * 10) / 10,
    outlineSize: Math.round(style.outlineSize * scale * 10) / 10,
    shadowDepth: Math.round(style.shadowDepth * scale * 10) / 10,
    letterSpacing: Math.round(style.letterSpacing * scale * 10) / 10,
  }
}

/**
 * An 8-direction continuous text-shadow stroke. This is Capite's own preview
 * technique for matching libass' glyph stroke, not a new approximation.
 */
export function buildLibassTextShadow(
  outlineColor: string,
  outlineSize: number,
  shadowDepth: number,
  isGlow?: boolean,
  glowColor?: string,
): string {
  if (!outlineColor || outlineColor.toLowerCase() === 'none' || outlineSize <= 0) {
    return shadowDepth > 0 ? `0 ${shadowDepth}px ${shadowDepth * 2}px rgba(0,0,0,0.5)` : 'none'
  }
  const r = outlineSize
  const diag = Number((r * 0.7071).toFixed(2))
  const shadows = [
    `${r}px 0 0 ${outlineColor}`,
    `-${r}px 0 0 ${outlineColor}`,
    `0 ${r}px 0 ${outlineColor}`,
    `0 -${r}px 0 ${outlineColor}`,
    `${diag}px ${diag}px 0 ${outlineColor}`,
    `-${diag}px ${diag}px 0 ${outlineColor}`,
    `${diag}px -${diag}px 0 ${outlineColor}`,
    `-${diag}px -${diag}px 0 ${outlineColor}`,
    `0 ${shadowDepth}px ${shadowDepth * 2}px rgba(0,0,0,0.6)`,
  ]
  if (isGlow && glowColor && glowColor.toLowerCase() !== 'none') {
    shadows.push(`0 0 ${Math.max(shadowDepth * 2, 8)}px ${glowColor}`)
    shadows.push(`0 0 ${Math.max(shadowDepth * 4, 16)}px ${glowColor}`)
  }
  return shadows.join(', ')
}

export function formatWordCasing(word: string, casing: TextCasing | null | undefined): string {
  switch (casing) {
    case 'title':
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
    case 'original':
      return word
    case 'uppercase':
    case 'default':
    default:
      return word.toUpperCase()
  }
}

export function resolveFontWeight(style: CapiteStyleConfig, option: FontWeightOption | null | undefined): number {
  switch (option) {
    case 'light': return 300
    case 'regular': return 400
    case 'medium': return 500
    case 'bold': return 700
    case 'extra-bold': return 900
    default: return style.bold ? 700 : 400
  }
}

export function isBoxStyle(style: CapiteStyleConfig): boolean {
  return style.animationType === 'box' || style.id === 'crimson-pop'
}

/** The transform Capite's preview applies to the active word. */
export function activeWordTransform(style: CapiteStyleConfig): string {
  switch (style.animationType) {
    case 'bounce': return 'translateY(-5px) scale(1.12)'
    case 'scale':
    case 'pop': return 'scale(1.15)'
    case 'box': return 'scale(1.10)'
    default: return 'scale(1.05)'
  }
}

export function activeGlowFilter(style: CapiteStyleConfig, highlightColor: string): string | undefined {
  return style.animationType === 'glow' || style.id === 'cyberpunk'
    ? `drop-shadow(0 0 8px ${highlightColor}) drop-shadow(0 0 16px ${highlightColor})`
    : undefined
}
