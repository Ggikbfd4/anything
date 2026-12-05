/**
 * Rewarded ads for Free downloads.
 *
 * The browser can only *show* the ad. A grant exists after the ad provider's
 * server-to-server callback reaches the API, so nothing here can fake a reward.
 * When no provider/tag is configured the gate says so instead of running a
 * timer.
 */

const API_BASE = (((import.meta as ImportMeta & { env?: Record<string, string> }).env?.VITE_API_URL) || '').replace(/\/$/, '')
export const REWARDED_AD_TAG_URL = (((import.meta as ImportMeta & { env?: Record<string, string> }).env?.VITE_REWARDED_AD_TAG_URL) || '').trim()

export type AdStatus = {
  provider: string | null
  configured: boolean
  rewardRequired: boolean
  plan?: string
}

export type AdSession = {
  sessionId: string
  token: string
  expiresAt: number
  provider: string | null
  configured: boolean
}

export async function fetchAdStatus(token: string): Promise<AdStatus> {
  const response = await fetch(`${API_BASE}/api/ads/status`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  })
  if (!response.ok) throw new Error(`Could not read the ad configuration (${response.status})`)
  return response.json() as Promise<AdStatus>
}

export async function createAdSession(
  token: string,
  jobId: string,
  clipName: string,
): Promise<AdSession> {
  const response = await fetch(`${API_BASE}/api/ads/session`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ job_id: jobId, clip_name: clipName }),
  })
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    let message = body
    try {
      message = (JSON.parse(body) as { detail?: string }).detail || body
    } catch {
      // Keep the raw body.
    }
    throw new Error(message || `Could not start the ad (${response.status})`)
  }
  return response.json() as Promise<AdSession>
}

export async function waitForReward(
  token: string,
  sessionId: string,
  options: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 5 * 60 * 1000
  const intervalMs = options.intervalMs ?? 2000
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    if (options.signal?.aborted) throw new Error('Cancelled.')
    const response = await fetch(`${API_BASE}/api/ads/session/${sessionId}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: options.signal,
    })
    if (!response.ok) throw new Error(`Could not read the ad reward (${response.status})`)
    const data = await response.json() as {
      status: string
      expiresAt: number
    }
    if (data.status === 'rewarded' || data.status === 'consumed') return
    if (data.expiresAt * 1000 < Date.now()) {
      throw new Error('The ad session expired. Please try again.')
    }
    await new Promise(resolve => window.setTimeout(resolve, intervalMs))
  }
  throw new Error('The ad reward was not confirmed in time. Please try again.')
}

// ---------------------------------------------------------------------------
// Google IMA rewarded ad player (works with any IMA-compatible VAST tag)
// ---------------------------------------------------------------------------

type ImaAdEvent = { type?: string; getAdsManager?: (video: HTMLVideoElement) => ImaAdsManager }
type ImaAdsManager = {
  addEventListener: (type: string, handler: (event: ImaAdEvent) => void, capture?: boolean) => void
  init: (width: number, height: number, viewMode: string) => void
  start: () => void
  destroy: () => void
}
type ImaGlobal = {
  AdDisplayContainer: new (container: HTMLElement, video: HTMLVideoElement) => { initialize: () => void }
  AdsLoader: new (container: unknown) => {
    addEventListener: (type: string, handler: (event: ImaAdEvent) => void, capture?: boolean) => void
    requestAds: (request: unknown) => void
    contentComplete: () => void
  }
  AdsRequest: new () => {
    adTagUrl: string
    linearAdSlotWidth: number
    linearAdSlotHeight: number
    nonLinearAdSlotWidth: number
    nonLinearAdSlotHeight: number
  }
  AdEvent: { Type: Record<string, string> }
  AdErrorEvent: { Type: Record<string, string> }
  ViewMode: { FULLSCREEN: string }
}

let imaPromise: Promise<ImaGlobal> | null = null

function loadIma(): Promise<ImaGlobal> {
  if (imaPromise) return imaPromise
  imaPromise = new Promise((resolve, reject) => {
    const existing = (window as unknown as { google?: { ima?: ImaGlobal } }).google?.ima
    if (existing) {
      resolve(existing)
      return
    }
    const script = document.createElement('script')
    script.src = 'https://imasdk.googleapis.com/js/sdkloader/ima3.js'
    script.async = true
    script.onload = () => {
      const ima = (window as unknown as { google?: { ima?: ImaGlobal } }).google?.ima
      if (ima) resolve(ima)
      else reject(new Error('The ad player loaded but did not initialize.'))
    }
    script.onerror = () => reject(new Error('The ad player could not be loaded.'))
    document.head.appendChild(script)
  })
  return imaPromise
}

/**
 * Play one rewarded ad. Resolves only on the ad's REWARDED event; a skipped or
 * failed ad resolves with its honest outcome so the caller never grants access.
 */
export async function playRewardedAd(options: {
  sessionId: string
  sessionToken: string
}): Promise<'rewarded' | 'skipped' | 'error'> {
  if (!REWARDED_AD_TAG_URL) return 'error'
  const google = await loadIma()

  return new Promise(resolve => {
    const overlay = document.createElement('div')
    overlay.className = 'rewarded-ad-overlay'
    const stage = document.createElement('div')
    stage.className = 'rewarded-ad-stage'
    const video = document.createElement('video')
    video.className = 'rewarded-ad-video'
    video.playsInline = true
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'rewarded-ad-close'
    close.textContent = 'Close ad'
    stage.append(video, close)
    overlay.append(stage)
    document.body.append(overlay)

    let finished = false
    let adsManager: ImaAdsManager | null = null
    const finish = (result: 'rewarded' | 'skipped' | 'error') => {
      if (finished) return
      finished = true
      try { adsManager?.destroy() } catch { /* The player may already be gone. */ }
      overlay.remove()
      resolve(result)
    }
    close.addEventListener('click', () => finish('skipped'))

    try {
      const display = new google.AdDisplayContainer(stage, video)
      display.initialize()
      const loader = new google.AdsLoader(display)
      const request = new google.AdsRequest()
      const tag = REWARDED_AD_TAG_URL
        .replaceAll('{session_id}', encodeURIComponent(options.sessionId))
        .replaceAll('{token}', encodeURIComponent(options.sessionToken))
      request.adTagUrl = tag
      request.linearAdSlotWidth = Math.min(1280, window.innerWidth)
      request.linearAdSlotHeight = Math.min(720, window.innerHeight)
      request.nonLinearAdSlotWidth = Math.min(1280, window.innerWidth)
      request.nonLinearAdSlotHeight = 240

      const eventTypes = google.AdEvent.Type
      loader.addEventListener(eventTypes.ADS_MANAGER_LOADED, (event: ImaAdEvent) => {
        adsManager = event.getAdsManager?.(video) ?? null
        if (!adsManager) {
          finish('error')
          return
        }
        adsManager.addEventListener(eventTypes.REWARDED, () => finish('rewarded'))
        adsManager.addEventListener(eventTypes.ALL_ADS_COMPLETED, () => finish('skipped'))
        adsManager.init(
          Math.min(1280, window.innerWidth),
          Math.min(720, window.innerHeight),
          google.ViewMode.FULLSCREEN,
        )
        adsManager.start()
      })
      loader.addEventListener(
        google.AdErrorEvent.Type.AD_ERROR,
        () => finish('error'),
      )
      loader.requestAds(request)
    } catch {
      finish('error')
    }
  })
}
