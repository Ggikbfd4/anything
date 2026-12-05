import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import type { CaptionCue } from '../engine/captions/generator'
import { CapiteCaptionStage } from './CapiteCaptionStage'
import { CapiteStyleGallery } from './CapiteStyleGallery'
import { ReelTimeline } from './ReelTimeline'
import { BUNDLED_FONTS } from '../engine/clips/subtitleFont'
import { DEFAULT_CAPITE_STYLE, capiteStyle } from '../engine/captions/capiteStyles'
import {
  cueAtTime,
  fetchServerCaptions,
  patchCueWord,
  renderServerCaptions,
  rescaleCueTiming,
  rewriteCueWords,
  saveServerCaptions,
} from '../engine/server/captions'
import type {
  ServerCaptionRender,
  ServerCaptionSettings,
  ServerCaptionState,
  ServerCaptionStyle,
} from '../engine/server/captions'
import {
  deleteSegment,
  editedToOriginal,
  formatTimecode,
  fullSegment,
  normalizeSegments,
  originalToEdited,
  remapCues,
  segmentsDuration,
  splitAt,
} from '../engine/server/timeline'
import type { TimelineSegment } from '../engine/server/timeline'

type Props = {
  token: string
  jobId: string
  clipName: string
  clipIndex: number
  sourceName: string
  videoUrl: string
  onClose: () => void
  /** The clip was re-rendered; the project list and player can refresh. */
  onRendered: () => void
}

const API_BASE = ((import.meta as ImportMeta & { env?: Record<string, string> }).env?.VITE_API_URL || '').replace(/\/$/, '')

