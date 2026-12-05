export type AudioMoment = {
  start: number
  end: number
  rms: number
  peak: number
  isSilence: boolean
  isEmphasis: boolean
}

export type AudioAnalysis = {
  duration: number
  averageRms: number
  silenceRatio: number
  moments: AudioMoment[]
  emphasisTimes: number[]
}

export function analyzeAudioSamples(
  samples: Float32Array,
  sampleRate = 16000,
  frameSeconds = 0.5,
): AudioAnalysis {
  const frameSize = Math.max(1, Math.floor(sampleRate * frameSeconds))
  const moments: AudioMoment[] = []
  let totalSquares = 0
  let totalSamples = 0

  for (let offset = 0; offset < samples.length; offset += frameSize) {
    const endOffset = Math.min(samples.length, offset + frameSize)
    let squares = 0
    let peak = 0
    for (let i = offset; i < endOffset; i += 1) {
      const value = samples[i]
      squares += value * value
      peak = Math.max(peak, Math.abs(value))
    }
    const count = endOffset - offset
    const rms = Math.sqrt(squares / Math.max(1, count))
    totalSquares += squares
    totalSamples += count
    moments.push({
      start: offset / sampleRate,
      end: endOffset / sampleRate,
      rms,
      peak,
      isSilence: rms < 0.008,
      isEmphasis: false,
    })
  }

  const averageRms = Math.sqrt(totalSquares / Math.max(1, totalSamples))
  const activeRms = moments.filter(moment => !moment.isSilence).map(moment => moment.rms)
  const sorted = [...activeRms].sort((a, b) => a - b)
  const emphasisThreshold = sorted.length
    ? Math.max(averageRms * 1.65, sorted[Math.floor(sorted.length * 0.8)] ?? averageRms * 1.65)
    : Number.POSITIVE_INFINITY

  for (const moment of moments) {
    moment.isEmphasis = !moment.isSilence && moment.rms >= emphasisThreshold && moment.peak > 0.04
  }

  const silenceDuration = moments.reduce(
    (sum, moment) => sum + (moment.isSilence ? moment.end - moment.start : 0),
    0,
  )
  const emphasisTimes = moments.filter(moment => moment.isEmphasis).map(moment => (moment.start + moment.end) / 2)

  return {
    duration: samples.length / sampleRate,
    averageRms,
    silenceRatio: silenceDuration / Math.max(0.001, samples.length / sampleRate),
    moments,
    emphasisTimes,
  }
}

export function getAudioSignals(
  analysis: AudioAnalysis | null | undefined,
  start: number,
  end: number,
) {
  if (!analysis) return { silenceRatio: 0, emphasisCount: 0, averageRms: 0 }
  const selected = analysis.moments.filter(moment => moment.end > start && moment.start < end)
  if (!selected.length) return { silenceRatio: 0, emphasisCount: 0, averageRms: 0 }
  return {
    silenceRatio: selected.filter(moment => moment.isSilence).length / selected.length,
    emphasisCount: selected.filter(moment => moment.isEmphasis).length,
    averageRms: selected.reduce((sum, moment) => sum + moment.rms, 0) / selected.length,
  }
}
