import type { CaptionCue, CaptionWord } from './generator'
import type { CapiteStyleConfig } from './capiteStyles'

/**
 * Capite's word grouping, ported from its ASS generator.
 *
 * Capite does not respect Whisper segment boundaries: it flattens every word
 * and builds subtitle groups by characters per line (two lines maximum). The
 * preview must use the same groups as the burned-in MP4, otherwise a caption
 * looks different before and after rendering.
 */

type ScriptMetrics = {
  charWidthRatio: number
  fontScale: number
  rtl: boolean
  languages: ReadonlySet<string>
}

const SCRIPTS: ScriptMetrics[] = [
  {
    languages: new Set(['en', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'pl', 'ro', 'sv', 'no', 'da', 'fi', 'cs', 'sk', 'hu', 'hr', 'sl', 'et', 'lv', 'lt', 'id', 'ms', 'vi', 'tl', 'sw', 'tr', 'az', 'uz']),
    charWidthRatio: 0.55, fontScale: 1, rtl: false,
  },
  {
    languages: new Set(['ru', 'uk', 'bg', 'sr', 'mk', 'be', 'kk', 'ky', 'mn', 'tg']),
    charWidthRatio: 0.85, fontScale: 0.5, rtl: false,
  },
  {
    languages: new Set(['zh', 'ja', 'ko']),
    charWidthRatio: 1.05, fontScale: 0.65, rtl: false,
  },
  {
    languages: new Set(['ar', 'ur', 'fa']),
    charWidthRatio: 0.58, fontScale: 0.5, rtl: true,
  },
  {
    languages: new Set(['hi', 'mr', 'ne', 'sa']),
    charWidthRatio: 0.7, fontScale: 0.5, rtl: false,
  },
  {
    languages: new Set(['th']),
    charWidthRatio: 0.62, fontScale: 0.5, rtl: false,
  },
  {
    languages: new Set(['he', 'yi']),
    charWidthRatio: 0.58, fontScale: 0.5, rtl: true,
  },
]

const DEFAULT_SCRIPT: ScriptMetrics = {
  languages: new Set(), charWidthRatio: 0.7, fontScale: 0.5, rtl: false,
}

const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/

export function detectCaptionLanguage(language: string | null | undefined, text = ''): string {
  const value = (language ?? '').trim().toLowerCase()
  if (value && value !== 'auto') return value
  return ARABIC_RE.test(text) ? 'ar' : 'en'
}

export function captionScriptMetrics(language: string): ScriptMetrics {
  return SCRIPTS.find(script => script.languages.has(language)) ?? DEFAULT_SCRIPT
}

/** Capite's target line width (850 px) converted to characters + font scale. */
export function capiteLayoutMetrics(language: string, fontSize: number): { maxChars: number; fontScale: number } {
  const script = captionScriptMetrics(language)
  const effective = Math.max(1, fontSize * script.fontScale)
  return {
    maxChars: Math.max(5, Math.floor(850 / (effective * script.charWidthRatio))),
    fontScale: script.fontScale,
  }
}

export type CapiteGroupWord = {
  word: string
  start: number
  end: number
  line: number
}

export type CapiteGroup = {
  start: number
  end: number
  words: CapiteGroupWord[]
}

/** Flattens cues into Capite's word stream (invalid intervals are dropped). */
export function flattenCaptionWords(cues: CaptionCue[]): CaptionWord[] {
  const words: CaptionWord[] = []
  for (const cue of cues) {
    for (const word of cue.words) {
      const text = word.text.trim()
      if (!text || !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.end <= word.start) continue
      words.push({ ...word, text })
    }
  }
  return words.sort((a, b) => a.start - b.start || a.end - b.end)
}

export function groupCapiteWords(
  words: CaptionWord[],
  style: CapiteStyleConfig,
  language: string,
): CapiteGroup[] {
  const { maxChars } = capiteLayoutMetrics(language, style.fontSize)
  const maxLines = 2
  const groups: CapiteGroup[] = []
  let lines: Array<Array<{ word: string; start: number; end: number }>> = [[]]
  let lineChars: number[] = [0]
  let groupStart: number | null = null
  let groupEnd: number | null = null

  const flush = () => {
    if (!lines.some(line => line.length)) return
    const output: CapiteGroupWord[] = []
    lines.forEach((line, lineIndex) => {
      for (const entry of line) output.push({ ...entry, line: lineIndex })
    })
    groups.push({ start: groupStart ?? 0, end: groupEnd ?? 0, words: output })
  }

  for (const word of words) {
    if (!word.text) continue
    if (!lines.some(line => line.length)) {
      groupStart = word.start
      groupEnd = word.end
      lines = [[{ word: word.text, start: word.start, end: word.end }]]
      lineChars = [word.text.length]
      continue
    }
    const index = lines.length - 1
    const line = lines[index]
    const chars = lineChars[index] + (line.length ? 1 : 0) + word.text.length
    if (chars <= maxChars) {
      line.push({ word: word.text, start: word.start, end: word.end })
      lineChars[index] = chars
      groupEnd = word.end
    } else if (index + 1 < maxLines) {
      lines.push([{ word: word.text, start: word.start, end: word.end }])
      lineChars.push(word.text.length)
      groupEnd = word.end
    } else {
      flush()
      groupStart = word.start
      groupEnd = word.end
      lines = [[{ word: word.text, start: word.start, end: word.end }]]
      lineChars = [word.text.length]
    }
  }
  flush()
  return groups
}

export function activeCapiteGroup(groups: CapiteGroup[], time: number): CapiteGroup | null {
  return groups.find(group => time >= group.start && time <= group.end) ?? null
}

export function capiteGroupsForCues(cues: CaptionCue[], style: CapiteStyleConfig, language: string): CapiteGroup[] {
  return groupCapiteWords(flattenCaptionWords(cues), style, language)
}
