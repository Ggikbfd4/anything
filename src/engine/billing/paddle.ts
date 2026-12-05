/** Paddle.js checkout and customer portal. Secret keys stay on the server. */

const API_BASE = (((import.meta as ImportMeta & { env?: Record<string, string> }).env?.VITE_API_URL) || '').replace(/\/$/, '')
const PADDLE_SCRIPT = 'https://cdn.paddle.com/paddle/v2/paddle.js'

export type BillingConfig = {
  provider: string
  environment: 'sandbox' | 'production'
  configured: boolean
  clientToken: string
  priceId: string
  priceUsd: number
  webhookConfigured: boolean
}

type PaddleGlobal = {
  Environment?: { set: (environment: string) => void }
  Initialize: (options: Record<string, unknown>) => void
  Checkout: { open: (options: Record<string, unknown>) => void }
}

let paddlePromise: Promise<PaddleGlobal> | null = null

export function loadPaddle(): Promise<PaddleGlobal> {
  if (paddlePromise) return paddlePromise
  paddlePromise = new Promise((resolve, reject) => {
    const existing = (window as unknown as { Paddle?: PaddleGlobal }).Paddle
    if (existing) {
      resolve(existing)
      return
    }
    const script = document.createElement('script')
    script.src = PADDLE_SCRIPT
    script.async = true
    script.onload = () => {
      const paddle = (window as unknown as { Paddle?: PaddleGlobal }).Paddle
      if (paddle) resolve(paddle)
      else reject(new Error('Paddle.js loaded but did not initialize.'))
    }
    script.onerror = () => reject(new Error('Paddle.js could not be loaded. Check your connection.'))
    document.head.appendChild(script)
  })
  return paddlePromise
}

async function readError(response: Response): Promise<string> {
  const body = await response.text().catch(() => '')
  try {
    const parsed = JSON.parse(body) as { detail?: string }
    return parsed.detail || body || `Request failed (${response.status})`
  } catch {
    return body || `Request failed (${response.status})`
  }
}

export async function fetchBillingConfig(): Promise<BillingConfig> {
  const response = await fetch(`${API_BASE}/api/billing/config`, { cache: 'no-store' })
  if (!response.ok) throw new Error(await readError(response))
  return response.json() as Promise<BillingConfig>
}

export async function beginCheckout(token: string, config: BillingConfig): Promise<void> {
  const response = await fetch(`${API_BASE}/api/billing/checkout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!response.ok) throw new Error(await readError(response))
  const { transactionId } = await response.json() as { transactionId: string }

  const paddle = await loadPaddle()
  paddle.Environment?.set(config.environment === 'production' ? 'production' : 'sandbox')
  paddle.Initialize({
    token: config.clientToken,
    eventCallback: (event: { name?: string }) => {
      if (event?.name === 'checkout.completed') {
        window.dispatchEvent(new CustomEvent('clipanything:checkout-completed'))
      }
    },
  })
  paddle.Checkout.open({ transactionId })
}

export async function openBillingPortal(token: string): Promise<void> {
  const response = await fetch(`${API_BASE}/api/billing/portal`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!response.ok) throw new Error(await readError(response))
  const { url } = await response.json() as { url: string }
  window.location.assign(url)
}
