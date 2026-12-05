import { useCallback, useEffect, useRef, useState } from 'react'
import type { Account } from '../engine/account/plan'
import { fetchAccount, formatPlanDate, PRO_PRICE_USD } from '../engine/account/plan'
import {
  beginCheckout,
  fetchBillingConfig,
  openBillingPortal,
  type BillingConfig,
} from '../engine/billing/paddle'
import './plans.css'

type Props = {
  open: boolean
  token: string
  account: Account | null
  reason?: string
  onClose: () => void
  onAccountChange: (account: Account) => void
}

const PRO_FEATURES = [
  '8 or 10 clips per video',
  'Every caption style',
  'Video editing and re-rendering',
  'Unlimited downloads without ads',
  'Projects kept for 24 hours',
]

export default function UpgradeDialog({
  open,
  token,
  account,
  reason,
  onClose,
  onAccountChange,
}: Props) {
  const [config, setConfig] = useState<BillingConfig | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const pollRef = useRef<number | null>(null)

  useEffect(() => {
    if (!open) return
    let active = true
    fetchBillingConfig()
      .then(value => { if (active) setConfig(value) })
      .catch(reasonError => {
        if (active) setError(reasonError instanceof Error ? reasonError.message : 'Could not read billing settings.')
      })
    return () => { active = false }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const refresh = useCallback(async () => {
    try {
      const next = await fetchAccount(token)
      onAccountChange(next)
      return next
    } catch {
      return null
    }
  }, [onAccountChange, token])

  useEffect(() => {
    if (!open) return
    const onCompleted = () => {
      setMessage('Payment window completed. Waiting for Paddle to confirm your subscription…')
      let attempts = 0
      if (pollRef.current !== null) window.clearInterval(pollRef.current)
      pollRef.current = window.setInterval(() => {
        attempts += 1
        void refresh().then(next => {
          if (next?.plan === 'pro' || attempts >= 10) {
            if (pollRef.current !== null) window.clearInterval(pollRef.current)
            pollRef.current = null
            if (next?.plan === 'pro') setMessage('Your Pro plan is active.')
          }
        })
      }, 3000)
    }
    window.addEventListener('clipanything:checkout-completed', onCompleted)
    return () => {
      window.removeEventListener('clipanything:checkout-completed', onCompleted)
      if (pollRef.current !== null) {
        window.clearInterval(pollRef.current)
        pollRef.current = null
      }
    }
  }, [open, refresh])

  if (!open) return null

  const isPro = account?.plan === 'pro'

  async function upgrade() {
    if (!config || busy) return
    setBusy(true)
    setError('')
    try {
      await beginCheckout(token, config)
      setMessage('Complete the payment in the Paddle window. Pro activates after Paddle confirms it.')
    } catch (reasonError) {
      setError(reasonError instanceof Error ? reasonError.message : 'Could not open checkout.')
    } finally {
      setBusy(false)
    }
  }

  async function manage() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await openBillingPortal(token)
    } catch (reasonError) {
      setError(reasonError instanceof Error ? reasonError.message : 'Could not open subscription management.')
      setBusy(false)
    }
  }

  const renewal = formatPlanDate(account?.currentPeriodEnd)

  return (
    <div className="modal-backdrop upgrade-backdrop" onClick={onClose}>
      <div
        className="upgrade-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="upgrade-title"
        onClick={event => event.stopPropagation()}
      >
        <button type="button" className="upgrade-dialog__close" onClick={onClose} aria-label="Close">
          ×
        </button>

        <span className="studio-eyebrow">{isPro ? 'YOUR PLAN' : 'UPGRADE'}</span>
        <h2 id="upgrade-title">{isPro ? 'You are on ClipAnything Pro' : 'Make more from every video'}</h2>
        <p className="upgrade-dialog__lede">
          {isPro
            ? `Your Pro plan is active${renewal ? ` until ${renewal}` : ''}${account?.cancelAtPeriodEnd ? ' (cancels at the period end)' : ''}.`
            : `Pro is $${PRO_PRICE_USD}/month and removes every Free limit. Cancel whenever you want.`}
        </p>

        {reason && <p className="upgrade-dialog__reason">{reason}</p>}

        <div className="upgrade-plans">
          <article className={`upgrade-plan${!isPro ? ' is-current' : ''}`}>
            <header>
              <strong>Free</strong>
              <span>$0</span>
            </header>
            <ul>
              <li>3 or 5 clips</li>
              <li>Hormozi, Creator Pop and TikTok Hype</li>
              <li>One rewarded ad per download</li>
              <li>Projects kept for 30 minutes</li>
            </ul>
          </article>
          <article className={`upgrade-plan upgrade-plan--pro${isPro ? ' is-current' : ''}`}>
            <header>
              <strong>Pro</strong>
              <span>${PRO_PRICE_USD}<small>/month</small></span>
            </header>
            <ul>
              {PRO_FEATURES.map(feature => <li key={feature}>{feature}</li>)}
            </ul>
          </article>
        </div>

        {message && <p className="upgrade-dialog__message" role="status">{message}</p>}
        {error && <p className="upgrade-dialog__error" role="alert">{error}</p>}

        <div className="upgrade-dialog__actions">
          {isPro ? (
            <>
              <button type="button" className="glass-btn glass-btn--primary" onClick={() => void manage()} disabled={busy}>
                {busy ? 'Opening…' : 'Manage subscription'}
              </button>
              <button type="button" className="glass-btn" onClick={onClose}>Close</button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="glass-btn glass-btn--primary"
                onClick={() => void upgrade()}
                disabled={busy || !config?.configured}
              >
                {busy ? 'Opening checkout…' : `Upgrade to Pro · $${PRO_PRICE_USD}/month`}
              </button>
              <button type="button" className="glass-btn" onClick={onClose}>Not now</button>
            </>
          )}
        </div>

        {!isPro && config && !config.configured && (
          <p className="upgrade-dialog__pending">
            Billing is not configured in this deployment yet. Paddle checkout activates
            once the server has its Paddle API key, price ID, client token and webhook secret.
          </p>
        )}
        {config && (
          <p className="upgrade-dialog__fine">
            Secure checkout by Paddle · {config.environment === 'sandbox' ? 'Sandbox' : 'Live'} mode
          </p>
        )}
      </div>
    </div>
  )
}
