import type { CaptionCue } from './generator'
import { normalizeCue } from './generator'
import {
  CAPITE_STYLE_CONFIGS,
  CAPITE_STYLE_IDS,
  DEFAULT_CAPITE_STYLE,
  resolveCapiteStyle,
} from './capiteStyles'
import type { CapiteStyleId } from './capiteStyles'

/**
 * The post-render editor's style list is Capite's catalogue. There is no
 * second, hand-written style system: selecting a template copies its own
 * typography, colours, outline and animation defaults into the editor.
 */
export const FINAL_CAPTION_STYLES: ReadonlyArray<{
  id: CapiteStyleId
  label: string
  hint: string
}> = CAPITE_STYLE_IDS.map(id => ({
  id,
  label: CAPITE_STYLE_CONFIGS[id].name,
  hint: CAPITE_STYLE_CONFIGS[id].description,
}))

export type FinalCaptionSettings = {
  style: CapiteStyleId
  fontId: string
  fontFamily: string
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
  x: number
  language: string
  textCasing: string
  weightTransition: string
  maxWords: number
  maxCharacters: number
}

export function capiteDefaultsForStyle(styleId: CapiteStyleId): FinalCaptionSettings {
  const style = resolveCapiteStyle(styleId)
  return {
    style: styleId,
    fontId: style.fontName.toLowerCase().replace(/\s+/g, '-'),
    fontFamily: style.fontName,
    fontSize: style.fontSize,
    fontWeight: style.bold ? 900 : 400,
    italic: style.italic,
    uppercase: true,
    letterSpacing: style.letterSpacing,
    color: style.primaryColor,
    highlightColor: style.highlightColor,
    outlineColor: style.outlineColor,
    backgroundColor: style.highlightColor,
    box: style.animationType === 'box',
    outline: true,
    outlineWidth: style.outlineSize,
    shadow: style.shadowDepth,
    captionPosition: 10,
    x: 0.5,
    language: 'en',
    textCasing: 'default',
    weightTransition: 'none',
    maxWords: 5,
    maxCharacters: 42,
  }
}

export const DEFAULT_FINAL_CAPTION_SETTINGS: FinalCaptionSettings = capiteDefaultsForStyle(DEFAULT_CAPITE_STYLE)

/**
 * Fingerprint of everything that affects the burned-in result. The post-export
 * editor stores this when merging and checks it again at download time, so a
 * caption edit can never be silently downloaded with stale burned-in pixels.
 */
export function captionMergeFingerprint(settings: FinalCaptionSettings, cues: CaptionCue[]): string {
  return `v2:${JSON.stringify({
    settings,
    cues: cues.map(cue => ({
      start: cue.start,
      end: cue.end,
      text: cue.text,
      timingSource: cue.timingSource,
      words: cue.words.map(word => ({ text: word.text, start: word.start, end: word.end })),
    })),
  })}`
}

/** Only cues that overlap the chosen clip are kept, with clip-local timestamps. */
export function clipLocalCues(cues: CaptionCue[], start: number, end: number): CaptionCue[] {
  return cues
    .filter(cue => cue.end > start && cue.start < end)
    .map(cue => {
      const clipStart = Math.max(cue.start, start)
      const clipEnd = Math.min(cue.end, end)
      return normalizeCue({
        ...cue,
        start: clipStart - start,
        end: clipEnd - start,
        words: cue.words.map(word => ({
          ...word,
          start: Math.max(word.start, clipStart) - start,
          end: Math.min(word.end, clipEnd) - start,
        })),
      })
    })
    .filter(cue => cue.end > cue.start)
}
