import type { CaptionCue, CaptionWord } from '../captions/generator'
import { normalizeCue } from '../captions/generator'
import type { TimelineSegment } from './timeline'
import {
  CAPITE_STYLE_CONFIGS,
  CAPITE_STYLE_IDS,
  DEFAULT_CAPITE_STYLE,
  capiteStyle,
} from '../captions/capiteStyles'
import type { CapiteStyleId, TextCasing, WeightTransition } from '../captions/capiteStyles'

/**
 * Client contract for the server-side caption editor. The server (captions.py)
 * is the source of truth: it builds the cues from the transcript, normalizes
 * every setting, and burns the same values into the MP4 with libass using
 * Capite's ASS engine.
 */

const API_BASE = ((import.meta as ImportMeta & { env?: Record<string, string> }).env?.VITE_API_URL || '').replace(/\/$/, '')

export const SERVER_CAPTION_STYLES = ['none', ...CAPITE_STYLE_IDS] as const
export type ServerCaptionStyle = 'none' | CapiteStyleId

export const SERVER_CAPTION_STYLE_LABELS = {
  none: 'No captions',
  ...Object.fromEntries(CAPITE_STYLE_IDS.map(id => [id, CAPITE_STYLE_CONFIGS[id].name])),
} as Record<ServerCaptionStyle, string>

export type ServerCaptionSettings = {
  style: ServerCaptionStyle
  fontId: string
  fontFamily: string
  fontSize: number
  fontWeight: number
  italic: boolean
  uppercase: boolean
  letterSpacing: number
  textAlign: 'left' | 'center' | 'right'
  color: string
  highlightColor: string
  outlineColor: string
  backgroundColor: string
  backgroundOpacity: number
  box: boolean
  outline: boolean
  outlineWidth: number
  shadow: number
  animationSpeed: number
  lineSpacing: number
  maxWords: number
  maxCharacters: number
  marginX: number
  marginY: number
  x: number
  y: number
  /** Percent from the bottom, Capite's positioning model (5-50). */
  captionPosition: number
  rtl: boolean
  language: string
  textCasing: string
  weightTransition: WeightTransition | string
  playResX: number
  playResY: number
  [key: string]: unknown
}

export type ServerCaptionRender = {
  status?: 'queued' | 'running' | 'done' | 'error' | 'stale' | string
  progress?: number
  message?: string
  updated_at?: number
}

export type ServerCaptionState = {
  style: ServerCaptionStyle
  settings: ServerCaptionSettings
  cues: CaptionCue[]
  /** Clip-local kept sections; absent means the full original window. */
  segments?: TimelineSegment[]
  updated_at: number
  width: number
  height: number
  /** Kept duration after the edited timeline. */
  duration: number
  /** Duration of the original generated clip window. */
  originalDuration?: number
  clipStart?: number
  clipEnd?: number
  render?: ServerCaptionRender
}

export type ServerCaptionPayload = {
  style: ServerCaptionStyle
  settings: ServerCaptionSettings
  cues: CaptionCue[]
  segments?: TimelineSegment[]
}

export class ServerCaptionError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'ServerCaptionError'
    this.status = status
  }
}

async function request<T>(
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  })
  if (!response.ok) {
    let message = `Caption request failed (${response.status}).`
    try {
      const body = await response.json() as { detail?: string }
      if (body.detail) message = body.detail
    } catch {
      // Keep the status-based message when the response is not JSON.
    }
    throw new ServerCaptionError(message, response.status)
  }
  return response.json() as Promise<T>
}

export function fetchServerCaptions(
  token: string,
  jobId: string,
  clipName: string,
  signal?: AbortSignal,
): Promise<ServerCaptionState> {
  return request<ServerCaptionState>(
    token,
    `/api/jobs/${jobId}/clips/${clipName}/captions`,
    { signal },
  )
}

export function saveServerCaptions(
  token: string,
  jobId: string,
  clipName: string,
  payload: ServerCaptionPayload,
  signal?: AbortSignal,
): Promise<ServerCaptionState> {
  return request<ServerCaptionState>(
    token,
    `/api/jobs/${jobId}/clips/${clipName}/captions`,
    { method: 'PUT', body: JSON.stringify(payload), signal },
  )
}

export function renderServerCaptions(
  token: string,
  jobId: string,
  clipName: string,
  signal?: AbortSignal,
): Promise<{ status: string }> {
  return request<{ status: string }>(
    token,
    `/api/jobs/${jobId}/clips/${clipName}/captions/render`,
    { method: 'POST', signal },
  )
}

