import type { AnchorHTMLAttributes, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { SITE_NAV, SITE_PAGE_PATHS, navigateTo, type SitePage } from './routes'
import './site.css'

const CURRENT_YEAR = new Date().getFullYear()

type SiteLinkProps = { to: string; children: ReactNode } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>

export function SiteLink({ to, children, onClick, ...rest }: SiteLinkProps) {
  const handleClick = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (event.defaultPrevented) return
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    navigateTo(to)
  }

  return (
    <a href={to} onClick={handleClick} {...rest}>
      {children}
    </a>
  )
}

export function SiteHeader({ current }: { current?: SitePage }) {
  return (
    <header className="site-header">
      <SiteLink to="/" className="site-header__brand" aria-label="ClipAnything home">
        <img src="/brand.png" alt="ClipAnything" />
      </SiteLink>
      <nav className="site-nav" aria-label="Main navigation">
        {SITE_NAV.map(item => (
          <SiteLink
            key={item.page}
            to={SITE_PAGE_PATHS[item.page]}
            className="site-nav__link"
            aria-current={current === item.page ? 'page' : undefined}
          >
            {item.label}
          </SiteLink>
        ))}
        <SiteLink to="/" className="site-nav__studio">Open studio</SiteLink>
      </nav>
    </header>
  )
}

/**
 * The same legal/pricing links appear under the studio and the sign-in card,
 * so they are reachable from the whole website, not only from the public pages.
 */
export function SiteFooter({ compact = false }: { compact?: boolean }) {
  return (
    <footer className={`site-footer${compact ? ' site-footer--compact' : ''}`}>
      <div className="site-footer__brand">
        <img src="/brand.png" alt="" aria-hidden="true" />
        <span>ClipAnything</span>
      </div>
      <nav className="site-footer__links" aria-label="Legal and pricing">
        {SITE_NAV.map(item => (
          <a key={item.page} href={SITE_PAGE_PATHS[item.page]}>{item.label}</a>
        ))}
      </nav>
      <p className="site-footer__note">© {CURRENT_YEAR} ClipAnything. Your videos stay yours.</p>
    </footer>
  )
}
