import type { TranscriptionSegment } from '../audio/transcription'
import type { CaptionWord } from '../captions/generator'
import type { AudioAnalysis } from '../audio/alignment'
import { getAudioSignals } from '../audio/alignment'

export type VisualFrameResult = { time: number; predictions: Array<{ label: string; score: number }> }

export type Highlight = {
  id: string
  start: number
  end: number
  text: string
  score: number
  reasons: string[]
  category: 'story' | 'question' | 'humor' | 'insight' | 'reaction' | 'tip' | 'contrast' | 'general'
}

export type SceneBoundary = { start: number; end: number }

const patterns: Record<string, RegExp[]> = {
  story: [
    /once upon|one day|when i was|i remember|the first time|then suddenly|the moment|story|happened to me/i,
    /في يوم|مرة|كنت فاكر|فاكر لما|حصل معايا|وفجأة|أول مرة|القصة|الموقف/i,
  ],
  question: [/\?|\bwhy\b|\bhow\b|\bwhat if\b|\bwhat happened\b/i, /؟|\?|ليه|ازاي|إزاي|ماذا لو|كيف|لماذا|إيه اللي/i],
  humor: [/\blol\b|\bhaha\b|\bfunny\b|\bjoke\b|\bimagine\b/i, /هههه|😂|🤣|ضحك|مضحك|نكتة|تخيل/i],
  insight: [/\bthe secret\b|\bthe truth\b|\bimportant\b|\bthe reason\b|\bmistake\b|\bnever\b|\balways\b/i, /الحقيقة|السر|المهم|السبب|الغلط|خطأ|دايما|أبدا|مستحيل/i],
  reaction: [/\bwow\b|\bunbelievable\b|\bshocking\b|\bamazing\b|\bwait\b|\bseriously\b/i, /يا نهار|معقول|مش ممكن|بجد|استنى|واو|مذهل|صدمة/i],
  tip: [/\bhere is how\b|\bhow to\b|\bthree ways\b|\btip\b|\bstep by step\b|\bdo this\b/i, /ازاي تعمل|طريقة|نصيحة|خطوات|اعمل كده|ركز معايا|خد بالك/i],
  contrast: [/\bbut actually\b|\bthe opposite\b|\bmost people think\b|\bwhat nobody tells you\b|\binstead\b/i, /بس الحقيقة|عكس كده|معظم الناس فاكرة|محدش بيقولك|على عكس|مش زي ما/i],
}

type TranscriptWindow = {
  start: number
  end: number
  text: string
  words: CaptionWord[]
  sentenceAligned: boolean
}

