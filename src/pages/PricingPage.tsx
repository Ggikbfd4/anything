import { useEffect, useState } from 'react'
import { FREE_CAPTION_STYLE_IDS, PRO_PRICE_USD, fetchAccount, type Account } from '../engine/account/plan'
import { capiteStyleLabel } from '../engine/captions/capiteStyles'
import UpgradeDialog from '../components/UpgradeDialog'
import { SiteFooter, SiteHeader } from '../site/SiteChrome'
import { navigateTo } from '../site/routes'
import { FREE_PLAN_FACTS, LEGAL_INFO, PRO_PLAN_FACTS } from './legalInfo'

export default function PricingPage() {
  const [token] = useState(() => localStorage.getItem('clipanything_token'))
  const [account, setAccount] = useState<Account | null>(null)
  const [upgradeOpen, setUpgradeOpen] = useState(false)

  useEffect(() => {
    document.title = `Pricing · ${LEGAL_INFO.productName}`
    const description = document.querySelector('meta[name="description"]')
    if (description) {
      description.setAttribute('content', `ClipAnything pricing: a Free plan and Pro at $${PRO_PRICE_USD}/month.`)
    }
  }, [])

  useEffect(() => {
    if (!token) return
    let active = true
    fetchAccount(token)
      .then(value => { if (active) setAccount(value) })
      .catch(() => {
        // The studio will handle an expired session; pricing stays readable.
      })
    return () => { active = false }
  }, [token])

  const isPro = account?.plan === 'pro'
  const freeStyles = FREE_CAPTION_STYLE_IDS.map(id => capiteStyleLabel(id)).join(', ')

  function openPro() {
    if (!token) {
      navigateTo('/')
      return
    }
    setUpgradeOpen(true)
  }

  return (
    <div className="site-page">
      <SiteHeader current="pricing" />
      <main className="site-main">
        <section className="site-hero">
          <span className="site-eyebrow">PRICING</span>
          <h1>Start free.<br /><em>Go Pro when you need more.</em></h1>
          <p>
            ClipAnything turns a long video into short, captioned clips. Both plans run the same
            studio; Pro removes the limits. Prices are in US dollars and Pro is billed monthly by
            Paddle.
          </p>
        </section>

        <div className="pricing-grid">
          <article className="price-card">
            <h2>Free</h2>
            <div className="price-card__price">
              <strong>$0</strong>
              <span>forever</span>
            </div>
            <p className="price-card__lede">Try the full workflow on short projects.</p>
            <ul>
              {FREE_PLAN_FACTS.map(fact => <li key={fact}>{fact}</li>)}
              <li>Caption styles: {freeStyles}</li>
            </ul>
            <a
              className="price-card__action"
              href="/"
              onClick={event => { event.preventDefault(); navigateTo('/') }}
            >
              {token ? 'Open the studio' : 'Create a free account'}
            </a>
            <p className="price-card__fine">No card needed for the Free plan.</p>
          </article>

          <article className="price-card price-card--pro">
            <span className="price-card__badge">Most popular</span>
            <h2>Pro</h2>
            <div className="price-card__price">
              <strong>${PRO_PRICE_USD}</strong>
              <span>USD / month</span>
            </div>
            <p className="price-card__lede">For creators posting every week.</p>
            <ul>
              {PRO_PLAN_FACTS.map(fact => <li key={fact}>{fact}</li>)}
              <li>All caption templates, fonts and animations</li>
            </ul>
            <button type="button" className="price-card__action" onClick={openPro}>
              {isPro ? 'Manage subscription' : token ? `Upgrade to Pro · $${PRO_PRICE_USD}/month` : 'Sign in to upgrade'}
            </button>
            <p className="price-card__fine">
              Secure checkout by Paddle · billed monthly · cancel any time
            </p>
          </article>
        </div>

        <div className="pricing-notes">
          <div className="pricing-note">
            <strong>Payments</strong>
            <p>Paddle handles the checkout and subscription billing. Your card details never reach the ClipAnything app.</p>
          </div>
          <div className="pricing-note">
            <strong>Your projects</strong>
            <p>Finished projects are temporary: 30 minutes on Free, 24 hours on Pro. Download your clips in that window.</p>
          </div>
          <div className="pricing-note">
            <strong>Free downloads</strong>
            <p>Free downloads can require one rewarded ad per clip. If no ad provider is configured, the app says so instead of pretending.</p>
          </div>
        </div>

        <section className="pricing-faq">
          <h2>Questions</h2>
          <details>
            <summary>Can I cancel at any time?</summary>
            <p>Yes. Open “Manage plan” (or the Pro card above) to reach Paddle's customer portal. Cancelling stops the next renewal; Pro normally stays active until the end of the period you already paid for.</p>
          </details>
          <details>
            <summary>Is there an annual plan?</summary>
            <p>The current implementation offers one interval: $10 per month. No yearly price exists in the code, so it is not shown here.</p>
          </details>
          <details>
            <summary>What is the difference between Free and Pro?</summary>
            <p>Free gives you 3 or 5 clips, {freeStyles} captions, an ad-gated download per clip and 30-minute project retention. Pro gives you 3, 5, 8 or 10 clips, every caption style, clip editing and re-rendering, ad-free downloads and 24-hour retention.</p>
          </details>
          <details>
            <summary>What happens if I do not download my clips in time?</summary>
            <p>The project and its files are deleted automatically after the retention window. Keep your original video and download the clips you want to post.</p>
          </details>
          <details>
            <summary>Do you offer refunds?</summary>
            <p>See the <a href="/refund-policy">Refund Policy</a>. The current code contains no automatic refund logic; statutory consumer rights always apply.</p>
          </details>
        </section>
      </main>
      <SiteFooter />

      {upgradeOpen && token && (
        <UpgradeDialog
          open
          token={token}
          account={account}
          reason=""
          onClose={() => setUpgradeOpen(false)}
          onAccountChange={setAccount}
        />
      )}
    </div>
  )
}
