export type YouTubeHealth = { ok: boolean; message?: string; version?: string }
export type YouTubeVideo = { file: File; id: string }

const DEFAULT_ENDPOINT = 'http://127.0.0.1:8787'
const ENDPOINT_STORAGE_KEY = 'clipanything.youtube.helper.endpoint'

/** Reads the helper address saved by the owner, falling back to the local default. */
export function getHelperEndpoint(): string {
  try {
    return localStorage.getItem(ENDPOINT_STORAGE_KEY) || DEFAULT_ENDPOINT
  } catch {
    return DEFAULT_ENDPOINT
  }
}

export function setHelperEndpoint(value: string): void {
  try {
    localStorage.setItem(ENDPOINT_STORAGE_KEY, value.trim() || DEFAULT_ENDPOINT)
  } catch {
    // Private browsing may block storage; the default still works.
  }
}

function normalizeEndpoint(value: string): string {
  const endpoint = (value.trim() || DEFAULT_ENDPOINT).replace(/\/+$/, '')
  let parsed: URL
  try {
    parsed = new URL(endpoint)
  } catch {
    throw new Error('Enter a valid helper address, for example http://127.0.0.1:8787.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('The helper address must start with http:// or https://.')
  }
  return parsed.toString().replace(/\/+$/, '')
}

/** Accepts public YouTube watch, short, embed and youtu.be links only. */
export function parseYouTubeUrl(input: string): { id: string; canonical: string } {
  const raw = input.trim()
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('Paste a full YouTube link, for example https://www.youtube.com/watch?v=…')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http(s) YouTube links are supported.')
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  let id = ''
  if (host === 'youtu.be') {
    id = url.pathname.split('/').filter(Boolean)[0] ?? ''
  } else if (host === 'youtube.com' || host === 'm.youtube.com') {
    if (url.pathname === '/watch') id = url.searchParams.get('v') ?? ''
    else {
      const match = url.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)
      id = match?.[1] ?? ''
    }
  } else {
    throw new Error('That link is not from YouTube.')
  }
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) {
    throw new Error('That YouTube link does not contain a valid video ID.')
  }
  return { id, canonical: `https://www.youtube.com/watch?v=${id}` }
}

export async function checkYouTubeHelper(endpoint: string, signal?: AbortSignal): Promise<YouTubeHealth> {
  const base = normalizeEndpoint(endpoint)
  try {
    const response = await fetch(`${base}/health`, { signal })
    if (!response.ok) return { ok: false, message: `The helper answered with status ${response.status}.` }
    const data = await response.json() as Partial<YouTubeHealth>
    return {
      ok: data.ok === true,
      message: typeof data.message === 'string' ? data.message : undefined,
      version: typeof data.version === 'string' ? data.version : undefined,
    }
  } catch (error) {
    if (signal?.aborted) throw error
    return { ok: false, message: 'No local helper found. Start youtube-fetch.mjs on your computer first.' }
  }
}

export async function fetchYouTubeVideo(
  input: string,
  endpoint: string,
  signal?: AbortSignal,
  onStatus?: (message: string) => void,
): Promise<YouTubeVideo> {
  const { id, canonical } = parseYouTubeUrl(input)
  const base = normalizeEndpoint(endpoint)
  onStatus?.('Downloading the public video with the local helper…')
  let response: Response
  try {
    response = await fetch(`${base}/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: canonical }),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error('Could not reach the local helper. Check that it is still running.')
  }

  if (!response.ok) {
    let message = `The helper could not download that video (status ${response.status}).`
    try {
      const data = await response.json() as { error?: string }
      if (data.error) message = data.error
    } catch {
      // Keep the generic message when the helper returned plain text.
    }
    throw new Error(message)
  }

  const blob = await response.blob()
  if (!blob.size) throw new Error('The helper returned an empty video. The link may be unavailable.')
  const suggested = response.headers.get('x-video-id') || id
  const safeName = suggested.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || id
  return { file: new File([blob], `youtube-${safeName}.mp4`, { type: 'video/mp4' }), id }
}