const sentenceEnd = /[.!?؟。…]["'”’)]?$/u

function cleanSegment(segment: TranscriptionSegment, index: number): TranscriptWindow {
  const text = segment.text.trim()
  const start = segment.timestamp?.[0] ?? index * 3
  const end = segment.timestamp?.[1] ?? start + Math.max(1.5, text.split(/\s+/).length * 0.35)
  const words = (segment.words ?? [])
    .filter(word => Number.isFinite(word.start) && Number.isFinite(word.end) && word.end > word.start)
    .map(word => ({ ...word }))
    .sort((a, b) => a.start - b.start)
  return {
    text,
    start: Math.max(0, start),
    end: Math.max(start + 0.2, end),
    words,
    sentenceAligned: sentenceEnd.test(text),
  }
}

function joinWindow(current: TranscriptWindow, next: TranscriptWindow): TranscriptWindow {
  current.end = Math.max(current.end, next.end)
  current.text += ` ${next.text}`
  current.words.push(...next.words)
  current.sentenceAligned = next.sentenceAligned
  return current
}

function toWindow(start: TranscriptWindow): TranscriptWindow {
  return { ...start, text: start.text, words: [...start.words] }
}

/** Snaps padded boundaries back to real word times when they are close. */
export function alignWindowToWords(window: TranscriptWindow, start: number, end: number) {
  const first = window.words[0]
  const last = window.words[window.words.length - 1]
  // Transcript segment bounds can include trailing silence after the final word.
  // A bounded, slightly larger tolerance lets a sentence-aligned window end snap
  // to the real last word without allowing long-range matches in longer clips.
  const tolerance = Math.max(1.5, Math.min(5, (window.end - window.start) * 0.5))
  const snappedStart = first && Math.abs(start - first.start) <= tolerance ? first.start : start
  const snappedEnd = last && Math.abs(end - last.end) <= tolerance ? last.end : end
  return {
    start: snappedStart,
    end: snappedEnd,
    snapped: snappedStart !== start || snappedEnd !== end,
  }
}

function categoryFor(text: string): Highlight['category'] {
  for (const category of ['story', 'question', 'humor', 'insight', 'reaction', 'tip', 'contrast'] as const) {
    if (patterns[category].some(pattern => pattern.test(text))) return category
  }
  return 'general'
}

function scoreText(
  text: string,
  duration: number,
  audio: ReturnType<typeof getAudioSignals>,
  minDuration: number,
  maxDuration: number,
) {
  const words = text.split(/\s+/).filter(Boolean)
  const reasons: string[] = []
  let score = 32
  const category = categoryFor(text)

  if (category !== 'general') {
    score += 18
    reasons.push({
      story: 'Story or personal-experience cue',
      question: 'Question or curiosity cue',
      humor: 'Humor cue',
      insight: 'Insight or strong-claim cue',
      reaction: 'Surprise or reaction cue',
      tip: 'Practical tip or how-to cue',
      contrast: 'Unexpected contrast or reveal cue',
    }[category])
  }
  if (/[!?؟]/.test(text)) { score += 7; reasons.push('Expressive punctuation') }
  if (/\b(you need to know|here is why|the biggest mistake|listen to this|remember this|the key is)\b/i.test(text) || /لازم تعرف|اسمع دي|أكبر غلطة|خلي بالك|المفتاح هو|ركز في دي/i.test(text)) { score += 10; reasons.push('Strong opening or takeaway hook') }
  if (/\b(because|however|but|therefore|instead|which means)\b/i.test(text) || /عشان كده|لكن|ولكن|بالتالي|وده معناه|علشان كده/i.test(text)) { score += 4; reasons.push('Clear explanation or contrast') }
  if (/\b(you can|try this|the solution|my advice|remember to)\b/i.test(text) || /تقدر|جرب|الحل|نصيحتي|افتكر دايما/i.test(text)) { score += 5; reasons.push('Actionable takeaway') }
  if (/\d|%|percent|نسبة|رقم|مرة|أول|ثاني/i.test(text)) { score += 5; reasons.push('Specific detail or number') }
  if (words.length >= 12 && words.length <= 75) { score += 8; reasons.push('Enough context to stand alone') }
  if (words.length < 5) score -= 12
  // Duration scoring follows the length the person actually selected instead of
  // a fixed "short-form" range that rewarded 12–55s clips for every preset.
  if (duration >= minDuration && duration <= maxDuration) {
    score += 7
    reasons.push(`Fits the selected ${Math.round(minDuration)}–${Math.round(maxDuration)}s clip length`)
  }
  if (duration < minDuration) score -= 12
  if (duration > maxDuration) score -= 10
  if (audio.emphasisCount > 0) { score += Math.min(10, audio.emphasisCount * 2); reasons.push('Voice-energy peaks detected') }
  if (audio.averageRms > 0.035) { score += 3; reasons.push('Strong speech energy') }
  if (audio.silenceRatio > 0.35) score -= 8
  if (/\b(um|uh|يعني|آآ|اممم)\b/gi.test(text)) score -= 3

  return { score: Math.max(0, Math.min(100, Math.round(score))), reasons, category }
}

export type HighlightOptions = {
  audio?: AudioAnalysis | null
  scenes?: SceneBoundary[]
  minDuration?: number
  maxDuration?: number
  /** Preferred length inside the allowed range; used when packing short sentences into clips. */
  targetDuration?: number
  /** Total source length, used to clamp boundaries and to explain source-limited clips. */
  sourceDuration?: number
  maxHighlights?: number
  visualFrames?: VisualFrameResult[]
  /** Minimum final score (0–100). Default 0 keeps previous behavior. */
  minScore?: number
  /** Optional content-type preference; adds a small bonus, never changes timestamps. */
  preferredCategory?: Highlight['category'] | 'any'
}

export function generateHighlights(
  chunks: TranscriptionSegment[],
  options: HighlightOptions = {},
): Highlight[] {
  const segments = chunks
    .filter(segment =>
      segment.timestamp !== null &&
      Number.isFinite(segment.timestamp[0]) &&
      Number.isFinite(segment.timestamp[1]),
    )
    .map(cleanSegment)
    .filter(segment => segment.text && segment.end > segment.start)
    .sort((a, b) => a.start - b.start)
  if (!segments.length) return []

  const minDuration = options.minDuration ?? 10
  const maxDuration = options.maxDuration ?? 60
  const groups: TranscriptWindow[] = []
  let current = toWindow(segments[0])

  for (let index = 1; index < segments.length; index += 1) {
    const next = segments[index]
    const gap = next.start - current.end
    const combinedDuration = next.end - current.start
    // A completed sentence is a better boundary than a fixed-length slice, but
    // a 5–10s sentence is only a *candidate*: the packing pass below combines
    // short sentences until the requested clip length is actually reached.
    if (current.sentenceAligned && current.end - current.start >= Math.min(6, minDuration * 0.6)) {
      groups.push(current)
      current = toWindow(next)
      continue
    }
    if (gap <= 2.2 && combinedDuration <= maxDuration) {
      joinWindow(current, next)
    } else {
      groups.push(current)
      current = toWindow(next)
    }
  }
  groups.push(current)

  const expanded = groups.flatMap(group => {
    if (group.end - group.start <= maxDuration) return [group]
    const ratio = Math.ceil((group.end - group.start) / maxDuration)
    const tokens = group.text.split(/\s+/).filter(Boolean)
    const words: CaptionWord[] = group.words.length
      ? group.words
      : tokens.map((text, index) => ({
        text,
        start: group.start + ((group.end - group.start) * index) / tokens.length,
        end: group.start + ((group.end - group.start) * (index + 1)) / tokens.length,
      }))
    const parts: TranscriptWindow[] = []
    const size = Math.ceil(words.length / ratio)
    for (let i = 0; i < words.length; i += size) {
      const slice = words.slice(i, i + size)
      parts.push({
        start: slice[0]?.start ?? group.start,
        end: slice[slice.length - 1]?.end ?? group.end,
        text: slice.map(word => word.text).join(' '),
        words: slice,
        sentenceAligned: i + size >= words.length && group.sentenceAligned,
      })
    }
    return parts
  })

  const sourceLimit = Number.isFinite(options.sourceDuration)
    ? Math.max(expanded[expanded.length - 1].end, options.sourceDuration as number)
    : expanded[expanded.length - 1].end
  const effectiveMin = Math.min(minDuration, Math.max(0.1, sourceLimit - expanded[0].start))
  const target = Math.min(
    Math.max(options.targetDuration ?? minDuration, effectiveMin),
    Math.max(effectiveMin, maxDuration),
  )

  /**
   * Pack short sentence candidates into clips that respect the chosen length.
   * A lone short lead-in is discarded when the very next sentence already
   * stands on its own; otherwise consecutive short sentences are joined on
   * their real transcript boundaries without exceeding maxDuration.
   */
  type Span = { windows: TranscriptWindow[]; sourceLimited: boolean }
  const spans: Span[] = []
  const longEnough = (window: TranscriptWindow) => window.end - window.start >= effectiveMin - 0.05
  const lastEnd = expanded[expanded.length - 1].end
  let cursor = 0
  while (cursor < expanded.length) {
    const first = expanded[cursor]
    if (longEnough(first)) {
      spans.push({ windows: [first], sourceLimited: false })
      cursor += 1
      continue
    }
    if (expanded[cursor + 1] && longEnough(expanded[cursor + 1])) {
      cursor += 1
      continue
    }
    // Choose a sentence boundary near the preferred length, but only when the
    // remaining speech can still form another clip of at least the minimum.
    // This balances clips instead of leaving a 15s tail after long ones.
    let best = cursor
    let bestDiff = Number.POSITIVE_INFINITY
    let spanEnd = first.end
    for (let index = cursor; index < expanded.length; index += 1) {
      spanEnd = Math.max(spanEnd, expanded[index].end)
      const length = spanEnd - first.start
      if (length > maxDuration + 0.05) break
      if (length < effectiveMin - 0.05) continue
      const remaining = lastEnd - spanEnd
      if (index < expanded.length - 1 && remaining < effectiveMin - 0.05) continue
      const diff = Math.abs(length - target)
      if (diff < bestDiff) { best = index; bestDiff = diff }
    }
    if (bestDiff === Number.POSITIVE_INFINITY) {
      // No split can satisfy the minimum; use the longest span that fits.
      best = cursor
      spanEnd = first.end
      for (let index = cursor + 1; index < expanded.length; index += 1) {
        const nextEnd = Math.max(spanEnd, expanded[index].end)
        if (nextEnd - first.start > maxDuration + 0.05) break
        spanEnd = nextEnd
        best = index
      }
    } else {
      spanEnd = Math.max(...expanded.slice(cursor, best + 1).map(window => window.end))
      if (best < expanded.length - 1) {
        const leftover = lastEnd - spanEnd
        if (leftover > 0 && leftover < effectiveMin - 0.05 && lastEnd - first.start <= maxDuration + 0.05) {
          best = expanded.length - 1
          spanEnd = lastEnd
        }
      }
    }
    spans.push({
      windows: expanded.slice(cursor, best + 1),
      sourceLimited: spanEnd - first.start < minDuration - 0.05,
    })
    cursor = best + 1
  }

  const scored = spans.map((span, index) => {
    const group: TranscriptWindow = {
      start: Math.min(...span.windows.map(window => window.start)),
      end: Math.max(...span.windows.map(window => window.end)),
      text: span.windows.map(window => window.text).join(' '),
      words: span.windows.flatMap(window => window.words),
      sentenceAligned: span.windows[span.windows.length - 1].sentenceAligned,
    }
    // Scene boundaries are a scoring signal only. Clamping to a short scene
    // used to cut a 30s clip back down to a few seconds.
    const paddedStart = Math.max(0, group.start - 0.35)
    const paddedEnd = Math.min(sourceLimit, group.end + 0.6)
    const aligned = alignWindowToWords(group, paddedStart, paddedEnd)
    let start = Math.max(0, aligned.start)
    let end = Math.min(sourceLimit, aligned.end)
    // Word snapping must never shrink a correctly sized clip below the chosen
    // minimum; fall back to the transcript span in that case.
    const guaranteed = Math.min(effectiveMin, group.end - group.start)
    if (end - start < guaranteed - 0.05) {
      start = Math.max(0, group.start)
      end = Math.min(sourceLimit, group.end)
    }
    const duration = Math.max(0, end - start)
    const audio = getAudioSignals(options.audio, start, end)
    const result = scoreText(group.text, duration, audio, Math.min(effectiveMin, maxDuration), maxDuration)
    if (aligned.snapped && (start !== paddedStart || end !== paddedEnd)) {
      result.reasons.push('Boundary snapped to real word timestamps')
    }
    if (group.sentenceAligned) result.reasons.push('Group ends on a transcript sentence boundary')
    if (span.sourceLimited) {
      result.reasons.push(`Source is shorter than the selected ${Math.round(minDuration)}s minimum; using all available speech`)
    }
    const visualFrames = options.visualFrames?.filter(frame => frame.time >= start && frame.time <= end) ?? []
    if (visualFrames.length) {
      const visualTotals = new Map<string, number>()
      for (const frame of visualFrames) {
        const top = frame.predictions[0]
        if (top) visualTotals.set(top.label, (visualTotals.get(top.label) ?? 0) + top.score)
      }
      const [visualLabel, visualTotal] = [...visualTotals.entries()].sort((a, b) => b[1] - a[1])[0] ?? []
      const visualConfidence = visualLabel ? visualTotal / visualFrames.length : 0
      if (visualLabel && visualConfidence >= 0.22) {
        const visualBonus = Math.min(6, Math.round(visualConfidence * 7))
        result.score = Math.min(100, result.score + visualBonus)
        result.reasons.push(`Visual object context: ${visualLabel} (${Math.round(visualConfidence * 100)}% confidence)`)
      }
    }
    const nearbyCut = options.scenes?.some(scene => Math.abs(scene.start - start) <= 1.25 || Math.abs(scene.end - end) <= 1.25)
    if (nearbyCut) { result.score = Math.min(100, result.score + 4); result.reasons.push('Close to a visual scene change') }
    if (options.preferredCategory && options.preferredCategory !== 'any' && result.category === options.preferredCategory) {
      result.score = Math.min(100, result.score + 8)
      result.reasons.push(`Matches preferred content type: ${options.preferredCategory}`)
    }
    return {
      id: `highlight-${index + 1}`,
      start: Number(start.toFixed(2)),
      end: Number(end.toFixed(2)),
      text: group.text,
      score: result.score,
      reasons: result.reasons,
      category: result.category,
    } satisfies Highlight
  }).filter(item => item.end - item.start >= Math.min(3, effectiveMin * 0.45))

  const deduplicated: Highlight[] = []
  for (const item of [...scored].sort((a, b) => b.score - a.score)) {
    const duplicate = deduplicated.some(existing => {
      const overlap = Math.max(0, Math.min(existing.end, item.end) - Math.max(existing.start, item.start))
      const shorter = Math.min(existing.end - existing.start, item.end - item.start)
      return shorter > 0 && overlap / shorter > 0.72
    })
    if (!duplicate) deduplicated.push(item)
  }
  return deduplicated
    .filter(item => item.score >= Math.max(0, options.minScore ?? 0))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, options.maxHighlights ?? 10))
}

