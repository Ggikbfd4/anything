
import { useEffect, useState, type FormEvent } from 'react'
import { oauthStartUrl, type OAuthProvider } from '../engine/auth/oauth'
import './auth.css'

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')

type Props = {
  onAuthenticated: (token: string) => void
  initialError?: string
}

type ProviderAvailability = { google: boolean }

function GoogleIcon() {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.3-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.3-.4-3.5z" />
    </svg>
  )
}

export default function AuthScreen({ onAuthenticated, initialError = '' }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(initialError)
  const [providers, setProviders] = useState<ProviderAvailability | null>(null)
  const [oauthBusy, setOauthBusy] = useState<OAuthProvider | null>(null)

  useEffect(() => {
    let active = true

    fetch(`${API_BASE}/api/auth/oauth/providers`)
      .then(response => (response.ok ? response.json() : null))
      .then((data: Partial<ProviderAvailability> | null) => {
        if (!active || !data) return
        setProviders({ google: Boolean(data.google) })
      })
      .catch(() => {
        // The button stays usable; the API will explain if the provider is missing.
      })

    return () => { active = false }
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLoading(true)
    setError('')

    try {
      if (mode === 'register') {
        const response = await fetch(`${API_BASE}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
        })

        if (!response.ok) {
          const data = await response.json().catch(() => ({}))
          throw new Error(data.detail || `Registration failed (${response.status})`)
        }
      }

      const form = new URLSearchParams()
      form.set('username', email)
      form.set('password', password)

      const response = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      })

      const data = await response.json().catch(() => ({}))

      if (!response.ok) {
        throw new Error(data.detail || `Login failed (${response.status})`)
      }

      if (!data.access_token) {
        throw new Error('The server did not return an access token.')
      }

      localStorage.setItem('clipanything_token', data.access_token)
      onAuthenticated(data.access_token)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Something went wrong.')
    } finally {
      setLoading(false)
    }
  }

  function startOAuth(provider: OAuthProvider) {
    setError('')

    if (providers && !providers[provider]) {
      setError(
        'Google sign-in is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the API server, then register the /api/auth/oauth/google/callback URL in Google Cloud.',
      )
      return
    }

    setOauthBusy(provider)
    window.location.assign(oauthStartUrl(provider, API_BASE))
  }

  return (
    <main className="auth-screen">
      <section className="auth-card">
        <img className="auth-logo" src="/logo.png" alt="ClipAnything" />
        <div className="auth-eyebrow">YOUR VIDEO WORKSPACE</div>
        <h1>{mode === 'login' ? 'Welcome back' : 'Create your account'}</h1>
        <p className="auth-description">
          {mode === 'login'
            ? 'Sign in to access your video workspace.'
            : 'Create an account to start processing videos on our server.'}
        </p>

        <div className="auth-oauth">
          <button
            type="button"
            className="auth-oauth__button"
            onClick={() => startOAuth('google')}
            disabled={loading || oauthBusy !== null}
          >
            <GoogleIcon />
            <span>{oauthBusy === 'google' ? 'Opening Google…' : 'Continue with Google'}</span>
          </button>
        </div>

        <div className="auth-divider"><span>or continue with email</span></div>

        <form onSubmit={submit}>
          <label className="auth-field">
            <span>Email address</span>
            <input
              type="email"
              value={email}
              onChange={event => setEmail(event.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              required
            />
          </label>

          <label className="auth-field">
            <span>Password</span>
            <input
              type="password"
              value={password}
              onChange={event => setPassword(event.target.value)}
              placeholder="At least 8 characters"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              minLength={8}
              required
            />
          </label>

          {error && <p className="auth-error" role="alert">{error}</p>}

          <button className="auth-submit" type="submit" disabled={loading || oauthBusy !== null}>
            {loading
              ? 'Please wait…'
              : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>

        <div className="auth-switch">
          {mode === 'login' ? "Don't have an account?" : 'Already have an account?'}
          <button
            type="button"
            onClick={() => {
              setMode(mode === 'login' ? 'register' : 'login')
              setError('')
            }}
          >
            {mode === 'login' ? 'Create account' : 'Sign in'}
          </button>
        </div>

        <nav className="auth-legal" aria-label="Pricing and legal">
          <a href="/pricing">Pricing</a>
          <a href="/terms">Terms</a>
          <a href="/refund-policy">Refund policy</a>
          <a href="/privacy">Privacy</a>
        </nav>
      </section>
    </main>
  )
}
