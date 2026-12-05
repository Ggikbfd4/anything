export type OAuthProvider = 'google'

export type OAuthCallback =
  | { status: 'token'; token: string; provider: OAuthProvider | null }
  | { status: 'error'; message: string }
  | { status: 'none' }

const PROVIDERS: OAuthProvider[] = ['google']

function asProvider(value: string | null): OAuthProvider | null {
  return PROVIDERS.includes(value as OAuthProvider) ? (value as OAuthProvider) : null
}

/** Builds the API URL that starts a provider sign-in. */
export function oauthStartUrl(provider: OAuthProvider, apiBase: string): string {
  const base = apiBase.replace(/\/$/, '')
  return `${base}/api/auth/oauth/${provider}/start`
}

/**
 * Reads the token or error the API appends to the URL fragment after an
 * OAuth callback. A fragment is used on purpose: browsers never send it to
 * the static host, so the access token does not end up in server logs.
 */
export function readOAuthCallback(hash: string): OAuthCallback {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  if (!raw) return { status: 'none' }

  const params = new URLSearchParams(raw)
  const token = params.get('oauth_token')
  if (token) return { status: 'token', token, provider: asProvider(params.get('oauth_provider')) }

  const error = params.get('oauth_error')
  if (error) return { status: 'error', message: error }

  return { status: 'none' }
}

/** Removes the OAuth fragment from the address bar without reloading the page. */
export function clearOAuthHash(): void {
  if (typeof window === 'undefined') return
  const { pathname, search } = window.location
  window.history.replaceState(null, '', `${pathname}${search}`)
}