/**
 * Builds visual-only candidate windows for footage with no usable speech transcript.
 * Candidate starts are anchored to detected scene boundaries or observed visual-context
 * changes; this deliberately avoids inventing a random timestamp. It is an activity-window
 * fallback, not semantic action recognition.
 */
export function generateVisualHighlights(options: {
  duration: number
  scenes?: SceneBoundary[]
  visualFrames?: VisualFrameResult[]
  audio?: AudioAnalysis | null
  minDuration: number
  maxDuration: number
  maxHighlights?: number
  minScore?: number
}): Highlight[] {
  const { duration, scenes = [], visualFrames = [], audio = null, minDuration, maxDuration } = options
  if (!Number.isFinite(duration) || duration < minDuration) return []

  const clipDuration = Math.min(maxDuration, Math.max(minDuration, Math.min(duration - 0.1, (minDuration + maxDuration) / 2)))
  const starts = new Set<number>()
  for (const scene of scenes) {
    if (scene.start >= 0 && scene.start + minDuration <= duration) starts.add(Number(scene.start.toFixed(2)))
  }

  // A change in the leading detected object label is a grounded visual transition candidate.
  for (let index = 1; index < visualFrames.length; index += 1) {
    const previous = visualFrames[index - 1].predictions[0]?.label
    const current = visualFrames[index].predictions[0]?.label
    if (current && previous && current !== previous && visualFrames[index].time + minDuration <= duration) {
      starts.add(Number(visualFrames[index].time.toFixed(2)))
    }
  }
  if (!starts.size && scenes.length) starts.add(Number(scenes[0].start.toFixed(2)))

  const candidates = [...starts].map((start, index) => {
    const end = Math.min(duration, start + clipDuration)
    const frameWindow = visualFrames.filter(frame => frame.time >= start && frame.time <= end)
    const labels = frameWindow.map(frame => frame.predictions[0]?.label).filter((label): label is string => Boolean(label))
    const transitions = labels.slice(1).filter((label, labelIndex) => label !== labels[labelIndex]).length
    const sceneChanges = scenes.filter(scene => scene.start > start && scene.start < end).length
    const audioMoments = audio?.moments.filter(moment => moment.end > start && moment.start < end) ?? []
    const emphasis = audioMoments.filter(moment => moment.isEmphasis).length
    const activeAudio = audioMoments.filter(moment => !moment.isSilence).length
    const visualConfidence = frameWindow.reduce((sum, frame) => sum + (frame.predictions[0]?.score ?? 0), 0) / Math.max(1, frameWindow.length)
    const score = Math.min(95, 35 + sceneChanges * 5 + transitions * 8 + Math.min(15, emphasis * 2) + Math.round(visualConfidence * 10) + Math.min(8, activeAudio / 4))
    const dominant = labels[0] ?? 'Unclassified visual content'
    return {
      id: `visual-highlight-${index + 1}`,
      start,
      end,
      text: `Visual activity window · ${dominant}`,
      score: Math.round(score),
      reasons: [
        'Start anchored to an observed scene or visual-context transition',
        ...(sceneChanges ? [`${sceneChanges} scene changes within the window`] : []),
        ...(transitions ? [`${transitions} visual-context transitions`] : []),
        ...(emphasis ? [`${emphasis} audio-energy peaks`] : []),
        'No transcript was available; this is a visual activity candidate, not speech-semantic event detection',
      ],
      category: 'general' as const,
    }
  }).filter(item => item.end - item.start >= minDuration && item.end - item.start <= maxDuration)

  const deduplicated: Highlight[] = []
  for (const item of candidates.sort((a, b) => b.score - a.score)) {
    const overlaps = deduplicated.some(existing => Math.max(0, Math.min(existing.end, item.end) - Math.max(existing.start, item.start)) / Math.max(0.01, Math.min(existing.end - existing.start, item.end - item.start)) > 0.65)
    if (!overlaps) deduplicated.push(item)
  }
  return deduplicated
    .filter(item => item.score >= Math.max(0, options.minScore ?? 0))
    .slice(0, Math.max(1, options.maxHighlights ?? 5))
}
