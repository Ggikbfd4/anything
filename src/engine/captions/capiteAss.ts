import type { CaptionCue } from './generator'
import {
  CAPTION_EDITOR_POSITION_MAX,
  CAPTION_EDITOR_POSITION_MIN,
  CAPTION_EDITOR_X_MAX,
  CAPTION_EDITOR_X_MIN,
  resolveCapiteStyle,
} from './capiteStyles'
import type { CapiteStyleConfig } from './capiteStyles'
import { captionScriptMetrics, flattenCaptionWords, groupCapiteWords } from './capiteLayout'

/**
 * Browser twin of the server's Capite ASS renderer.
 *
 * It exists because the local FFmpeg.wasm editor must burn the same captions
 * without a server round-trip. The event shape, grouping, animation tags and
 * colours are the same as `server/app/capite_render.py`; if one changes, the
 * other must change too. The server remains the source of truth for the
 * production Reels.
 */

export type CapiteAssSettings = {
  style: string
  fontFamily?: string
  fontSize: number
  fontWeight: number
  italic: boolean
  uppercase: boolean
  letterSpacing: number
  color: string
  highlightColor: string
  outlineColor: string
  backgroundColor: string
  box: boolean
  outline: boolean
  outlineWidth: number
  shadow: number
  captionPosition: number
  x?: number
  language: string
  textCasing?: string
  weightTransition?: string
}

const HEX_RE = /^[0-9a-fA-F]{6}$/