/** Trims the clip to a smaller source window; the server re-renders it. */
export function trimServerClip(
  token: string,
  jobId: string,
  clipName: string,
  start: number,
  end: number,
  signal?: AbortSignal,
): Promise<{ status: string; start: number; end: number; duration: number }> {
  return request(
    token,
    `/api/jobs/${jobId}/clips/${clipName}/trim`,
    { method: 'POST', body: JSON.stringify({ start, end }), signal },
  )
}

/** Returns the cue visible at a clip-local time, or null in a gap. */
export function cueAtTime(cues: CaptionCue[], time: number): CaptionCue | null {
  return cues.find(cue => cue.start <= time && time < cue.end) ?? null
}

/**
 * Applies a manual edit to one word and repairs the cue afterwards.
 * The result is marked `estimated`: a hand-edited time is no longer the
 * original forced-alignment value.
 */
export function patchCueWord(cue: CaptionCue, index: number, patch: Partial<CaptionWord>): CaptionCue {
  if (!cue.words[index]) return cue
  const words = cue.words.map((word, wordIndex) => wordIndex === index ? { ...word, ...patch } : word)
  return normalizeCue({
    ...cue,
    words,
    text: words.map(word => word.text).join(' ').trim() || cue.text,
    timingSource: 'estimated',
  })
}

/** Rewrites a cue's text and redistributes its words inside the existing span. */
export function rewriteCueWords(cue: CaptionCue, text: string): CaptionCue {
  const tokens = text.trim().split(/\s+/u).filter(Boolean)
  if (!tokens.length) return { ...cue, text: '', words: [], timingSource: 'estimated' }
  const span = Math.max(0.05, cue.end - cue.start)
  const words: CaptionWord[] = tokens.map((token, index) => ({
    ...cue.words[index],
    text: token,
    start: cue.start + (span * index) / tokens.length,
    end: cue.start + (span * (index + 1)) / tokens.length,
  }))
  // Edited words no longer carry the original aligned timestamps: the server
  // must not present distributed timing as forced alignment.
  return { ...cue, text: tokens.join(' '), words, timingSource: 'estimated' }
}

/** Rescales a cue and its words when the start/end inputs change. */
export function rescaleCueTiming(cue: CaptionCue, start: number, end: number, maxDuration: number): CaptionCue {
  const safeStart = Math.min(Math.max(0, start), Math.max(0, maxDuration - 0.05))
  const safeEnd = Math.min(Math.max(safeStart + 0.05, end), maxDuration)
  const oldSpan = Math.max(0.05, cue.end - cue.start)
  const scale = (safeEnd - safeStart) / oldSpan
  return {
    ...cue,
    start: safeStart,
    end: safeEnd,
    timingSource: 'estimated',
    words: cue.words.map(word => ({
      ...word,
      start: safeStart + (word.start - cue.start) * scale,
      end: safeStart + (word.end - cue.start) * scale,
    })),
  }
}

/** Maps a server style id onto a Capite template id for previews. */
export function previewStyle(style: ServerCaptionStyle): CapiteStyleId {
  if (style === 'none') return DEFAULT_CAPITE_STYLE
  return capiteStyle(style) ? style as CapiteStyleId : DEFAULT_CAPITE_STYLE
}

export type CapitePreviewSettings = {
  styleId: CapiteStyleId
  casing: TextCasing
  weightTransition: WeightTransition
  primaryColor: string
  highlightColor: string
  outlineColor: string
  backgroundColor: string
  box: boolean
  captionPosition: number
  x: number
  fontSize: number
  fontWeight: number
  italic: boolean
  letterSpacing: number
  language: string
}

/** Converts server settings into the values the Capite preview component uses. */
export function toCapitePreviewSettings(settings: ServerCaptionSettings): CapitePreviewSettings {
  const casing: TextCasing = settings.textCasing === 'title' || settings.textCasing === 'original' || settings.textCasing === 'uppercase'
    ? settings.textCasing
    : settings.uppercase ? 'uppercase' : 'original'
  const weight: WeightTransition = settings.weightTransition === 'light-to-bold' || settings.weightTransition === 'bold-to-light'
    ? settings.weightTransition
    : 'none'
  return {
    styleId: previewStyle(settings.style),
    casing,
    weightTransition: weight,
    primaryColor: settings.color,
    highlightColor: settings.highlightColor,
    outlineColor: settings.outline ? settings.outlineColor : 'none',
    backgroundColor: settings.backgroundColor,
    box: Boolean(settings.box),
    captionPosition: settings.captionPosition,
    x: settings.x,
    fontSize: settings.fontSize,
    fontWeight: settings.fontWeight,
    italic: settings.italic,
    letterSpacing: settings.letterSpacing,
    language: settings.language || 'en',
  }
}
