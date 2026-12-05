import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, RefObject } from 'react'
import type { CaptionCue } from '../engine/captions/generator'
import {
  activeGlowFilter,
  activeWordTransform,
  buildLibassTextShadow,
  formatWordCasing,
  resolveCapiteStyle,
} from '../engine/captions/capiteStyles'
import { activeCapiteGroup, capiteGroupsForCues, captionScriptMetrics } from '../engine/captions/capiteLayout'
import { getVideoContentRect } from '../engine/captions/preview'

/** The subset both the server editor and the local editor provide. */
export type CapiteStageSettings = {
  style: string
  fontFamily: string
  fontSize: number
  fontWeight: number
  italic: boolean
  uppercase: boolean
  textCasing?: string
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
  playResX: number
  playResY: number
  [key: string]: unknown
}

type Props = {
  src: string
  videoRef: RefObject<HTMLVideoElement | null>
  cues: CaptionCue[]
  time: number
  onTimeChange: (time: number) => void
  settings: CapiteStageSettings
  editable?: boolean
  onPositionChange?: (position: { captionPosition: number; x: number }) => void
  badge?: string
  hideCaptions?: boolean
  hideControls?: boolean
  onPlayStateChange?: (playing: boolean) => void
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/**
 * Video preview that draws Capite's caption group over the real frame.
 * It uses the same word grouping, font scale, script fallback, colours,
 * outline and active-word transforms as the ASS renderer, so changing a style
 * or a word here is reflected in what the server will burn in.
 */
export function CapiteCaptionStage({
  src, videoRef, cues, time, onTimeChange, settings, editable = false, onPositionChange, badge,
  hideCaptions = false, hideControls = false, onPlayStateChange,
}: Props) {
  const stageRef = useRef<HTMLDivElement>(null)
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 })
  const [videoSize, setVideoSize] = useState({ width: 0, height: 0 })
  const draggingRef = useRef(false)

  const style = resolveCapiteStyle(settings.style)
  const language = settings.language || 'en'
  const groups = useMemo(() => capiteGroupsForCues(cues, style, language), [cues, style, language])
  const active = activeCapiteGroup(groups, time)

  useEffect(() => {
    const element = stageRef.current
    if (!element) return
    const measure = () => setStageSize({ width: element.clientWidth, height: element.clientHeight })
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const content = getVideoContentRect(stageSize.width, stageSize.height, videoSize.width, videoSize.height)
  const displayHeight = content.height || stageSize.height
  // ASS font size is in 1920-reference pixels; scale it into the displayed
  // video height so the preview and the MP4 have the same relative size.
  const displayScale = displayHeight / (settings.playResY || 1920)
  const dimensionScale = Math.max((settings.playResY || 1920) / 1920, 0.35)
  // Same script font scale as the renderer (Arabic/CJK are reduced).
  const scriptScale = captionScriptMetrics(language).fontScale
  const fontSize = Math.max(8, settings.fontSize * scriptScale * dimensionScale * displayScale)
  const outlineSize = Math.max(0, settings.outlineWidth * (settings.outline ? 1 : 0) * displayScale * dimensionScale)
  const shadowDepth = Math.max(0, settings.shadow * displayScale * dimensionScale)
  const letterSpacing = settings.letterSpacing * displayScale * dimensionScale
  const glow = style.animationType === 'glow' || style.id === 'cyberpunk'
  const outlineColor = settings.outline ? settings.outlineColor : 'none'
  const textShadow = buildLibassTextShadow(outlineColor, outlineSize, shadowDepth, glow, settings.highlightColor)
  const box = Boolean(settings.box)

  const updatePosition = (clientX: number, clientY: number) => {
    if (!onPositionChange || !content.width || !content.height) return
    const relativeX = (clientX - content.left) / content.width
    const relativeY = (clientY - content.top) / content.height
    onPositionChange({
      x: Math.round(clamp(relativeX, 0.1, 0.9) * 100) / 100,
      captionPosition: Math.round(clamp((1 - relativeY) * 100, 2, 90)),
    })
  }

  const startDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (!editable) return
    draggingRef.current = true
    event.currentTarget.setPointerCapture(event.pointerId)
    updatePosition(event.clientX, event.clientY)
  }

  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (!draggingRef.current) return
    updatePosition(event.clientX, event.clientY)
  }

  const onPositionKey = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!editable || !onPositionChange) return
    const step = event.shiftKey ? 5 : 1
    const position = { captionPosition: settings.captionPosition ?? 10, x: settings.x ?? 0.5 }
    if (event.key === 'ArrowLeft') position.x = clamp(position.x - step / 100, 0.1, 0.9)
    else if (event.key === 'ArrowRight') position.x = clamp(position.x + step / 100, 0.1, 0.9)
    else if (event.key === 'ArrowUp') position.captionPosition = clamp(position.captionPosition + step, 2, 90)
    else if (event.key === 'ArrowDown') position.captionPosition = clamp(position.captionPosition - step, 2, 90)
    else return
    event.preventDefault()
    onPositionChange({
      x: Math.round(position.x * 100) / 100,
      captionPosition: Math.round(position.captionPosition),
    })
  }

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    draggingRef.current = false
    try { event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* already released */ }
  }

  const casing = settings.textCasing === 'title' || settings.textCasing === 'original' || settings.textCasing === 'uppercase'
    ? settings.textCasing
    : settings.uppercase ? 'uppercase' : 'original'
  // The ASS engine wraps around an 850px target line at the 1920 reference;
  // matching that width keeps the preview's line breaks close to libass.
  const maxLineWidth = `${Math.min(92, (850 / (settings.playResX || 1080)) * 100)}%`

  const captionStyle: CSSProperties = {
    fontFamily: /arabic|noto|cairo/i.test(settings.fontFamily) ? settings.fontFamily : `${style.fontName}, ${style.fontNameFallback}, sans-serif`,
    fontStyle: settings.italic || style.italic ? 'italic' : 'normal',
    fontSize: `${fontSize}px`,
    letterSpacing: `${letterSpacing}px`,
    bottom: `${settings.captionPosition ?? 10}%`,
    left: `${(settings.x ?? 0.5) * 100}%`,
    right: 'auto',
    width: 'max-content',
    maxWidth: maxLineWidth,
    transform: 'translateX(-50%)',
    color: settings.color,
    textShadow,
  }

  const lines = active
    ? Array.from(new Set(active.words.map(word => word.line))).map(line => active.words.filter(word => word.line === line))
    : []

  return (
    <div className="capite-stage" ref={stageRef}>
      <video
        ref={videoRef}
        src={src}
        controls={!hideControls}
        playsInline
        className="capite-stage__video"
        onLoadedMetadata={() => {
          const element = videoRef.current
          if (element) setVideoSize({ width: element.videoWidth, height: element.videoHeight })
        }}
        onTimeUpdate={() => onTimeChange(videoRef.current?.currentTime ?? 0)}
        onSeeked={() => onTimeChange(videoRef.current?.currentTime ?? 0)}
        onPlay={() => onPlayStateChange?.(true)}
        onPause={() => onPlayStateChange?.(false)}
      />
      <div
        className="capite-stage__content"
        style={{ left: content.left, top: content.top, width: content.width, height: content.height }}
      >
        {active && !hideCaptions && (
          <div
            className={`capite-stage__caption${editable ? ' is-editable' : ''}`}
            style={captionStyle}
            onPointerDown={startDrag}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onKeyDown={onPositionKey}
            role={editable ? 'button' : undefined}
            tabIndex={editable ? 0 : undefined}
            aria-label={editable ? 'Caption position. Drag to move, arrow keys to adjust.' : undefined}
          >
            {lines.map((line, lineIndex) => (
              <span className="capite-stage__line" key={`line-${lineIndex}`}>
                {line.map((word, index) => {
                  const isActive = time >= word.start && time <= word.end
                  const isSpoken = time > word.end
                  const display = formatWordCasing(word.word, casing)
                  if (isActive && box) {
                    return (
                      <span
                        key={`${word.word}-${index}`}
                        className="capite-stage__word is-box"
                        style={{
                          backgroundColor: settings.backgroundColor,
                          color: settings.color,
                          fontWeight: settings.fontWeight,
                          transform: 'scale(1.05)',
                          textShadow: 'none',
                        }}
                      >
                        {display}
                      </span>
                    )
                  }
                  return (
                    <span
                      key={`${word.word}-${index}`}
                      className={`capite-stage__word${isActive ? ' is-active' : ''}${isSpoken ? ' is-spoken' : ''}`}
                      style={{
                        color: isActive ? settings.highlightColor : settings.color,
                        fontWeight: isActive ? Math.max(700, settings.fontWeight) : settings.fontWeight,
                        transform: isActive ? activeWordTransform(style) : undefined,
                        filter: isActive ? activeGlowFilter(style, settings.highlightColor) : undefined,
                      }}
                    >
                      {display}
                    </span>
                  )
                })}
              </span>
            ))}
          </div>
        )}
        {badge && <span className="capite-stage__badge">{badge}</span>}
      </div>
    </div>
  )
}

export default CapiteCaptionStage
