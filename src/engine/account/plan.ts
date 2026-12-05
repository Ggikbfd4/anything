/**
 * Free/Pro account rules shared by the interface.
 *
 * These mirrors only drive what the person sees; the API enforces the same
 * limits, so hiding a button is never the only protection.
 */

const API_BASE = (((import.meta as ImportMeta & { env?: Record<string, string> }).env?.VITE_API_URL) || '').replace(/\/$/, '')

export type Plan = 'free' | 'pro'

export type Account = {
  id: number
  email: string
  plan: Plan
  subscriptionStatus: string
  currentPeriodEnd: number | null
  cancelAtPeriodEnd: boolean
}

export const ALL_CLIP_CHOICES = [3, 5, 8, 10] as const
export const FREE_CLIP_CHOICES: readonly number[] = [3, 5]
export const PRO_CLIP_CHOICES: readonly number[] = [3, 5, 8, 10]
export const PRO_PRICE_USD = 10

/** The three Free templates are always shown first, next to each other. */
export const FREE_CAPTION_STYLE_IDS = ['hormozi', 'creator-pop', 'tiktok-hype'] as const

export function isClipChoiceAllowed(plan: Plan, count: number): boolean {
  return (plan === 'pro' ? PRO_CLIP_CHOICES : FREE_CLIP_CHOICES).includes(count)
}

export function isCaptionStyleAllowed(plan: Plan, styleId: string): boolean {
  if (plan === 'pro') return true
  return (FREE_CAPTION_STYLE_IDS as readonly string[]).includes(styleId)
}

/**
 * Keep every style visible but put the allowed ones first, in the product's
 * order. Used by the caption gallery so Free shows its three templates next
 * to each other and Pro keeps the catalogue order.
 */
export function orderStyleIds(allIds: readonly string[], allowedStyleIds?: readonly string[]): string[] {
  if (!allowedStyleIds) return [...allIds]
  const known = new Set(allIds)
  const allowed = allowedStyleIds.filter(id => known.has(id))
  const allowedSet = new Set(allowed)
  return [...allowed, ...allIds.filter(id => !allowedSet.has(id))]
}

export function planLabel(plan: Plan): string {
  return plan === 'pro' ? 'Pro' : 'Free'
}

export function formatPlanDate(unixSeconds?: number | null): string {
  if (typeof unixSeconds !== 'number' || !Number.isFinite(unixSeconds)) return ''
  return new Date(unixSeconds * 1000).toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  })
}

export async function fetchAccount(token: string): Promise<Account> {
  const response = await fetch(`${API_BASE}/api/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  })
  if (!response.ok) {
    const error = new Error(`account ${response.status}`) as Error & { status?: number }
    error.status = response.status
    throw error
  }
  const data = await response.json() as {
    id: number
    email: string
    plan?: string
    subscription_status?: string
    current_period_end?: number | null
    cancel_at_period_end?: boolean
  }
  return {
    id: data.id,
    email: data.email,
    plan: data.plan === 'pro' ? 'pro' : 'free',
    subscriptionStatus: data.subscription_status || 'none',
    currentPeriodEnd: typeof data.current_period_end === 'number' ? data.current_period_end : null,
    cancelAtPeriodEnd: Boolean(data.cancel_at_period_end),
  }
}
