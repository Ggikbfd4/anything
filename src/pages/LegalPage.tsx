import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { SiteFooter, SiteHeader } from '../site/SiteChrome'
import type { SitePage } from '../site/routes'
import { LEGAL_INFO, isFilled } from './legalInfo'

export type LegalSection = {
  id: string
  title: string
  body: ReactNode
}

/** A visible, honest placeholder for a business fact we do not have. */
export function Pending({ children }: { children: ReactNode }) {
  return (
    <span className="legal-pending" title="Needs the owner's confirmation before publishing">
      To confirm: {children}
    </span>
  )
}

/** Renders a known fact or a flagged placeholder. */
export function Fact({ value, label }: { value: string; label: string }) {
  return isFilled(value) ? <>{value}</> : <Pending>{label}</Pending>
}

export function LegalPage({
  page,
  title,
  intro,
  sections,
}: {
  page: SitePage
  title: string
  intro: ReactNode
  sections: LegalSection[]
}) {
  useEffect(() => {
    document.title = `${title} · ${LEGAL_INFO.productName}`
    const description = document.querySelector('meta[name="description"]')
    if (description) description.setAttribute('content', `${title} for ${LEGAL_INFO.productName}.`)
  }, [title])

  return (
    <div className="site-page">
      <SiteHeader current={page} />
      <main className="site-main legal-main">
        <header className="legal-hero">
          <span className="site-eyebrow">LEGAL · {LEGAL_INFO.productName.toUpperCase()}</span>
          <h1>{title}</h1>
          <p>{intro}</p>
          <p className="legal-updated">
            Last updated: <Fact value={LEGAL_INFO.effectiveDate} label="effective date" />
          </p>
        </header>

        <div className="legal-layout">
          <nav className="legal-toc" aria-label="Sections on this page">
            <span>On this page</span>
            {sections.map(section => (
              <a key={section.id} href={`#${section.id}`}>{section.title}</a>
            ))}
          </nav>
          <article className="legal-doc">
            {sections.map(section => (
              <section key={section.id} id={section.id}>
                <h2>{section.title}</h2>
                {section.body}
              </section>
            ))}
          </article>
        </div>
      </main>
      <SiteFooter />
    </div>
  )
}
