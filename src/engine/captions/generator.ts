export type CaptionWord = {
  text: string
  start: number
  end: number
  confidence?: number
}

export type CaptionCue = {
  start: number
  end: number
  text: string
  words: CaptionWord[]
  /** `forced` = real word timestamps from Whisper alignment; `estimated` = distributed segment timing. */
  timingSource?: 'forced' | 'estimated'
}

export type CaptionChunk = {
  text: string
  timestamp: [number, number] | null
  words?: CaptionWord[]
  timingSource?: 'forced' | 'segment'
}

const isForced = (chunks: CaptionChunk[]) => chunks.some(chunk => chunk.timingSource === 'forced' || (chunk.words?.length ?? 0) > 0)

/** Repairs invalid/overlapping intervals and keeps all word times inside their cue. */
export function normalizeCue(cue: CaptionCue): CaptionCue {
  const words = [...cue.words]
    .map(word => ({ ...word }))
    .filter(word => Number.isFinite(word.start) && Number.isFinite(word.end) && word.end > word.start)
    .sort((a, b) => a.start - b.start)
  const cueStart = Math.max(0, Math.min(cue.start, words[0]?.start ?? cue.start))
  const cueEnd = Math.max(cueStart + 0.02, Math.min(cue.end, words[words.length - 1]?.end ?? cue.end))
  for (let i = 0; i < words.length; i += 1) {
    words[i].start = Math.max(cueStart, Math.min(words[i].start, cueEnd - 0.01))
    words[i].end = Math.max(words[i].start + 0.01, Math.min(words[i].end, cueEnd))
    if (i > 0 && words[i].start < words[i - 1].end) {
      words[i].start = words[i - 1].end
      words[i].end = Math.max(words[i].start + 0.01, words[i].end)
    }
  }
  return { ...cue, start: cueStart, end: cueEnd, words }
}

/**
 * Builds caption cues. When Whisper supplied real word timestamps they are used
 * directly; otherwise each segment duration is distributed across its words by
 * character weight and the result is explicitly marked as estimated.
 */
export function generateCaptions(chunks: CaptionChunk[], options: { maxWords?: number; maxCharacters?: number } = {}): CaptionCue[] {
  const maxWords = options.maxWords ?? 5
  const maxCharacters = options.maxCharacters ?? 34
  const forced = isForced(chunks)
  const words: CaptionWord[] = []

  for (const chunk of chunks) {
    if (forced) {
      for (const word of chunk.words ?? []) {
        if (!Number.isFinite(word.start) || !Number.isFinite(word.end) || word.end <= word.start) continue
        const text = word.text.trim()
        if (text) words.push({ ...word, text })
      }
      if (!chunk.words?.length && chunk.timestamp && chunk.text.trim()) {
        // Mixed results: a word-timestamp chunk may still be missing. Keep its
        // text with segment timing rather than dropping it silently.
        const [start, end] = chunk.timestamp
        if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
          words.push({ text: chunk.text.trim(), start, end })
        }
      }
      continue
    }
    if (!chunk.timestamp) continue
    const [start, end] = chunk.timestamp
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue
    const tokens = chunk.text.trim().split(/\s+/u).filter(Boolean)
    if (!tokens.length) continue
    const weights = tokens.map(token => Math.max(1, [...token].length))
    const totalWeight = weights.reduce((sum, value) => sum + value, 0)
    const duration = end - start
    let elapsedWeight = 0
    tokens.forEach((token, index) => {
      const wordStart = start + (duration * elapsedWeight) / totalWeight
      elapsedWeight += weights[index]
      const wordEnd = index === tokens.length - 1
        ? end
        : start + (duration * elapsedWeight) / totalWeight
      if (wordEnd > wordStart) words.push({ text: token, start: wordStart, end: wordEnd })
    })
  }

  words.sort((a, b) => a.start - b.start)
  const cues: CaptionCue[] = []
  let current: CaptionWord[] = []
  const flush = () => {
    if (!current.length) return
    cues.push(normalizeCue({
      start: current[0].start,
      end: current[current.length - 1].end,
      text: current.map(word => word.text).join(' '),
      words: current,
      timingSource: forced ? 'forced' : 'estimated',
    }))
    current = []
  }

  for (const word of words) {
    const nextText = [...current.map(item => item.text), word.text].join(' ')
    if (current.length && (current.length >= maxWords || [...nextText].length > maxCharacters)) flush()
    current.push(word)
    if (/[.!?؟。]$/u.test(word.text)) flush()
  }
  flush()
  return cues
}

export function timestamp(value: number, separator: ',' | '.') {
  const milliseconds = Math.max(0, Math.round(value * 1000))
  const hours = Math.floor(milliseconds / 3600000)
  const minutes = Math.floor((milliseconds % 3600000) / 60000)
  const seconds = Math.floor((milliseconds % 60000) / 1000)
  const ms = milliseconds % 1000
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}${separator}${String(ms).padStart(3, '0')}`
}

export function captionsToSrt(cues: CaptionCue[]) {
  return cues.map((cue, index) =>
    `${index + 1}\n${timestamp(cue.start, ',')} --> ${timestamp(cue.end, ',')}\n${cue.text}`,
  ).join('\n\n')
}

export function captionsToVtt(cues: CaptionCue[]) {
  return `WEBVTT\n\n${cues.map(cue =>
    `${timestamp(cue.start, '.')} --> ${timestamp(cue.end, '.')}\n${cue.text}`,
  ).join('\n\n')}`
}
