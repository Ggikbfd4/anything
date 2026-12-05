/**
 * Countdown helpers for projects that delete themselves 30 minutes after
 * processing. `expires_at` is a Unix timestamp in seconds (the same unit the
 * API uses for `created_at`).
 */

export function remainingSeconds(expiresAt?: number | null, nowMs: number = Date.now()): number | null {
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null
  return Math.max(0, Math.ceil(expiresAt - nowMs / 1000))
}

export function formatCountdown(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const minutes = Math.floor(total / 60)
  const rest = String(total % 60).padStart(2, '0')
  return `${String(minutes).padStart(2, '0')}:${rest}`
}

export function isProjectExpired(expiresAt?: number | null, nowMs: number = Date.now()): boolean {
  const remaining = remainingSeconds(expiresAt, nowMs)
  return remaining !== null && remaining <= 0
}
