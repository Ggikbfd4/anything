import { useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import type { TimelineSegment } from '../engine/server/timeline'
import { MIN_SEGMENT_SECONDS } from '../engine/server/timeline'

type Props = {
  /** Original clip window duration in seconds. */
  duration: number
  segments: TimelineSegment[]
  /** Original-local playback position. */
  currentTime: number
  selected: number
  disabled?: boolean
  onSelect: (index: number) => void
  onChange: (segments: TimelineSegment[]) => void
  onSeek: (time: number) => void
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const round = (value: number) => Math.round(value * 1000) / 1000

/**
 * Draggable Reel timeline. The kept sections are the only playable parts;
 * dragging an edge trims it, and the handles are keyboard accessible.
 */
export function ReelTimeline({
  duration, segments, currentTime, selected, disabled, onSelect, onChange, onSeek,
}: Props) {
  const trackRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ index: number; edge: 'start' | 'end' } | null>(null)
  const safeDuration = Math.max(0.001, duration)
  const percent = (time: number) => `${(clamp(time, 0, safeDuration) / safeDuration) * 100}%`

  const timeAt = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return 0
    return round(clamp(((clientX - rect.left) / rect.width) * safeDuration, 0, safeDuration))
  }

  const adjust = (index: number, edge: 'start' | 'end', time: number) => {
    const next = segments.map(segment => ({ ...segment }))
    const segment = next[index]
    if (!segment) return
    const previousEnd = index > 0 ? next[index - 1].end : 0
    const followingStart = index < next.length - 1 ? next[index + 1].start : safeDuration
    if (edge === 'start') {
      segment.start = round(clamp(time, previousEnd, segment.end - MIN_SEGMENT_SECONDS))
    } else {
      segment.end = round(clamp(time, segment.start + MIN_SEGMENT_SECONDS, followingStart))
    }
    onChange(next)
  }

  const startDrag = (event: ReactPointerEvent<HTMLElement>, index: number, edge: 'start' | 'end') => {
    if (disabled) return
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { index, edge }
    onSelect(index)
    adjust(index, edge, timeAt(event.clientX))
  }

  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current
    if (!drag) return
    adjust(drag.index, drag.edge, timeAt(event.clientX))
  }

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    dragRef.current = null
    try { event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* already released */ }
  }

  const keyAdjust = (event: ReactKeyboardEvent<HTMLElement>, index: number, edge: 'start' | 'end') => {
    if (disabled) return
    const step = event.shiftKey ? 1 : 0.1
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const segment = segments[index]
    if (!segment) return
    const delta = event.key === 'ArrowLeft' ? -step : step
    adjust(index, edge, (edge === 'start' ? segment.start : segment.end) + delta)
  }

  return (
    <div className="reel-timeline">
      <div
        className="reel-timeline__track"
        ref={trackRef}
        onClick={event => {
          if (disabled) return
          const time = timeAt(event.clientX)
          const inside = segments.some(segment => time >= segment.start && time <= segment.end)
          if (inside) onSeek(time)
          else {
            const next = segments.find(segment => segment.start > time)
            onSeek(next ? next.start : segments[segments.length - 1]?.end ?? 0)
          }
        }}
        role="presentation"
      >
        {segments.map((segment, index) => (
          <div
            key={`segment-${index}`}
            className={`reel-timeline__segment${selected === index ? ' is-selected' : ''}`}
            style={{ left: percent(segment.start), width: percent(segment.end - segment.start) }}
            onClick={event => {
              event.stopPropagation()
              if (disabled) return
              onSelect(index)
              onSeek(segment.start)
            }}
          >
            <span className="reel-timeline__label">
              {index + 1}
              <span>{round(segment.end - segment.start).toFixed(2)}s</span>
            </span>
            <button
              type="button"
              className="reel-timeline__handle reel-timeline__handle--start"
              aria-label={`Trim the start of section ${index + 1}`}
              aria-valuemin={0}
              aria-valuemax={segment.end - MIN_SEGMENT_SECONDS}
              aria-valuenow={segment.start}
              role="slider"
              disabled={disabled}
              onPointerDown={event => startDrag(event, index, 'start')}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onKeyDown={event => keyAdjust(event, index, 'start')}
            />
            <button
              type="button"
              className="reel-timeline__handle reel-timeline__handle--end"
              aria-label={`Trim the end of section ${index + 1}`}
              aria-valuemin={segment.start + MIN_SEGMENT_SECONDS}
              aria-valuemax={safeDuration}
              aria-valuenow={segment.end}
              role="slider"
              disabled={disabled}
              onPointerDown={event => startDrag(event, index, 'end')}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onKeyDown={event => keyAdjust(event, index, 'end')}
            />
          </div>
        ))}
        <span className="reel-timeline__playhead" style={{ left: percent(currentTime) }} aria-hidden="true" />
      </div>
      <div className="reel-timeline__scale" aria-hidden="true">
        <span>0:00</span>
        <span>{Math.floor(safeDuration / 60)}:{String(Math.round(safeDuration % 60)).padStart(2, '0')}</span>
      </div>
    </div>
  )
}

export default ReelTimeline
