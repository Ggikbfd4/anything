import { useEffect, useState } from 'react'

/**
 * Tiny dependency-free router for the public pages.
 *
 * The studio is a single React screen; the four public pages are real paths
 * (/pricing, /terms, /refund-policy, /privacy) rendered from the same bundle.
 * A static host therefore needs its single-page-app fallback so a direct visit
 * to one of those URLs serves index.html.
 */

export type SitePage = 'pricing' | 'terms' | 'refund-policy' | 'privacy'

export const SITE_PAGE_PATHS: Record<SitePage, string> = {
  pricing: '/pricing',
  terms: '/terms',
  'refund-policy': '/refund-policy',
  privacy: '/privacy',
}

export const SITE_NAV: ReadonlyArray<{ page: SitePage; label: string }> = [
  { page: 'pricing', label: 'Pricing' },
  { page: 'terms', label: 'Terms' },
  { page: 'refund-policy', label: 'Refund policy' },
  { page: 'privacy', label: 'Privacy' },
]

export function normalizePath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '')
  return trimmed || '/'
}

export function pageForPath(pathname: string): SitePage | null {
  const path = normalizePath(pathname)
  for (const [page, pagePath] of Object.entries(SITE_PAGE_PATHS) as Array<[SitePage, string]>) {
    if (path === pagePath) return page
  }
  return null
}

export function navigateTo(path: string) {
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`
  if (current === path) return
  window.history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
  window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior })
}

export function useCurrentPath(): string {
  const [path, setPath] = useState(() => normalizePath(window.location.pathname))

  useEffect(() => {
    const sync = () => setPath(normalizePath(window.location.pathname))
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [])

  return path
}
