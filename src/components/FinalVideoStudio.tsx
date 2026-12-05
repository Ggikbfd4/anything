import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { isCancellation } from '../engine/audio/uploadStatus'
import {
  DEFAULT_FINAL_CAPTION_SETTINGS,
  capiteDefaultsForStyle,
  captionMergeFingerprint,
  clipLocalCues,
} from '../engine/captions/finalStyles'
import type { FinalCaptionSettings } from '../engine/captions/finalStyles'
import { exportFinalCaptionedClip } from '../engine/captions/finalExport'
import type { CaptionCue } from '../engine/captions/generator'
import { findActiveCaption } from '../engine/captions/preview'
import { downloadBlob } from '../engine/clips/download'
import { BUNDLED_FONTS } from '../engine/clips/subtitleFont'
import { CapiteCaptionStage } from './CapiteCaptionStage'
import { CapiteStyleGallery } from './CapiteStyleGallery'
import '../final-studio.css'

/**
 * The automatic post-render caption editor. It opens as soon as the first
 * render finishes, works on the real encoded clip blob, and burns the chosen
 * caption settings into a separate final MP4 when Merge Captions is pressed.
 * Download with Captions only appears once that burned-in MP4 is ready.
 */
export type FinalVideoStudioProps = {
  sourceBlob: Blob
  /** Full-transcript cues; this component keeps only the rendered clip's range. */
  cues: CaptionCue[]
  clipStart: number
  clipEnd: number
  /** Output frame size of the already cropped/rendered clip. */
  width: number
  height: number
  fileName: string
  onClose: () => void
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const formatTime = (value: number) => {
  if (!Number.isFinite(value)) return '0:00'
  const seconds = Math.max(0, value)
  const whole = Math.floor(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}.${String(Math.floor((seconds - whole) * 10))}`
}

function rewriteCueWords(cue: CaptionCue, text: string): CaptionCue {
  const tokens = text.trim().split(/\s+/u).filter(Boolean)
  if (!tokens.length) return { ...cue, text: '', words: [], timingSource: 'estimated' }
  const span = Math.max(0.05, cue.end - cue.start)
  return {
    ...cue,
    text: tokens.join(' '),
    // Edited words are re-distributed inside the cue; that is not forced alignment.
    timingSource: 'estimated',
    words: tokens.map((token, index) => ({
      ...cue.words[index],
      text: token,
      start: cue.start + (span * index) / tokens.length,
      end: cue.start + (span * (index + 1)) / tokens.length,
    })),
  }
}

function rescaleCueTiming(cue: CaptionCue, start: number, end: number, maxDuration: number): CaptionCue {
  const safeStart = clamp(start, 0, Math.max(0, maxDuration - 0.05))
  const safeEnd = clamp(end, safeStart + 0.05, maxDuration)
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

function Slider({
  label, value, min, max, step, display, onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  display?: string
  onChange: (value: number) => void
}) {
  return (
    <label className="final-field final-field--slider">
      <span>{label}<strong>{display ?? value}</strong></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={event => onChange(Number(event.target.value))} />
    </label>
  )
}

export default function FinalVideoStudio({
  sourceBlob, cues, clipStart, clipEnd, width, height, fileName, onClose,
}: FinalVideoStudioProps) {
  const [sourceUrl] = useState(() => URL.createObjectURL(sourceBlob))
  const [settings, setSettings] = useState<FinalCaptionSettings>({ ...DEFAULT_FINAL_CAPTION_SETTINGS })
  const [localCues, setLocalCues] = useState<CaptionCue[]>(() => clipLocalCues(cues, clipStart, clipEnd))
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [merged, setMerged] = useState<{ blob: Blob; url: string; fingerprint: string } | null>(null)
  const [progress, setProgress] = useState({ fraction: 0, status: '' })
  const [error, setError] = useState('')
  const videoRef = useRef<HTMLVideoElement>(null)
  const mergeControllerRef = useRef<AbortController | null>(null)
  const mergedUrlRef = useRef<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const duration = Math.max(0.1, clipEnd - clipStart)
  const active = useMemo(() => findActiveCaption(localCues, time), [localCues, time])
  const effectiveCues = useMemo(
    () => localCues.filter(cue => cue.text.trim() && cue.end > cue.start),
    [localCues],
  )
  const editorChangedRef = useRef(false)

  /** A merged MP4 is only valid for the exact editor state that produced it. */
  const clearMerged = useCallback((status = '') => {
    if (mergedUrlRef.current) {
      URL.revokeObjectURL(mergedUrlRef.current)
      mergedUrlRef.current = null
    }
    setMerged(null)
    setProgress({ fraction: 0, status })
    setError('')
  }, [])

  const patch = useCallback((updates: Partial<FinalCaptionSettings>) => {
    editorChangedRef.current = true
    if (mergedUrlRef.current) clearMerged('Caption settings changed — merge again to update the video.')
    setSettings(previous => ({ ...previous, ...updates }))
  }, [clearMerged])

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialogRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key === ' ' && !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement)) {
        event.preventDefault()
        const video = videoRef.current
        if (!video) return
        if (video.paused) void video.play().catch(() => undefined)
        else video.pause()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      mergeControllerRef.current?.abort()
      if (mergedUrlRef.current) URL.revokeObjectURL(mergedUrlRef.current)
      URL.revokeObjectURL(sourceUrl)
      previousFocus?.focus()
    }
  }, [onClose, sourceUrl])

  const seek = useCallback((value: number) => {
    const target = clamp(value, 0, duration)
    const video = videoRef.current
    if (video) video.currentTime = target
    setTime(target)
  }, [duration])

  const togglePlay = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    if (video.paused) void video.play().catch(reason => setError(reason instanceof Error ? reason.message : 'Playback could not start.'))
    else video.pause()
  }, [])

  const toggleMute = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    video.muted = !video.muted
    setMuted(video.muted)
  }, [])

  const updateCueText = (index: number, text: string) => {
    editorChangedRef.current = true
    if (mergedUrlRef.current) clearMerged('Caption text changed — merge again to update the video.')
    setLocalCues(previous => previous.map((cue, cueIndex) => cueIndex === index ? rewriteCueWords(cue, text) : cue))
  }

  const updateCueTiming = (index: number, start: number, end: number) => {
    editorChangedRef.current = true
    if (mergedUrlRef.current) clearMerged('Caption timing changed — merge again to update the video.')
    setLocalCues(previous => previous.map((cue, cueIndex) =>
      cueIndex === index ? rescaleCueTiming(cue, start, end, duration) : cue))
  }

  const deleteCue = (index: number) => {
    editorChangedRef.current = true
    if (mergedUrlRef.current) clearMerged('A caption was removed — merge again to update the video.')
    setLocalCues(previous => previous.filter((_, cueIndex) => cueIndex !== index))
  }

  /** Renders the current editor state into a real MP4. Download stays locked until this succeeds. */
  const mergeCaptions = async () => {
    if (busy) return
    mergeControllerRef.current?.abort()
    clearMerged()
    const controller = new AbortController()
    mergeControllerRef.current = controller
    editorChangedRef.current = false
    const fingerprint = captionMergeFingerprint(settings, effectiveCues)
    setBusy(true)
    setProgress({ fraction: 0, status: 'Preparing the final video…' })
    try {
      const result = await exportFinalCaptionedClip({
        sourceBlob,
        cues: effectiveCues,
        settings,
        width,
        height,
        duration,
        signal: controller.signal,
        onProgress: (fraction, status) => setProgress({ fraction, status }),
      })
      // If a control was touched while FFmpeg was running, do not present the
      // stale render as if it matched the editor.
      if (editorChangedRef.current) {
        throw new Error('Caption settings changed while merging. Please merge again with the latest settings.')
      }
      const url = URL.createObjectURL(result.blob)
      mergedUrlRef.current = url
      setMerged({ blob: result.blob, url, fingerprint })
      setProgress({ fraction: 1, status: 'Captions merged — the preview now shows the burned-in MP4.' })
    } catch (reason) {
      if (isCancellation(reason) || controller.signal.aborted) {
        setProgress({ fraction: 0, status: 'Merge cancelled. Nothing was downloaded.' })
      } else {
        setError(reason instanceof Error ? reason.message : 'The captions could not be merged into the video.')
        setProgress({ fraction: 0, status: '' })
      }
    } finally {
      if (mergeControllerRef.current === controller) mergeControllerRef.current = null
      setBusy(false)
    }
  }

  /** Only downloads a merged MP4 whose fingerprint still matches the editor. */
  const downloadMerged = () => {
    if (!merged || busy) return
    if (captionMergeFingerprint(settings, effectiveCues) !== merged.fingerprint) {
      clearMerged('Caption settings changed — merge again before downloading.')
      setError('The merged video no longer matches the editor. Merge again to update it.')
      return
    }
    downloadBlob(merged.blob, `${fileName.replace(/\.mp4$/i, '')}-captioned.mp4`)
    setProgress({ fraction: 1, status: 'Download started — captions are permanently in this MP4.' })
  }

  const captionVars = {
    '--caption-highlight': settings.highlightColor,
  } as CSSProperties

  return (
    <div className="final-studio-backdrop" role="presentation">
      <div className="final-studio" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="final-studio-title" tabIndex={-1} style={captionVars}>
        <header className="final-studio__header">
          <div>
            <span className="final-studio__eyebrow">Render complete · Caption editor</span>
            <h2 id="final-studio-title">Style your captions, merge them into the video, then download</h2>
          </div>
          <button type="button" className="final-btn final-btn--ghost" onClick={onClose} aria-label="Close caption editor">Close ✕</button>
        </header>

        <div className="final-studio__body">
          <aside className="final-studio__sidebar" aria-label="Caption customization">
            <details open>
              <summary>Capite caption style</summary>
              <CapiteStyleGallery
                value={settings.style}
                onChange={next => patch(capiteDefaultsForStyle(next as FinalCaptionSettings['style']))}
                compact
                collapsible
                initialVisible={4}
                showDetails={false}
              />
            </details>

            <details open>
              <summary>Font &amp; text</summary>
              <label className="final-field">
                <span>Typeface</span>
                <select value={settings.fontId} onChange={event => patch({ fontId: event.target.value })}>
                  {BUNDLED_FONTS.map(font => <option key={font.id} value={font.id}>{font.label}{font.arabic ? ' · Arabic' : ''}</option>)}
                </select>
              </label>
              <Slider label="Size" value={settings.fontSize} min={12} max={200} step={1} display={`${settings.fontSize} px`} onChange={fontSize => patch({ fontSize })} />
              <Slider label="Weight" value={settings.fontWeight} min={100} max={900} step={100} onChange={fontWeight => patch({ fontWeight })} />
              <Slider label="Letter spacing" value={settings.letterSpacing} min={-2} max={8} step={0.5} display={`${settings.letterSpacing} px`} onChange={letterSpacing => patch({ letterSpacing })} />
              <label className="final-field">
                <span>Language</span>
                <select value={settings.language} onChange={event => patch({ language: event.target.value })}>
                  <option value="en">English (Latin)</option>
                  <option value="ar">Arabic (RTL)</option>
                  <option value="ur">Urdu (RTL)</option>
                  <option value="fa">Persian (RTL)</option>
                  <option value="hi">Hindi</option>
                  <option value="zh">Chinese</option>
                  <option value="ja">Japanese</option>
                  <option value="ko">Korean</option>
                  <option value="ru">Russian</option>
                  <option value="he">Hebrew (RTL)</option>
                </select>
              </label>
              <div className="final-checks">
                <label><input type="checkbox" checked={settings.italic} onChange={event => patch({ italic: event.target.checked })} /> Italic</label>
                <label><input type="checkbox" checked={settings.uppercase} onChange={event => patch({ uppercase: event.target.checked, textCasing: event.target.checked ? 'uppercase' : 'original' })} /> Uppercase</label>
              </div>
            </details>

            <details>
              <summary>Colour, background &amp; shadow</summary>
              <div className="final-colors">
                <label><span>Text</span><input type="color" value={settings.color} onChange={event => patch({ color: event.target.value })} /></label>
                <label><span>Highlight</span><input type="color" value={settings.highlightColor} onChange={event => patch({ highlightColor: event.target.value })} /></label>
                <label><span>Outline</span><input type="color" value={settings.outlineColor} onChange={event => patch({ outlineColor: event.target.value })} /></label>
                <label><span>Box</span><input type="color" value={settings.backgroundColor} onChange={event => patch({ backgroundColor: event.target.value })} /></label>
              </div>
              <div className="final-checks">
                <label><input type="checkbox" checked={settings.outline} onChange={event => patch({ outline: event.target.checked })} /> Outline</label>
                <label><input type="checkbox" checked={settings.box} onChange={event => patch({ box: event.target.checked })} /> Highlight box</label>
              </div>
              <Slider label="Outline" value={settings.outlineWidth} min={0} max={12} step={0.5} display={`${settings.outlineWidth} px`} onChange={outlineWidth => patch({ outlineWidth })} />
              <Slider label="Shadow" value={settings.shadow} min={0} max={12} step={0.5} onChange={shadow => patch({ shadow })} />
            </details>

            <details open>
              <summary>Position &amp; animation</summary>
              <p className="final-hint">Drag the caption on the video to move it, or use the slider. Capite positions captions as a percentage from the bottom.</p>
              <Slider label="Position from bottom" value={settings.captionPosition} min={2} max={90} step={1} display={`${settings.captionPosition}%`} onChange={captionPosition => patch({ captionPosition })} />
              <Slider label="Horizontal position" value={Math.round(settings.x * 100)} min={10} max={90} step={1} display={`${Math.round(settings.x * 100)}%`} onChange={x => patch({ x: x / 100 })} />
              <label className="final-field">
                <span>Weight transition</span>
                <select value={settings.weightTransition} onChange={event => patch({ weightTransition: event.target.value })}>
                  <option value="none">Uniform weight</option>
                  <option value="light-to-bold">Light → bold pop</option>
                  <option value="bold-to-light">Bold → light pop</option>
                </select>
              </label>
            </details>

            <details>
              <summary>Caption lines ({localCues.length})</summary>
              <div className="cue-list">
                {localCues.length === 0 && <p className="final-hint">No transcript cues overlap this clip. You can still export the styled video without captions.</p>}
                {localCues.map((cue, index) => (
                  <div key={`${cue.start}-${index}`} className={`cue-row${active.cue === cue ? ' active' : ''}`}>
                    <div className="cue-row__head">
                      <button type="button" className="cue-row__seek" onClick={() => seek(cue.start)}>{formatTime(cue.start)} → {formatTime(cue.end)}</button>
                      <button type="button" className="cue-row__delete" onClick={() => deleteCue(index)} aria-label={`Delete caption ${index + 1}`}>✕</button>
                    </div>
                    <textarea rows={2} value={cue.text} onChange={event => updateCueText(index, event.target.value)} aria-label={`Caption ${index + 1} text`} />
                    <div className="cue-row__times">
                      <label>Start <input type="number" min={0} max={duration} step={0.1} value={Number(cue.start.toFixed(2))} onChange={event => updateCueTiming(index, Number(event.target.value), cue.end)} /></label>
                      <label>End <input type="number" min={0} max={duration} step={0.1} value={Number(cue.end.toFixed(2))} onChange={event => updateCueTiming(index, cue.start, Number(event.target.value))} /></label>
                    </div>
                  </div>
                ))}
              </div>
            </details>

            <section className="final-merge" aria-label="Merge captions into the video">
              <h3>Merge captions into video</h3>
              <p className="final-hint">Burns the exact look you see in the preview — style, colours, font size, position, animation and word timing — into the MP4. Your audio stays in the file.</p>
              <p className="final-merge__status" aria-live="polite">
                {progress.status || (merged ? 'Merge complete. Your video is ready.' : 'Not merged yet — the preview captions are still editable overlays.')}
              </p>
              <button
                type="button"
                className="final-btn final-btn--primary final-merge__button"
                onClick={() => void mergeCaptions()}
                disabled={busy}
                title="Render the current captions into the video pixels"
              >
                {busy ? 'Merging captions…' : 'Merge Captions'}
              </button>
              {merged && (
                <button
                  type="button"
                  className="final-btn final-merge__button final-merge__download"
                  onClick={downloadMerged}
                  title="Save the MP4 with captions permanently burned in"
                >
                  Download with Captions
                </button>
              )}
              {merged && <p className="final-merge__done">✓ Captions are now part of the video pixels. Preview switched to the merged file.</p>}
              {error && <p className="final-error" role="alert">{error}</p>}
            </section>
          </aside>

          <section className="final-studio__work">
            <div className="final-preview">
              <CapiteCaptionStage
                src={merged ? merged.url : sourceUrl}
                videoRef={videoRef}
                cues={localCues}
                time={time}
                onTimeChange={setTime}
                settings={{ ...settings, playResX: width, playResY: height }}
                editable={!merged}
                onPositionChange={position => patch({ captionPosition: position.captionPosition, x: position.x })}
                onPlayStateChange={setPlaying}
                hideControls
                hideCaptions={Boolean(merged)}
                badge={merged ? `${width}×${height} · captions burned in` : `${width}×${height} · ${settings.style.replace(/-/g, ' ')} · preview overlay`}
              />
            </div>

            <div className="final-controls" aria-label="Video playback controls">
              <button type="button" className="final-btn" onClick={togglePlay}>{playing ? '❚❚ Pause' : '▶ Play'}</button>
              <button type="button" className="final-btn final-btn--ghost" onClick={() => seek(0)}>↺ Start</button>
              <input
                className="final-seek"
                type="range"
                min={0}
                max={duration}
                step={0.05}
                value={clamp(time, 0, duration)}
                onChange={event => seek(Number(event.target.value))}
                aria-label="Seek through the rendered clip"
              />
              <span className="final-time">{formatTime(time)} / {formatTime(duration)}</span>
              <button type="button" className="final-btn final-btn--ghost" onClick={toggleMute}>{muted ? '🔇 Unmute' : '🔊 Mute'}</button>
            </div>

            <div className="final-export" aria-live="polite">
              <div className="final-export__message">
                <strong>{progress.status || (merged ? 'Merged video ready to download.' : 'Ready to merge')}</strong>
                <span>{merged ? 'The preview is the actual merged MP4 with burned-in captions.' : 'Use Merge Captions in the options panel to burn captions into the video.'}</span>
              </div>
              <div className="final-progress"><span style={{ width: `${Math.round(progress.fraction * 100)}%` }} /></div>
              <div className="final-export__actions">
                <button type="button" className="final-btn final-btn--ghost" onClick={onClose}>Close</button>
                {busy && <button type="button" className="final-btn final-btn--ghost" onClick={() => mergeControllerRef.current?.abort()}>Cancel merge</button>}
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
