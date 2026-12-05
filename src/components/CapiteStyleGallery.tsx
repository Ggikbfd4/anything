import { useMemo, useState } from 'react'
import {
  CAPITE_CATEGORIES,
  CAPITE_STYLE_CONFIGS,
  CAPITE_STYLE_IDS,
  DEFAULT_CAPITE_STYLE,
  resolveCapiteStyle,
} from '../engine/captions/capiteStyles'
import { orderStyleIds } from '../engine/account/plan'
import type { CapiteCategory, CapiteStyleId } from '../engine/captions/capiteStyles'
import { CapiteStylePreview } from './CapiteStylePreview'
import './capite.css'

export type CapiteStyleGalleryProps = {
  value: string
  onChange: (styleId: string) => void
  includeNone?: boolean
  compact?: boolean
  collapsible?: boolean
  initialVisible?: number
  showDetails?: boolean
  className?: string
  /** Styles this plan may use; they are shown first and everything else is locked. */
  allowedStyleIds?: string[]
  onLockedStyle?: (styleId: string) => void
}

/**
 * The Caption Styles Gallery: every Capite template with its animated preview,
 * category filters and the original description/font/best-for metadata.
 */
export function CapiteStyleGallery({
  value,
  onChange,
  includeNone = false,
  compact = false,
  collapsible = false,
  initialVisible = 8,
  showDetails = true,
  className = '',
  allowedStyleIds,
  onLockedStyle,
}: CapiteStyleGalleryProps) {
  const [category, setCategory] = useState<CapiteCategory | 'all'>('all')
  const [expanded, setExpanded] = useState(!collapsible)

  // Free templates come first so Hormozi, Creator Pop and TikTok Hype sit
  // together; every other style stays visible with a Pro lock.
  const orderedIds = useMemo(() => {
    if (!allowedStyleIds) return CAPITE_STYLE_IDS
    return orderStyleIds(CAPITE_STYLE_IDS, allowedStyleIds) as CapiteStyleId[]
  }, [allowedStyleIds])

  const styles = useMemo(
    () => orderedIds.filter(id => category === 'all' || CAPITE_STYLE_CONFIGS[id].category === category),
    [category, orderedIds],
  )
  const visible = collapsible && !expanded ? styles.slice(0, initialVisible) : styles
  const selected = resolveCapiteStyle(value === 'none' ? DEFAULT_CAPITE_STYLE : value)
  const previewWidth = compact ? 94 : 132

  return (
    <div className={`capite-gallery${compact ? ' capite-gallery--compact' : ''} ${className}`.trim()}>
      <div className="capite-gallery__head">
        <div>
          <strong className="capite-gallery__title">Caption styles</strong>
          <p className="capite-gallery__subtitle">
            {includeNone && value === 'none'
              ? 'No captions will be burned into the clips.'
              : `${selected.name} · ${selected.description}`}
          </p>
        </div>
        <span className="capite-gallery__count">{CAPITE_STYLE_IDS.length} Capite templates</span>
      </div>

      <div className="capite-gallery__filters" role="group" aria-label="Caption style categories">
        {CAPITE_CATEGORIES.map(entry => {
          const count = entry.id === 'all'
            ? CAPITE_STYLE_IDS.length
            : CAPITE_STYLE_IDS.filter(id => CAPITE_STYLE_CONFIGS[id].category === entry.id).length
          return (
            <button
              key={entry.id}
              type="button"
              className={`capite-gallery__filter${category === entry.id ? ' is-active' : ''}`}
              aria-pressed={category === entry.id}
              onClick={() => setCategory(entry.id)}
            >
              {entry.label}<span>{count}</span>
            </button>
          )
        })}
      </div>

      <div className={`capite-gallery__grid${compact ? ' capite-gallery__grid--compact' : ''}`} role="listbox" aria-label="Caption style">
        {includeNone && (
          <button
            type="button"
            role="option"
            aria-selected={value === 'none'}
            className={`capite-gallery__card capite-gallery__card--none${value === 'none' ? ' is-active' : ''}`}
            onClick={() => onChange('none')}
          >
            <span className="capite-gallery__none-mark" aria-hidden="true">Aa</span>
            <span className="capite-gallery__card-name">No captions</span>
          </button>
        )}
        {visible.map(styleId => {
          const style = CAPITE_STYLE_CONFIGS[styleId]
          const locked = Boolean(allowedStyleIds && !allowedStyleIds.includes(styleId))
          return (
            <button
              key={styleId}
              type="button"
              role="option"
              aria-selected={!locked && value === styleId}
              aria-disabled={locked || undefined}
              className={`capite-gallery__card${value === styleId ? ' is-active' : ''}${locked ? ' is-locked' : ''}`}
              onClick={() => {
                if (locked) onLockedStyle?.(styleId)
                else onChange(styleId)
              }}
              title={locked
                ? `${style.name} · Pro caption style`
                : `${style.name} · ${style.description}`}
            >
              <CapiteStylePreview styleId={styleId} width={previewWidth} playing={!locked && (value === styleId || !compact)} />
              <span className="capite-gallery__card-name">{style.name}</span>
              <span className="capite-gallery__card-meta">{style.animationType} · {style.category.replace('-', ' / ')}</span>
              {locked && <span className="capite-gallery__lock" aria-hidden="true">Pro</span>}
            </button>
          )
        })}
      </div>

      {collapsible && styles.length > initialVisible && (
        <button type="button" className="capite-gallery__more" onClick={() => setExpanded(previous => !previous)}>
          {expanded ? 'Show fewer styles' : `Show all ${styles.length} styles`}
        </button>
      )}

      {showDetails && (
        <div className="capite-gallery__detail">
          <div className="capite-gallery__detail-head">
            <span className="capite-gallery__swatch" style={{ background: `linear-gradient(135deg, ${selected.primaryColor} 50%, ${selected.highlightColor} 50%)` }} />
            <strong>{selected.name}</strong>
            <span className="capite-gallery__pill">{selected.animationType}</span>
            <span className="capite-gallery__pill">{selected.fontName}</span>
          </div>
          <p>{selected.description}</p>
          <p className="capite-gallery__best"><strong>Best for:</strong> {selected.bestFor}</p>
        </div>
      )}
    </div>
  )
}

export default CapiteStyleGallery
