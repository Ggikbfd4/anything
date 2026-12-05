import { useEffect, useMemo, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  activeGlowFilter,
  activeWordTransform,
  buildLibassTextShadow,
  capitePreviewMetrics,
  formatWordCasing,
  isBoxStyle,
  resolveCapiteStyle,
} from '../engine/captions/capiteStyles'
import type { TextCasing, WeightTransition } from '../engine/captions/capiteStyles'

export type CapiteStylePreviewProps = {
  styleId: string
  width?: number
  playing?: boolean
  casing?: TextCasing
  weightTransition?: WeightTransition
  primaryColor?: string | null
  highlightColor?: string | null
  outlineColor?: string | null
  backgroundColor?: string | null
  className?: string
  label?: boolean
}

/**
 * Animated style preview built from Capite's own preview rules: the same
 * words, the same 750 ms word ticker, the same libass-matching text stroke and
 * the same per-animation transforms. It is a preview of the templates, not a
 * second style system.
 */
export function CapiteStylePreview({
  styleId,
  width = 148,
  playing = true,
  casing = 'default',
  weightTransition = 'none',
  primaryColor = null,
  highlightColor = null,
  outlineColor = null,
  backgroundColor = null,
  className = '',
  label = false,
}: CapiteStylePreviewProps) {
  const style = resolveCapiteStyle(styleId)
  const metrics = useMemo(() => capitePreviewMetrics(style, width), [style, width])
  const words = useMemo(() => style.previewText.trim().split(/\s+/), [style.previewText])
  const [active, setActive] = useState(0)

  useEffect(() => {
    if (!playing || words.length <= 1) return
    const interval = window.setInterval(() => {
      setActive(previous => (previous + 1) % words.length)
    }, 750)
    return () => window.clearInterval(interval)
  }, [playing, words.length])

  const primary = primaryColor || style.primaryColor
  const highlight = highlightColor || style.highlightColor
  const outline = outlineColor !== null ? outlineColor : style.outlineColor
  const box = isBoxStyle(style)
  const boxColor = backgroundColor !== null
    ? backgroundColor
    : box
      ? style.highlightColor
      : 'none'
  const glow = style.animationType === 'glow' || style.id === 'cyberpunk'
  const shadow = buildLibassTextShadow(outline, metrics.outlineSize, metrics.shadowDepth, glow, highlight)
  const hasBox = box && boxColor.toLowerCase() !== 'none'

  const captionStyle: CSSProperties = {
    fontFamily: `${style.fontName}, ${style.fontNameFallback}, sans-serif`,
    fontStyle: style.italic ? 'italic' : 'normal',
    fontSize: `${metrics.fontSize}px`,
    letterSpacing: `${metrics.letterSpacing}px`,
  }

  return (
    <div className={`capite-preview ${className}`} style={{ width, aspectRatio: '9 / 16' }} aria-hidden="true">
      <div className="capite-preview__scene">
        <span className="capite-preview__glow capite-preview__glow--one" />
        <span className="capite-preview__glow capite-preview__glow--two" />
      </div>
      <div className="capite-preview__caption" style={captionStyle}>
        {words.map((word, index) => {
          const isActive = index === active
          const display = formatWordCasing(word, casing)
          const weight = weightTransition === 'light-to-bold'
            ? (isActive ? 900 : 300)
            : weightTransition === 'bold-to-light'
              ? (isActive ? 300 : 900)
              : style.bold ? 700 : 400
          if (isActive && hasBox) {
            return (
              <span
                key={`${word}-${index}`}
                className="capite-preview__word is-box"
                style={{
                  backgroundColor: boxColor,
                  color: primary,
                  fontWeight: weight,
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
              key={`${word}-${index}`}
              className={`capite-preview__word${isActive ? ' is-active' : ''}`}
              style={{
                color: isActive ? highlight : primary,
                fontWeight: weight,
                transform: isActive ? activeWordTransform(style) : 'none',
                textShadow: shadow,
                filter: isActive ? activeGlowFilter(style, highlight) : undefined,
              }}
            >
              {display}
            </span>
          )
        })}
      </div>
      {label && <span className="capite-preview__label">{style.name}</span>}
    </div>
  )
}

export default CapiteStylePreview