const formatTime = (value: number) => {
  const seconds = Math.max(0, Number.isFinite(value) ? value : 0)
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}.${Math.floor((seconds % 1) * 10)}`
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
    <label className="sc-field sc-field--slider">
      <span>{label}<strong>{display ?? value}</strong></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={event => onChange(Number(event.target.value))} />
    </label>
  )
}

/**
 * Reel editor for server clips: a multi-section timeline (trim, split, delete),
 * Capite caption editing with two-axis positioning, and a real re-render of the
 * MP4 through the existing FastAPI/libass pipeline.
 */
export function ServerCaptionEditor({
  token, jobId, clipName, clipIndex, sourceName, videoUrl, onClose, onRendered,
}: Props) {
  const [state, setState] = useState<ServerCaptionState | null>(null)
  const [style, setStyle] = useState<ServerCaptionStyle>(DEFAULT_CAPITE_STYLE)
  const [settings, setSettings] = useState<ServerCaptionSettings | null>(null)
  const [cues, setCues] = useState<CaptionCue[]>([])
  const [segments, setSegments] = useState<TimelineSegment[]>([])
  const [selectedSegment, setSelectedSegment] = useState(0)
  const [time, setTime] = useState(0)
  const [originalTime, setOriginalTime] = useState(0)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<'save' | 'render' | null>(null)
  const [render, setRender] = useState<ServerCaptionRender | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [dirty, setDirty] = useState(false)
  const [previewUrl, setPreviewUrl] = useState('')
  const [previewLoading, setPreviewLoading] = useState(true)
  const [previewFallback, setPreviewFallback] = useState(false)
  const [renderedUrl, setRenderedUrl] = useState('')
  const [renderedVersion, setRenderedVersion] = useState(0)
  const [showRendered, setShowRendered] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  // The parent refreshes the rendered MP4 after a render; that must not reload
  // the clean preview or interrupt playback in the editor.
  const videoUrlRef = useRef(videoUrl)
  useEffect(() => {
    videoUrlRef.current = videoUrl
  }, [videoUrl])
  // Cues as of the last save/load, mapped on the timeline they belong to.
  // Timeline drags always remap from this base instead of compounding remaps,
  // so a live drag cannot lose words and extending a trim restores them.
  const baseRef = useRef<{ cues: CaptionCue[]; segments: TimelineSegment[] } | null>(null)
  const pollRef = useRef<AbortController | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const activeRowRef = useRef<HTMLDivElement>(null)
  const [autoScroll, setAutoScroll] = useState(true)

  const originalDuration = Math.max(
    0.1,
    state?.originalDuration ??
      (state?.clipEnd !== undefined && state?.clipStart !== undefined
        ? state.clipEnd - state.clipStart
        : state?.duration ?? 0.1),
  )
  const editedDuration = useMemo(() => Math.max(0.1, segmentsDuration(segments)), [segments])

  const applyState = useCallback((next: ServerCaptionState) => {
    setState(next)
    setStyle(next.style)
    setSettings(next.settings)
    setCues(next.cues)
    const duration = Math.max(
      0.1,
      next.originalDuration ??
        (next.clipEnd !== undefined && next.clipStart !== undefined ? next.clipEnd - next.clipStart : next.duration),
    )
    const nextSegments = next.segments?.length ? next.segments : fullSegment(duration)
    setSegments(nextSegments)
    setSelectedSegment(index => Math.min(index, nextSegments.length - 1))
    setRender(next.render ?? null)
    setDirty(false)
    baseRef.current = { cues: next.cues, segments: nextSegments }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    fetchServerCaptions(token, jobId, clipName, controller.signal)
      .then(applyState)
      .catch(reason => {
        if (controller.signal.aborted) return
        setError(reason instanceof Error ? reason.message : 'Could not load this Reel.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [applyState, clipName, jobId, token])

  // The clean (uncaptioned) preview is rendered once on the server and cached;
  // the editor draws the new captions over it instead of stacking on old ones.
  useEffect(() => {
    let active = true
    let objectUrl = ''
    fetch(`${API_BASE}/api/jobs/${jobId}/clips/${clipName}/preview`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(response => {
        if (!response.ok) throw new Error('preview unavailable')
        return response.blob()
      })
      .then(blob => {
        if (!active) return
        objectUrl = URL.createObjectURL(blob)
        setPreviewUrl(objectUrl)
        setPreviewFallback(false)
      })
      .catch(() => {
        if (!active) return
        setPreviewUrl(videoUrlRef.current)
        setPreviewFallback(true)
      })
      .finally(() => {
        if (active) setPreviewLoading(false)
      })
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [clipName, jobId, token])

  useEffect(() => {
    if (!renderedVersion) return
    let active = true
    let objectUrl = ''
    fetch(`${API_BASE}/api/jobs/${jobId}/clips/${clipName}?v=${renderedVersion}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    })
      .then(response => {
        if (!response.ok) throw new Error('video unavailable')
        return response.blob()
      })
      .then(blob => {
        if (!active) return
        objectUrl = URL.createObjectURL(blob)
        setRenderedUrl(objectUrl)
      })
      .catch(() => {
        if (active) setError('The rendered video could not be loaded. Reopen the Reel to see it.')
      })
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [clipName, jobId, renderedVersion, token])

  // timeupdate fires only a few times per second; watched frame by frame a
  // deleted section would still be audible for a moment. This keeps playback
  // inside the kept sections and stops at the trimmed end.
  useEffect(() => {
    if (showRendered || !segments.length) return
    let frame = 0
    const tick = () => {
      const video = videoRef.current
      if (video && !video.paused && video.readyState >= 2) {
        const current = video.currentTime
        const first = segments[0]
        const last = segments[segments.length - 1]
        const inside = segments.some(segment => current >= segment.start - 0.01 && current <= segment.end + 0.01)
        if (current < first.start - 0.01) {
          video.currentTime = first.start
        } else if (current > last.end + 0.01) {
          video.pause()
          video.currentTime = last.end
        } else if (!inside) {
          const next = segments.find(segment => segment.start > current)
          if (next) video.currentTime = next.start
        }
      }
      frame = window.requestAnimationFrame(tick)
    }
    frame = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(frame)
  }, [segments, showRendered])

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialogRef.current?.focus()
    return () => {
      pollRef.current?.abort()
      previousFocus?.focus()
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (dirty && !window.confirm('Discard the unsaved changes to this Reel?')) return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [dirty, onClose])

  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const patchSettings = (patch: Partial<ServerCaptionSettings>) => {
    setSettings(previous => previous ? { ...previous, ...patch } : previous)
    setDirty(true)
    setNotice('')
    setShowRendered(false)
  }

  /**
   * Selecting a template restores that template's own typography and colours.
   * Keeping the previous style's overrides would silently change the look of
   * the new template, which is exactly what the gallery is meant to prevent.
   */
  const applyStyle = (nextStyle: ServerCaptionStyle) => {
    setStyle(nextStyle)
    setDirty(true)
    setNotice('')
    setShowRendered(false)
    if (nextStyle === 'none') {
      setSettings(previous => previous ? { ...previous, style: nextStyle } : previous)
      return
    }
    const config = capiteStyle(nextStyle)
    if (!config) return
    setSettings(previous => {
      if (!previous) return previous
      const font = BUNDLED_FONTS.find(entry => entry.family.toLowerCase() === config.fontName.toLowerCase())
      return {
        ...previous,
        style: nextStyle,
        fontId: font?.id ?? previous.fontId,
        fontFamily: config.fontName,
        fontSize: config.fontSize,
        fontWeight: config.bold ? 900 : 400,
        italic: config.italic,
        letterSpacing: config.letterSpacing,
        color: config.primaryColor,
        highlightColor: config.highlightColor,
        outlineColor: config.outlineColor,
        backgroundColor: config.highlightColor,
        box: config.animationType === 'box',
        outlineWidth: config.outlineSize,
        shadow: config.shadowDepth,
      }
    })
  }

  const patchCue = (index: number, next: CaptionCue) => {
    const nextCues = cues.map((cue, cueIndex) => cueIndex === index ? next : cue)
    setCues(nextCues)
    baseRef.current = { cues: nextCues, segments }
    setDirty(true)
    setNotice('')
    setShowRendered(false)
  }

  const activeCue = useMemo(() => cueAtTime(cues, time), [cues, time])

  // Keep the playing cue visible in a long cue list without fighting the user:
  // scrolling the list manually turns follow mode off until they jump back.
  useEffect(() => {
    if (!autoScroll) return
    const list = listRef.current
    const row = activeRowRef.current
    if (!list || !row) return
    const listRect = list.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    if (rowRect.top < listRect.top || rowRect.bottom > listRect.bottom) {
      list.scrollTo({
        top: Math.max(0, list.scrollTop + rowRect.top - listRect.top - list.clientHeight / 3),
        behavior: 'smooth',
      })
    }
  }, [activeCue, autoScroll])

  const seekOriginal = (value: number) => {
    const target = Math.max(0, Math.min(originalDuration, value))
    const video = videoRef.current
    if (video && !showRendered) video.currentTime = target
    setOriginalTime(target)
    setTime(originalToEdited(segments, target) ?? 0)
  }

  const handleTime = (videoTime: number) => {
    if (showRendered) {
      setTime(videoTime)
      const original = editedToOriginal(segments, videoTime)
      if (original !== null) setOriginalTime(original)
      return
    }
    setOriginalTime(videoTime)
    const inside = segments.some(segment => videoTime >= segment.start - 0.01 && videoTime <= segment.end + 0.01)
    if (!inside) {
      const next = segments.find(segment => segment.start > videoTime)
      const target = next ? next.start : segments[segments.length - 1]?.end ?? 0
      const video = videoRef.current
      if (video && Math.abs(video.currentTime - target) > 0.05) video.currentTime = target
      setOriginalTime(target)
      setTime(originalToEdited(segments, target) ?? 0)
      return
    }
    setTime(originalToEdited(segments, videoTime) ?? 0)
  }

  const changeTimeline = (next: TimelineSegment[], remap = true) => {
    let normalized: TimelineSegment[]
    try {
      normalized = normalizeSegments(next, originalDuration)
    } catch {
      return
    }
    if (remap) {
      const base = baseRef.current
      setCues(remapCues(base?.cues ?? cues, base?.segments ?? segments, normalized))
    }
    setSegments(normalized)
    setSelectedSegment(index => Math.min(index, normalized.length - 1))
    setDirty(true)
    setNotice('')
    setShowRendered(false)
    const mapped = originalToEdited(normalized, originalTime)
    if (mapped === null) {
      const target = normalized.find(segment => segment.start > originalTime)?.start
        ?? normalized[normalized.length - 1]?.end
        ?? 0
      setOriginalTime(target)
      setTime(originalToEdited(normalized, target) ?? 0)
      if (videoRef.current) videoRef.current.currentTime = target
    } else {
      setTime(mapped)
    }
  }

  const splitHere = () => {
    const next = splitAt(segments, originalTime)
    if (next.length === segments.length) {
      setNotice('Move the playhead inside a section (away from its edges) to split it.')
      return
    }
    changeTimeline(next, false)
    setNotice('Section split at the playhead.')
  }

  const removeSelected = () => {
    if (segments.length <= 1) {
      setNotice('A Reel needs at least one section. Trim it instead of deleting the last one.')
      return
    }
    changeTimeline(deleteSegment(segments, selectedSegment), true)
    setNotice('Section removed. The deleted part is gone from the edit, not from the source video.')
  }

  const persist = useCallback(async (): Promise<ServerCaptionState | null> => {
    if (!settings) return null
    const saved = await saveServerCaptions(token, jobId, clipName, { style, settings, cues, segments })
    applyState(saved)
    return saved
  }, [applyState, clipName, cues, jobId, segments, settings, style, token])

  const save = async () => {
    if (busy) return
    setBusy('save')
    setError('')
    try {
      await persist()
      setNotice('Changes saved. They survive a refresh; render the video to apply them to the MP4.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save this Reel.')
    } finally {
      setBusy(null)
    }
  }

  const waitForRender = async (controller: AbortController) => {
    setRender({ status: 'queued', progress: 0, message: 'Waiting for the renderer…' })
    while (!controller.signal.aborted) {
      await new Promise(resolve => window.setTimeout(resolve, 1500))
      const next = await fetchServerCaptions(token, jobId, clipName, controller.signal)
      setRender(next.render ?? null)
      const status = next.render?.status
      if (status === 'done') {
        setNotice('The Reel was re-rendered. The preview now shows the final MP4.')
        setRenderedVersion(version => version + 1)
        setShowRendered(true)
        onRendered()
        return
      }
      if (status === 'error') {
        throw new Error(next.render?.message || 'The render failed.')
      }
    }
  }

  const renderVideo = async () => {
    if (busy) return
    setBusy('render')
    setError('')
    setNotice('')
    pollRef.current?.abort()
    const controller = new AbortController()
    pollRef.current = controller
    try {
      await persist()
      await renderServerCaptions(token, jobId, clipName, controller.signal)
      await waitForRender(controller)
    } catch (reason) {
      if (controller.signal.aborted) return
      setError(reason instanceof Error ? reason.message : 'Could not render this Reel.')
    } finally {
      if (pollRef.current === controller) pollRef.current = null
      setBusy(null)
    }
  }

  const close = () => {
    if (dirty && !window.confirm('Discard the unsaved changes to this Reel?')) return
    onClose()
  }

  const sessionExpired = /401|403|expired|authentication|session/i.test(error)
  const progress = Math.max(0, Math.min(1, Number(render?.progress ?? 0)))
  const captionVars = settings ? { '--sc-highlight': settings.highlightColor } as CSSProperties : undefined
  const selected = segments[selectedSegment]
  const previewSrc = showRendered ? (renderedUrl || videoUrl) : (previewUrl || videoUrl)

  return (
    <div className="sc-backdrop" role="presentation" onClick={event => event.stopPropagation()}>
      <div className="sc-editor sc-editor--reel" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="sc-title" tabIndex={-1} style={captionVars}>
        <header className="sc-header">
          <div className="sc-header__title">
            <span className="studio-eyebrow">REEL EDITOR</span>
            <h2 id="sc-title">
              {sourceName}
              <span className="sc-header__clip"> — Clip #{clipIndex}</span>
            </h2>
            <p>
              {formatTimecode(editedDuration)} edited · {segments.length} {segments.length === 1 ? 'section' : 'sections'}
              {dirty ? ' · unsaved changes' : ' · saved'}
            </p>
          </div>
          <div className="sc-header__actions">
            <button type="button" className="glass-btn glass-btn--small" onClick={() => void save()} disabled={busy !== null || !dirty}>
              {busy === 'save' ? 'Saving…' : 'Save changes'}
            </button>
            <button type="button" className="glass-btn glass-btn--small glass-btn--primary" onClick={() => void renderVideo()} disabled={busy !== null}>
              {busy === 'render' ? 'Rendering…' : 'Render video'}
            </button>
            <button type="button" className="glass-btn glass-btn--small" onClick={close}>Close</button>
          </div>
        </header>

        {loading ? (
          <div className="sc-loading"><span className="mini-spinner" aria-hidden="true" /> Loading this Reel…</div>
        ) : error && !settings ? (
          <div className="sc-error-box" role="alert">
            <p>{error}</p>
            <button type="button" className="glass-btn glass-btn--small" onClick={close}>Close</button>
          </div>
        ) : settings ? (
          <div className="sc-body">
            <section className="sc-preview" aria-label="Reel preview">
              {previewLoading && !showRendered ? (
                <div className="sc-preview__loading"><span className="mini-spinner" aria-hidden="true" /> Preparing the clean preview (first time only)…</div>
              ) : (
                <CapiteCaptionStage
                  src={previewSrc}
                  videoRef={videoRef}
                  cues={cues}
                  time={time}
                  onTimeChange={handleTime}
                  settings={{ ...settings, style }}
                  editable={!showRendered}
                  onPositionChange={position => patchSettings(position)}
                  hideCaptions={showRendered}
                  badge={
                    showRendered
                      ? 'Rendered MP4 · captions burned in'
                      : activeCue
                        ? `Cue: ${activeCue.text}`
                        : 'No caption at this moment'
                  }
                />
              )}

              <div className="reel-preview__bar">
                <button
                  type="button"
                  className={`glass-btn glass-btn--small${showRendered ? '' : ' is-active'}`}
                  onClick={() => setShowRendered(false)}
                >
                  Edit preview
                </button>
                <button
                  type="button"
                  className={`glass-btn glass-btn--small${showRendered ? ' is-active' : ''}`}
                  onClick={() => setShowRendered(true)}
                  disabled={!renderedUrl && !videoUrl}
                >
                  Rendered MP4
                </button>
                {previewFallback && <span className="sc-hint">Clean preview unavailable; using the last rendered clip.</span>}
              </div>

              <div className="reel-timeline-panel">
                <div className="sc-section-head">
                  <strong>Timeline</strong>
                  <span>{formatTimecode(editedDuration)} kept of {formatTimecode(originalDuration)}</span>
                </div>
                <ReelTimeline
                  duration={originalDuration}
                  segments={segments}
                  currentTime={originalTime}
                  selected={selectedSegment}
                  disabled={showRendered}
                  onSelect={setSelectedSegment}
                  onChange={next => changeTimeline(next)}
                  onSeek={seekOriginal}
                />
                <div className="reel-timeline__actions">
                  <button type="button" className="glass-btn glass-btn--small" onClick={splitHere} disabled={showRendered}>
                    Split at playhead
                  </button>
                  <button type="button" className="glass-btn glass-btn--small" onClick={removeSelected} disabled={showRendered || segments.length <= 1}>
                    Delete section
                  </button>
                  <span className="sc-hint">Drag a section’s edges to trim it. Removed parts never play in the preview.</span>
                </div>
                {selected && (
                  <div className="sc-cue__times reel-timeline__numbers">
                    <label>
                      Section start
                      <input
                        type="number"
                        min={selectedSegment > 0 ? segments[selectedSegment - 1].end : 0}
                        max={selected.end - 0.2}
                        step={0.1}
                        disabled={showRendered}
                        value={Number(selected.start.toFixed(2))}
                        onChange={event => {
                          const next = segments.map((segment, index) => index === selectedSegment
                            ? { ...segment, start: Number(event.target.value) }
                            : segment)
                          changeTimeline(next)
                        }}
                      />
                    </label>
                    <label>
                      Section end
                      <input
                        type="number"
                        min={selected.start + 0.2}
                        max={selectedSegment < segments.length - 1 ? segments[selectedSegment + 1].start : originalDuration}
                        step={0.1}
                        disabled={showRendered}
                        value={Number(selected.end.toFixed(2))}
                        onChange={event => {
                          const next = segments.map((segment, index) => index === selectedSegment
                            ? { ...segment, end: Number(event.target.value) }
                            : segment)
                          changeTimeline(next)
                        }}
                      />
                    </label>
                  </div>
                )}
              </div>

              <div className="sc-cue-list" aria-label="Caption cues" ref={listRef} onScroll={() => setAutoScroll(false)}>
                <div className="sc-section-head">
                  <strong>Caption lines</strong>
                  <span>
                    {cues.length} cues
                    {!autoScroll && (
                      <button type="button" className="sc-follow" onClick={() => setAutoScroll(true)}>
                        Follow playback
                      </button>
                    )}
                  </span>
                </div>
                {cues.length === 0 && <p className="sc-hint">No caption cues overlap this Reel. You can still render it without captions.</p>}
                {cues.map((cue, index) => (
                  <div key={`${cue.start}-${index}`} ref={activeCue === cue ? activeRowRef : undefined} className={`sc-cue${activeCue === cue ? ' is-active' : ''}`}>
                    <div className="sc-cue__head">
                      <button
                        type="button"
                        className="sc-cue__seek"
                        onClick={() => {
                          const original = editedToOriginal(segments, cue.start)
                          if (original !== null) seekOriginal(original)
                        }}
                      >
                        {formatTime(cue.start)} → {formatTime(cue.end)}
                      </button>
                      <button
                        type="button"
                        className="sc-cue__delete"
                        aria-label={`Delete caption ${index + 1}`}
                        onClick={() => {
                          const nextCues = cues.filter((_, cueIndex) => cueIndex !== index)
                          setCues(nextCues)
                          baseRef.current = { cues: nextCues, segments }
                          setDirty(true)
                          setShowRendered(false)
                        }}
                      >✕</button>
                    </div>
                    <textarea
                      rows={2}
                      value={cue.text}
                      onChange={event => patchCue(index, rewriteCueWords(cue, event.target.value))}
                      aria-label={`Caption ${index + 1} text`}
                    />
                    <div className="sc-cue__times">
                      <label>Start <input type="number" min={0} max={editedDuration} step={0.1} value={Number(cue.start.toFixed(2))} onChange={event => patchCue(index, rescaleCueTiming(cue, Number(event.target.value), cue.end, editedDuration))} /></label>
                      <label>End <input type="number" min={0} max={editedDuration} step={0.1} value={Number(cue.end.toFixed(2))} onChange={event => patchCue(index, rescaleCueTiming(cue, cue.start, Number(event.target.value), editedDuration))} /></label>
                    </div>
                    {cue.words.length > 0 && (
                      <details className="sc-words">
                        <summary>Words ({cue.words.length}) · edit text or timestamps</summary>
                        {cue.words.map((word, wordIndex) => (
                          <div className="sc-word" key={`word-${wordIndex}`}>
                            <input
                              className="sc-word__text"
                              value={word.text}
                              aria-label={`Word ${wordIndex + 1} text`}
                              onChange={event => patchCue(index, patchCueWord(cue, wordIndex, { text: event.target.value }))}
                            />
                            <input
                              type="number"
                              step={0.05}
                              value={Number(word.start.toFixed(2))}
                              aria-label={`Word ${wordIndex + 1} start`}
                              onChange={event => patchCue(index, patchCueWord(cue, wordIndex, { start: Number(event.target.value) }))}
                            />
                            <input
                              type="number"
                              step={0.05}
                              value={Number(word.end.toFixed(2))}
                              aria-label={`Word ${wordIndex + 1} end`}
                              onChange={event => patchCue(index, patchCueWord(cue, wordIndex, { end: Number(event.target.value) }))}
                            />
                          </div>
                        ))}
                      </details>
                    )}
                  </div>
                ))}
              </div>
            </section>

            <aside className="sc-controls" aria-label="Reel settings">
              <details open>
                <summary>Capite style</summary>
                <CapiteStyleGallery
                  value={style}
                  onChange={next => applyStyle(next as ServerCaptionStyle)}
                  includeNone
                  compact
                  collapsible
                  initialVisible={4}
                  showDetails={false}
                />
              </details>

              <details open>
                <summary>Text &amp; position</summary>
                <label className="sc-field">
                  <span>Typeface</span>
                  <select
                    value={settings.fontId}
                    onChange={event => {
                      const font = BUNDLED_FONTS.find(entry => entry.id === event.target.value)
                      patchSettings({ fontId: event.target.value, fontFamily: font?.family ?? settings.fontFamily })
                    }}
                  >
                    {BUNDLED_FONTS.map(font => (
                      <option key={font.id} value={font.id}>{font.label}{font.arabic ? ' · Arabic' : ''}</option>
                    ))}
                  </select>
                </label>
                <Slider label="Size" value={settings.fontSize} min={12} max={200} step={1} display={`${settings.fontSize}px`} onChange={fontSize => patchSettings({ fontSize })} />
                <Slider label="Weight" value={settings.fontWeight} min={100} max={900} step={100} onChange={fontWeight => patchSettings({ fontWeight })} />
                <Slider label="Letter spacing" value={settings.letterSpacing} min={-2} max={8} step={0.5} display={`${settings.letterSpacing}px`} onChange={letterSpacing => patchSettings({ letterSpacing })} />
                <Slider label="Horizontal position" value={Math.round((settings.x ?? 0.5) * 100)} min={10} max={90} step={1} display={`${Math.round((settings.x ?? 0.5) * 100)}%`} onChange={x => patchSettings({ x: x / 100 })} />
                <Slider label="Position from bottom" value={settings.captionPosition ?? 10} min={2} max={90} step={1} display={`${settings.captionPosition ?? 10}%`} onChange={captionPosition => patchSettings({ captionPosition })} />
                <p className="sc-hint">Drag the caption in the preview to place it anywhere; arrow keys fine-tune it.</p>
                <div className="sc-checks">
                  <label><input type="checkbox" checked={settings.rtl} onChange={event => patchSettings({ rtl: event.target.checked })} /> RTL</label>
                  <label><input type="checkbox" checked={settings.uppercase} onChange={event => patchSettings({ uppercase: event.target.checked, textCasing: event.target.checked ? 'uppercase' : 'original' })} /> Uppercase</label>
                  <label><input type="checkbox" checked={settings.italic} onChange={event => patchSettings({ italic: event.target.checked })} /> Italic</label>
                  <label><input type="checkbox" checked={settings.outline} onChange={event => patchSettings({ outline: event.target.checked })} /> Outline</label>
                  <label><input type="checkbox" checked={Boolean(settings.box)} onChange={event => patchSettings({ box: event.target.checked })} /> Highlight box</label>
                </div>
              </details>

              <details>
                <summary>Colours</summary>
                <div className="sc-colors">
                  <label><span>Text</span><input type="color" value={settings.color} onChange={event => patchSettings({ color: event.target.value })} /></label>
                  <label><span>Highlight</span><input type="color" value={settings.highlightColor} onChange={event => patchSettings({ highlightColor: event.target.value })} /></label>
                  <label><span>Outline</span><input type="color" value={settings.outlineColor ?? '#000000'} onChange={event => patchSettings({ outlineColor: event.target.value })} /></label>
                  <label><span>Box</span><input type="color" value={settings.backgroundColor} onChange={event => patchSettings({ backgroundColor: event.target.value })} /></label>
                </div>
                <Slider label="Outline width" value={settings.outlineWidth} min={0} max={12} step={0.5} display={`${settings.outlineWidth}px`} onChange={outlineWidth => patchSettings({ outlineWidth })} />
                <Slider label="Shadow" value={settings.shadow} min={0} max={12} step={0.5} onChange={shadow => patchSettings({ shadow })} />
              </details>

              <section className="sc-render" aria-label="Render the Reel">
                <h3>Render this Reel</h3>
                <p className="sc-hint">The server cuts the kept sections, burns these captions with libass and keeps the audio. No transcription is run again.</p>
                <div className="sc-render__track" aria-hidden="true"><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>
                <p className="sc-render__status" aria-live="polite">
                  {render?.message || (render?.status === 'done' ? 'The Reel is ready.' : 'Not rendered yet.')}
                </p>
                <div className="sc-render__actions">
                  <button type="button" className="glass-btn glass-btn--small" onClick={() => void save()} disabled={busy !== null || !dirty}>
                    {busy === 'save' ? 'Saving…' : 'Save changes'}
                  </button>
                  <button type="button" className="glass-btn glass-btn--small glass-btn--primary" onClick={() => void renderVideo()} disabled={busy !== null}>
                    {busy === 'render' ? 'Rendering…' : 'Render video'}
                  </button>
                </div>
                {notice && <p className="sc-notice" role="status">{notice}</p>}
                {error && (
                  <p className="sc-error" role="alert">
                    {sessionExpired ? 'Your session expired. Sign in again to keep editing.' : error}
                  </p>
                )}
                {busy === 'render' && (
                  <button type="button" className="glass-btn glass-btn--small" onClick={() => pollRef.current?.abort()}>
                    Stop waiting
                  </button>
                )}
              </section>
            </aside>
          </div>
        ) : (
          <div className="sc-error-box" role="alert"><p>{error || 'This Reel is unavailable.'}</p></div>
        )}
      </div>
    </div>
  )
}

export default ServerCaptionEditor