function normalizeHex(value: string | null | undefined, fallback = '#ffffff'): string {
  const candidate = (value ?? '').trim().replace(/^#/, '')
  if (HEX_RE.test(candidate)) return `#${candidate.toLowerCase()}`
  const safe = fallback.replace(/^#/, '')
  return HEX_RE.test(safe) ? `#${safe.toLowerCase()}` : '#ffffff'
}

/** ASS is BGR with an alpha byte (0 = opaque, 255 = transparent). */
export function assColor(hex: string | null | undefined, alpha = 0): string {
  const value = normalizeHex(hex).slice(1)
  const bgr = `${value.slice(4, 6)}${value.slice(2, 4)}${value.slice(0, 2)}`.toUpperCase()
  return `&H${Math.max(0, Math.min(255, Math.round(alpha))).toString(16).padStart(2, '0').toUpperCase()}${bgr}`
}

export function assTime(seconds: number): string {
  const value = Math.max(0, seconds)
  const hours = Math.floor(value / 3600)
  const minutes = Math.floor((value % 3600) / 60)
  const whole = Math.floor(value % 60)
  const centi = Math.min(99, Math.round((value - Math.floor(value)) * 100))
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(centi).padStart(2, '0')}`
}

export function escapeAssText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r?\n/g, '\\N')
}

function casing(word: string, textCasing: string | undefined): string {
  switch ((textCasing ?? 'default').toLowerCase()) {
    case 'title': return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
    case 'original':
    case 'as-spoken':
    case 'as_spoken': return word
    default: return word.toUpperCase()
  }
}

export function captionsToCapiteAss(
  cues: CaptionCue[],
  settings: CapiteAssSettings,
  duration: number,
  playResX: number,
  playResY: number,
): string | null {
  const style: CapiteStyleConfig = resolveCapiteStyle(settings.style)
  const words = flattenCaptionWords(cues).filter(word => word.start < duration && word.end > 0)
  if (!words.length) return null

  const sample = words.slice(0, 40).map(word => word.text).join(' ')
  const language = settings.language && settings.language !== 'auto' ? settings.language : (/[\u0600-\u06FF]/.test(sample) ? 'ar' : 'en')
  const script = captionScriptMetrics(language)
  const resX = Math.max(320, Math.round(playResX || 1080))
  const resY = Math.max(240, Math.round(playResY || 1920))
  const dimensionScale = Math.max(resY / 1920, 0.35)
  const groups = groupCapiteWords(words, style, language)

  const primary = normalizeHex(settings.color || style.primaryColor)
  const highlight = normalizeHex(settings.highlightColor || style.highlightColor)
  const outline = normalizeHex(settings.outlineColor || style.outlineColor)
  const fontSize = Math.min(240, Math.max(12, settings.fontSize || style.fontSize)) * script.fontScale * dimensionScale
  const fontWeight = Math.min(900, Math.max(100, settings.fontWeight || (style.bold ? 900 : 400)))
  const italic = Boolean(settings.italic ?? style.italic)
  const letterSpacing = Math.min(20, Math.max(-5, settings.letterSpacing ?? style.letterSpacing))
  const outlineSize = Math.min(20, Math.max(0, settings.outlineWidth ?? style.outlineSize))
  const shadowDepth = Math.min(20, Math.max(0, settings.shadow ?? style.shadowDepth))
  const position = Math.min(
    CAPTION_EDITOR_POSITION_MAX,
    Math.max(CAPTION_EDITOR_POSITION_MIN, settings.captionPosition ?? 10),
  )
  const horizontal = Math.min(CAPTION_EDITOR_X_MAX, Math.max(CAPTION_EDITOR_X_MIN, settings.x ?? 0.5))

  let animation = style.animationType
  let boxDisabled = false
  let boxColor = highlight
  if (animation === 'box' && !settings.box) {
    boxDisabled = true
    animation = 'pop'
  } else if (animation !== 'box' && settings.box) {
    animation = 'box'
    boxColor = normalizeHex(settings.backgroundColor, highlight)
  } else if (animation === 'box') {
    boxColor = normalizeHex(settings.backgroundColor, highlight)
  }

  const font = (() => {
    const custom = settings.fontFamily?.trim()
    if (custom && script === captionScriptMetrics('en')) return custom
    if (custom && /^(noto sans arabic|cairo)$/i.test(custom)) return custom
    return script === captionScriptMetrics('en') ? style.fontName : 'Noto Sans Arabic'
  })()

  const primaryAss = assColor(primary)
  const highlightAss = assColor(highlight)
  const secondaryAss = '&H000000FF'
  const marginLr = Math.round(40 * dimensionScale)
  const marginV = Math.round(resY * position / 100)

  const styleFields: string[] = ['Style: Default']
  styleFields.push(font, fontSize.toFixed(1), primaryAss, secondaryAss)
  if (animation === 'box' && !boxDisabled) {
    styleFields.push(assColor(outline, 255), assColor('#000000', 255), '-1')
    styleFields.push(italic ? '1' : '0', '0', '0', '100', '100', '0.5', '0', '3')
    styleFields.push((Math.max(outlineSize, 8) * script.fontScale * dimensionScale).toFixed(1))
    styleFields.push('0')
  } else if (!settings.outline) {
    styleFields.push(assColor('#000000', 255), assColor('#000000', 255), fontWeight >= 600 ? '-1' : '0')
    styleFields.push(italic ? '1' : '0', '0', '0', '100', '100', '0.5', '0', '1', '0', '0')
  } else {
    styleFields.push(assColor(outline), assColor(style.shadowColor, style.shadowAlpha), fontWeight >= 600 ? '-1' : '0')
    styleFields.push(italic ? '1' : '0', '0', '0', '100', '100', '0.5', '0', '1')
    styleFields.push((outlineSize * script.fontScale * dimensionScale).toFixed(1))
    styleFields.push((shadowDepth * script.fontScale * dimensionScale).toFixed(1))
  }
  styleFields.push('2', String(marginLr), String(marginLr), String(marginV), '1')

  const lines = [
    '[Script Info]',
    'Title: ClipAnything Captions (Capite)',
    'ScriptType: v4.00+',
    'WrapStyle: 3',
    'ScaledBorderAndShadow: yes',
    `PlayResX: ${resX}`,
    `PlayResY: ${resY}`,
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    styleFields.join(','),
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ]

  const posX = Math.round(resX * horizontal)
  const posY = resY - Math.round(resY * position / 100)
  const posTag = `\\pos(${posX},${posY})`
  const transitions = settings.weightTransition ?? 'none'
  const activeWeight = transitions === 'light-to-bold' ? '\\b900' : transitions === 'bold-to-light' ? '\\b300' : ''
  const inactiveWeight = transitions === 'light-to-bold' ? '\\b300' : transitions === 'bold-to-light' ? '\\b900' : ''
  const rtl = script.rtl

  for (const group of groups) {
    group.words.forEach((entry, index) => {
      const eventEnd = index < group.words.length - 1 ? group.words[index + 1].start : group.end
      const parts: string[] = []
      let previousLine: number | null = null
      group.words.forEach((word, wordIndex) => {
        if (previousLine !== null && word.line !== previousLine) parts.push('\\N')
        const display = escapeAssText(casing(word.word, settings.textCasing))
        if (wordIndex === index) {
          if (animation === 'box' && !boxDisabled) {
            const pop = script.fontScale >= 1 ? 106 : 103
            parts.push(
              `{\\3a&H00&\\3c${assColor(boxColor)}\\1c${primaryAss}`
              + `\\t(0,40,\\fscx${pop}\\fscy${pop})\\t(40,90,\\fscx100\\fscy100)`
              + `${activeWeight}}${display}{\\r}`,
            )
          } else if (animation === 'karaoke') {
            if (rtl) parts.push(`{\\c${highlightAss}${activeWeight}}${display}{\\r}`)
            else {
              const duration = word.end > word.start ? Math.round((word.end - word.start) * 100) : 30
              parts.push(`{\\kf${duration}\\c${highlightAss}${activeWeight}}${display}{\\r}`)
            }
          } else if (animation === 'scale') {
            parts.push(`{\\fscx110\\fscy110${activeWeight}\\c${highlightAss}}${display}{\\r}`)
          } else if (animation === 'bounce') {
            const bounce = script.fontScale >= 1 ? 120 : 112
            parts.push(`{\\t(0,50,\\fscx${bounce}\\fscy${bounce})\\t(50,100,\\fscx100\\fscy100)${activeWeight}\\c${highlightAss}}${display}{\\r}`)
          } else if (animation === 'pop') {
            const pop = script.fontScale >= 1 ? 115 : 108
            parts.push(`{\\t(0,40,\\fscx${pop}\\fscy${pop})\\t(40,90,\\fscx100\\fscy100)${activeWeight}\\c${highlightAss}}${display}{\\r}`)
          } else if (animation === 'glow') {
            parts.push(`{\\blur4${activeWeight}\\c${highlightAss}}${display}{\\r}`)
          } else {
            parts.push(`{${activeWeight}\\c${highlightAss}}${display}{\\r}`)
          }
        } else {
          parts.push(inactiveWeight ? `{${inactiveWeight}}${display}{\\r}` : display)
        }
        previousLine = word.line
      })

      let text = style.wordSpacing !== 100
        ? parts.join(`{\\fscx${style.wordSpacing}} {\\fscx100}`)
        : parts.join(' ')
      if (letterSpacing !== 0) text = `{\\fsp${letterSpacing}}${text}`
      text = `{${posTag}}${text}`
      const end = Math.max(word_start(entry.start) + 0.01, eventEnd - 0.01)
      lines.push(`Dialogue: 0,${assTime(entry.start)},${assTime(end)},Default,,0,0,0,,${text}`)
    })
  }

  return `${lines.join('\n')}\n`
}

function word_start(value: number): number {
  return Math.max(0, value)
}
