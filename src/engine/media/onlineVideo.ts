/**
 * Browser-only online video import.
 *
 * The browser cannot read YouTube's signed, cross-origin streams by itself:
 * WebGPU accelerates local AI inference, not network access. This module uses
 * two real paths, with no software installed on the visitor's device:
 *
 *   1. Direct http(s) video links are fetched by the visitor's browser.
 *   2. YouTube links are resolved through Cobalt-compatible public instances.
 *      Instances that need a browser check tied to their own website cannot
 *      pass that check from this app, so public instances without a check are
 *      tried first. The live public list is discovered from cobalt.directory
 *      when available; protected instances are only a last resort for owners
 *      who supplied their own API key.
 *
 * Every byte comes from a real network response. Failures are surfaced and no
 * preview, transcript or clip is invented when an import fails.
 */
import { FFmpeg } from '@ffmpeg/ffmpeg'
import coreURL from '@ffmpeg/core?url'
import wasmURL from '@ffmpeg/core/wasm?url'
import { resolveWithHfSpace } from './hfSpace'
import { parseYouTubeUrl } from './youtube'

export type OnlineVideoSettings = {
  resolverEndpoint: string
  apiKey: string
  proxyEndpoint: string
}

export type OnlineVideo = {
  file: File
  id: string
  source: 'youtube' | 'direct'
}

export type OnlineVideoRequest = {
  url: string
  settings?: Partial<OnlineVideoSettings>
  signal?: AbortSignal
  onStatus?: (message: string) => void
}

type KnownResolver = { endpoint: string; sitekey: string }

/**
 * Public Cobalt-compatible instances that advertise YouTube support.
 *
 * Turnstile widgets are registered for the resolver's own frontend domain, so
 * a token created here is rejected by those instances with
 * `error.api.auth.jwt.missing`. The two open instances below need no browser
 * check and are tried first; the live list can add more open instances at
 * runtime. Checked instances remain as a last resort for a supplied API key.
 */
export const KNOWN_RESOLVERS: readonly KnownResolver[] = [
  { endpoint: 'https://rue-cobalt.xenon.zone', sitekey: '' },
  { endpoint: 'https://cobaltapi.cjs.nz', sitekey: '' },
  { endpoint: 'https://yuuri-c.meowing.de', sitekey: '0x4AAAAAABhzartpLFFY4gsC' },
  { endpoint: 'https://bergung-api.hoffnungfuerdiezukunft.net', sitekey: '0x4AAAAAAEC7WXVUfb-TGdlR' },
]

/** The public directory embeds instance health data and allows browser reads. */
const RESOLVER_DIRECTORY_URL = 'https://cobalt.directory'
const DIRECTORY_CACHE_MS = 10 * 60 * 1000
const DIRECTORY_MARKER = 'data: [null,'
type DirectoryInstance = {
  api?: unknown
  protocol?: unknown
  online?: unknown
  turnstile?: unknown
  scorePct?: unknown
  tests?: { youtube?: { status?: unknown } }
}
let directoryCache: { endpoints: string[]; at: number } | null = null

/** `auto` means "try every public resolver, then the Hugging Face Space". */
export const DEFAULT_RESOLVER_ENDPOINT = 'auto'
/** Selecting this address uses only the owner-suggested Hugging Face Space. */
export const HF_SPACE_ENDPOINT = 'hf-space'
export const MAX_REMOTE_BYTES = 450 * 1024 * 1024

const SETTINGS_KEY = 'clipanything.onlineVideo.settings'
const LEGACY_ENDPOINTS = new Set([
  'https://api.cobalt.tools',
  'https://cobalt.tools',
  'http://localhost:8787',
])
const VIDEO_EXTENSIONS = /\.(mp4|m4v|webm|mov|ogv|ogg|mkv)(?:[?#]|$)/i
const MIME_EXTENSIONS: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/x-m4v': 'm4v',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/ogg': 'ogv',
}

type TurnstileApi = {
  render: (container: HTMLElement, options: Record<string, unknown>) => string
  execute?: (widget: string | HTMLElement) => void
  getResponse?: (widget: string | HTMLElement) => string | undefined
  reset?: (widget: string | HTMLElement) => void
  remove?: (widget: string | HTMLElement) => void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

let turnstileLoad: Promise<TurnstileApi | null> | null = null

export function defaultOnlineSettings(): OnlineVideoSettings {
  return { resolverEndpoint: DEFAULT_RESOLVER_ENDPOINT, apiKey: '', proxyEndpoint: '' }
}

/** Reads the saved online-import addresses. Storage may be blocked in private mode. */
export function getOnlineSettings(): OnlineVideoSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return defaultOnlineSettings()
    const saved = JSON.parse(raw) as Partial<OnlineVideoSettings>
    const savedEndpoint = typeof saved.resolverEndpoint === 'string' ? saved.resolverEndpoint.trim() : ''
    return {
      resolverEndpoint: savedEndpoint && !isAutomaticResolverEndpoint(savedEndpoint)
        ? savedEndpoint : DEFAULT_RESOLVER_ENDPOINT,
      apiKey: typeof saved.apiKey === 'string' ? saved.apiKey.trim() : '',
      proxyEndpoint: typeof saved.proxyEndpoint === 'string' ? saved.proxyEndpoint.trim() : '',
    }
  } catch {
    return defaultOnlineSettings()
  }
}

export function setOnlineSettings(patch: Partial<OnlineVideoSettings>): OnlineVideoSettings {
  const next = { ...getOnlineSettings(), ...patch }
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next))
  } catch {
    // The settings still apply for this session when storage is unavailable.
  }
  return next
}

function assertHttpUrl(value: string, label: string): URL {
  let parsed: URL
  try {
    parsed = new URL(value.trim())
  } catch {
    throw new Error(`Enter a valid ${label}.`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`The ${label} must start with http:// or https://.`)
  }
  return parsed
}

export type VideoLink =
  | { kind: 'youtube'; id: string; canonical: string }
  | { kind: 'direct'; url: URL }

/** Accepts public YouTube links and direct http(s) video links. */
export function classifyVideoLink(input: string): VideoLink {
  const raw = input.trim()
  const parsed = assertHttpUrl(raw, 'video link')
  try {
    const youtube = parseYouTubeUrl(raw)
    return { kind: 'youtube', id: youtube.id, canonical: youtube.canonical }
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (/\/watch\?v=|youtube\.com\/|youtu\.be/.test(raw) && /valid video ID|Only http/.test(message)) throw error
  }
  if (/\.m3u8(?:[?#]|$)/i.test(parsed.pathname)) {
    throw new Error('Live HLS links cannot be saved as a video file. Use a direct MP4 or WebM link.')
  }
  if (/^\/(?:watch|shorts|embed)(?:\/|$)/.test(parsed.pathname)) {
    throw new Error('That link is not from YouTube. Paste a YouTube link or a direct MP4/WebM file link.')
  }
  return { kind: 'direct', url: parsed }
}

function abortError(signal?: AbortSignal): Error {
  const reason = signal?.reason
  return reason instanceof Error ? reason : new DOMException('Import cancelled.', 'AbortError')
}

function timeoutSignal(signal: AbortSignal | undefined, milliseconds: number) {
  const controller = new AbortController()
  const onAbort = () => controller.abort(signal?.reason)
  if (signal?.aborted) controller.abort(signal.reason)
  else signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(
    () => controller.abort(new DOMException('The request timed out.', 'TimeoutError')),
    milliseconds,
  )
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    },
  }
}

function proxyUrl(streamUrl: string, proxy: string): string {
  if (!proxy.trim()) return streamUrl
  const template = assertHttpUrl(proxy, 'CORS proxy address').toString().replace(/\/+$/, '')
  return template.includes('{url}')
    ? template.replace('{url}', encodeURIComponent(streamUrl))
    : `${template}?url=${encodeURIComponent(streamUrl)}`
}

function isDocumentResponse(contentType: string): boolean {
  return /^(?:text\/|application\/(?:json|xml|xhtml\+xml))/.test(contentType.split(';')[0].trim().toLowerCase())
}

function extensionFor(url: string, contentType: string, fallback: string): string {
  const fromUrl = decodeURIComponent(url.split(/[?#]/)[0] || '').match(VIDEO_EXTENSIONS)?.[1]
  if (fromUrl) return fromUrl.toLowerCase()
  const base = contentType.split(';')[0].trim().toLowerCase()
  return MIME_EXTENSIONS[base] || fallback
}

function fileFromBytes(bytes: Uint8Array, name: string, contentType: string): File {
  const type = contentType.split(';')[0].trim().toLowerCase()
  const safeName = name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'video'
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new File([copy], safeName, { type: type.startsWith('video/') ? type : 'video/mp4' })
}

/** Reads a real response stream, enforcing a size cap and reporting measured bytes. */
async function readVideoBytes(
  response: Response,
  signal: AbortSignal | undefined,
  onStatus: ((message: string) => void) | undefined,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const contentType = response.headers.get('content-type') || ''
  const declared = Number(response.headers.get('content-length')) || 0
  const estimated = Number(response.headers.get('estimated-content-length')) || 0
  if (declared > MAX_REMOTE_BYTES) {
    throw new Error('That video is larger than the 450 MB browser import limit.')
  }
  const reader = response.body?.getReader()
  if (!reader) {
    const buffer = await response.arrayBuffer()
    if (buffer.byteLength > MAX_REMOTE_BYTES) throw new Error('That video is larger than the 450 MB browser import limit.')
    return { bytes: new Uint8Array(buffer), contentType }
  }
  onStatus?.('Downloading video…')
  const chunks: Uint8Array[] = []
  let received = 0
  let lastReport = 0
  try {
    for (;;) {
      if (signal?.aborted) throw abortError(signal)
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      received += value.byteLength
      if (received > MAX_REMOTE_BYTES) throw new Error('That video is larger than the 450 MB browser import limit.')
      chunks.push(value)
      if (onStatus && received - lastReport >= 4 * 1024 * 1024) {
        lastReport = received
        const mb = (received / 1024 / 1024).toFixed(1)
        const total = declared > 0
          ? ` of ${(declared / 1024 / 1024).toFixed(1)} MB`
          : estimated > 0 ? ` of ~${(estimated / 1024 / 1024).toFixed(1)} MB` : ''
        onStatus(`Downloading video · ${mb} MB${total}.`)
      }
    }
  } finally {
    reader.releaseLock()
  }
  // Some Cobalt tunnels answer with a body that a stream reader reports as
  // empty even though it contains the whole file. Retry once as a buffer.
  if (!received) {
    try {
      const buffered = await response.arrayBuffer()
      if (buffered.byteLength > MAX_REMOTE_BYTES) {
        throw new Error('That video is larger than the 450 MB browser import limit.')
      }
      if (buffered.byteLength) return { bytes: new Uint8Array(buffered), contentType }
    } catch (error) {
      if (error instanceof Error && /larger than the 450 MB/.test(error.message)) throw error
      // The stream was already consumed; the honest empty-video error below stands.
    }
  }
  const bytes = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  if (!bytes.length) throw new Error('The online source returned an empty video.')
  return { bytes, contentType }
}

type ResolvedMedia =
  | { kind: 'response'; response: Response }
  | { kind: 'url'; url: string }
  | { kind: 'merge'; urls: string[] }

const ERROR_MESSAGES: Record<string, string> = {
  'error.api.youtube.login': 'YouTube requires sign-in on that resolver right now',
  'error.api.auth.jwt.missing': 'the resolver browser check did not complete',
  'error.api.auth.jwt.invalid': 'the resolver session expired',
  'error.api.auth.turnstile.missing': 'the resolver browser check was not available',
  'error.api.auth.api_key.missing': 'the resolver needs an API key',
  'error.api.auth.api_key.invalid': 'the resolver rejected the API key',
  'error.api.not-supported.service': 'that site is not supported by the resolver',
  'error.api.url.invalid': 'the link is invalid or private',
  'error.api.url.unsafe': 'the link is not a public video',
  'error.api.content.video.unavailable': 'that video is unavailable on the resolver',
  'error.api.content.video.too.long': 'that video is too long for the resolver',
  'error.api.fetch.fail': 'the resolver could not fetch that video',
  'error.api.fetch.empty': 'the resolver returned an empty video',
  'error.api.ratelimit.exceeded': 'the resolver is rate limiting requests',
  'error.api.timed_out': 'the resolver timed out',
  'error.api.unreachable': 'the resolver could not be reached',
}

function jsonMessage(body: unknown): string {
  if (!body || typeof body !== 'object') return ''
  const data = body as Record<string, unknown>
  const error = data.error
  if (error && typeof error === 'object') {
    const details = error as Record<string, unknown>
    const code = String(details.code || '')
    if (code) {
      const message = ERROR_MESSAGES[code] || code.replace(/^error\.(?:api\.)?/, '').replace(/\./g, ' ')
      // Cobalt reports the instance's maximum video duration in seconds here.
      const context = details.context && typeof details.context === 'object'
        ? details.context as Record<string, unknown> : {}
      const limit = Number(context.limit)
      return code.includes('too.long') && Number.isFinite(limit) && limit > 0
        ? `${message} (this resolver allows ${Math.round(limit / 60)} minutes)`
        : message
    }
  }
  for (const key of ['error', 'text', 'message']) {
    if (typeof data[key] === 'string' && data[key]) return data[key] as string
  }
  return ''
}

async function safeJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const body = await response.json()
    return body && typeof body === 'object' ? body as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function endpointWithoutSlash(endpoint: string): string {
  return assertHttpUrl(endpoint, 'online resolver address').toString().replace(/\/+$/, '')
}

/** The owner can select the Space by its short name or its full Hugging Face URL. */
export function isHfSpaceEndpoint(endpoint: string): boolean {
  const clean = endpoint.trim().replace(/\/+$/, '').toLowerCase()
  return clean === HF_SPACE_ENDPOINT || clean.includes('huggingface.co/spaces/devmiles/youtube_video_downloader')
}

/** The default, a blank field and retired hosted addresses all mean "automatic". */
export function isAutomaticResolverEndpoint(endpoint: string): boolean {
  const clean = endpoint.trim().replace(/\/+$/, '')
  return !clean || clean.toLowerCase() === 'auto' || LEGACY_ENDPOINTS.has(clean)
}

/** Expand the automatic setting into the static Cobalt fallback list. */
export function resolverCandidates(endpoint: string): string[] {
  if (isAutomaticResolverEndpoint(endpoint)) {
    return KNOWN_RESOLVERS.map(resolver => resolver.endpoint)
  }
  if (isHfSpaceEndpoint(endpoint)) return []
  return [endpointWithoutSlash(endpoint.trim())]
}

/** Finds the end of a JSON object inside the directory page, ignoring strings. */
function closingBrace(text: string, start: number): number {
  let depth = 0
  let quoted = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
      continue
    }
    if (char === '"') quoted = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

/**
 * Reads the directory page's embedded instance data and returns only public
 * instances that need no browser check and passed a recent YouTube test.
 * Exported so the parser can be tested without a network.
 */
export function parseResolverDirectory(html: string): string[] {
  const marker = html.indexOf(DIRECTORY_MARKER)
  if (marker < 0) return []
  const start = html.indexOf('{', marker + DIRECTORY_MARKER.length)
  if (start < 0) return []
  const end = closingBrace(html, start)
  if (end < 0) return []
  let data: { data?: { instances?: DirectoryInstance[] } }
  try {
    data = JSON.parse(html.slice(start, end + 1)) as typeof data
  } catch {
    return []
  }
  const instances = data.data?.instances
  if (!Array.isArray(instances)) return []
  const endpoints = new Set<string>()
  for (const instance of instances) {
    if (instance.online === false || instance.turnstile === true) continue
    if (instance.tests?.youtube?.status !== true) continue
    if (typeof instance.api !== 'string' || instance.protocol !== 'https') continue
    try {
      const endpoint = endpointWithoutSlash(`${instance.protocol}://${instance.api}`)
      endpoints.add(endpoint)
    } catch {
      continue
    }
  }
  return [...endpoints].sort((left, right) => {
    const score = (value: string) => instances.find(item => {
      try { return endpointWithoutSlash(`${String(item.protocol)}://${String(item.api)}`) === value } catch { return false }
    })?.scorePct ?? 0
    return Number(score(right)) - Number(score(left))
  })
}

/** Refreshes the public open-resolver list at most every ten minutes. */
async function discoverOpenResolvers(
  signal: AbortSignal | undefined,
  onStatus: ((message: string) => void) | undefined,
): Promise<string[]> {
  if (typeof window === 'undefined') return []
  if (directoryCache && Date.now() - directoryCache.at < DIRECTORY_CACHE_MS) return directoryCache.endpoints
  const timed = timeoutSignal(signal, 8000)
  try {
    onStatus?.('Checking the public resolver list…')
    const response = await fetch(RESOLVER_DIRECTORY_URL, {
      headers: { Accept: 'text/html' },
      signal: timed.signal,
    })
    if (!response.ok) return []
    const endpoints = parseResolverDirectory(await response.text())
    directoryCache = { endpoints, at: Date.now() }
    return endpoints
  } catch {
    if (signal?.aborted) throw abortError(signal)
    return []
  } finally {
    timed.dispose()
  }
}

/** Open instances from the live directory first, then the static fallbacks. */
async function automaticResolverCandidates(
  endpoint: string,
  signal: AbortSignal | undefined,
  onStatus: ((message: string) => void) | undefined,
): Promise<string[]> {
  const staticList = resolverCandidates(endpoint)
  if (!isAutomaticResolverEndpoint(endpoint)) return staticList
  const discovered = await discoverOpenResolvers(signal, onStatus)
  const seen = new Set<string>()
  return [...discovered, ...staticList].filter(candidate => {
    const key = candidate.replace(/\/+$/, '').toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

async function discoverSitekey(endpoint: string, signal: AbortSignal | undefined): Promise<string> {
  const known = KNOWN_RESOLVERS.find(resolver => resolver.endpoint === endpoint)
  if (known) return known.sitekey
  const timed = timeoutSignal(signal, 6000)
  try {
    const response = await fetch(endpoint, { headers: { Accept: 'application/json' }, signal: timed.signal })
    if (!response.ok) return ''
    const info = await safeJson(response)
    const cobalt = info.cobalt && typeof info.cobalt === 'object' ? info.cobalt as Record<string, unknown> : {}
    return typeof cobalt.turnstileSitekey === 'string' ? cobalt.turnstileSitekey : ''
  } catch {
    return ''
  } finally {
    timed.dispose()
  }
}

function loadTurnstile(): Promise<TurnstileApi | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return Promise.resolve(null)
  if (window.turnstile) return Promise.resolve(window.turnstile)
  if (!turnstileLoad) {
    turnstileLoad = new Promise<TurnstileApi | null>(resolve => {
      const script = document.createElement('script')
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      script.async = true
      let done = false
      const finish = (api: TurnstileApi | null) => {
        if (done) return
        done = true
        resolve(api)
      }
      script.onload = () => finish(window.turnstile || null)
      script.onerror = () => finish(null)
      document.head.appendChild(script)
      setTimeout(() => finish(window.turnstile || null), 9000)
    }).then(api => {
      if (!api) turnstileLoad = null
      return api
    })
  }
  return turnstileLoad
}

/** Solves the resolver's own invisible Cloudflare check in this browser. */
async function solveTurnstile(
  sitekey: string,
  signal: AbortSignal | undefined,
  onStatus: ((message: string) => void) | undefined,
): Promise<string> {
  if (typeof document === 'undefined') return ''
  const api = await loadTurnstile()
  if (!api) return ''
  onStatus?.('Verifying this browser with the online resolver…')

  const container = document.createElement('div')
  // Turnstile's own invisible widget uses a 1×1, slightly visible, inert node.
  container.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0.01;z-index:-1;pointer-events:none;'
  document.body.appendChild(container)
  let widget = ''
  let settled = false
  try {
    return await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => finishError(new Error('Browser verification timed out.')), 20000)
      const onAbort = () => finishError(abortError(signal))
      const clear = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
      const finish = (token: string) => {
        if (settled) return
        settled = true
        clear()
        resolve(token)
      }
      const finishError = (error: Error) => {
        if (settled) return
        settled = true
        clear()
        reject(error)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) {
        finishError(abortError(signal))
        return
      }
      widget = api.render(container, {
        sitekey,
        size: 'invisible',
        execution: 'execute',
        appearance: 'execute',
        callback: (token: string) => finish(token),
        'error-callback': () => finishError(new Error('Browser verification failed.')),
      })
      api.execute?.(widget)
    })
  } catch {
    return ''
  } finally {
    try { if (widget) api.remove?.(widget) } catch { /* widget already gone */ }
    container.remove()
  }
}

async function createResolverSession(
  endpoint: string,
  sitekey: string,
  signal: AbortSignal | undefined,
  onStatus: ((message: string) => void) | undefined,
): Promise<string> {
  const token = await solveTurnstile(sitekey, signal, onStatus)
  if (!token) return ''
  const timed = timeoutSignal(signal, 12000)
  try {
    const response = await fetch(`${endpoint}/session`, {
      method: 'POST',
      headers: { 'cf-turnstile-response': token },
      signal: timed.signal,
    })
    if (!response.ok) return ''
    const session = await safeJson(response)
    return typeof session.token === 'string' ? session.token : ''
  } catch {
    return ''
  } finally {
    timed.dispose()
  }
}

function cobaltRequestBody(canonical: string) {
  // Cobalt v11 uses a strict schema. `tunnel` is not a request key;
  // `alwaysProxy` is the supported way to get a same-origin file stream.
  // h264/mp4 at 360p selects a progressive stream the browser can read directly.
  return {
    url: canonical,
    videoQuality: '360',
    downloadMode: 'auto',
    youtubeVideoCodec: 'h264',
    youtubeVideoContainer: 'mp4',
    alwaysProxy: true,
  }
}

function mediaFromCobalt(data: Record<string, unknown>): ResolvedMedia | null {
  const direct = [data.url, data.tunnel].find(value => typeof value === 'string' && /^https?:\/\//.test(value))
  if (typeof direct === 'string') return { kind: 'url', url: direct }

  if (Array.isArray(data.tunnel)) {
    const urls = data.tunnel.filter(value => typeof value === 'string' && /^https?:\/\//.test(value)) as string[]
    if (urls.length === 1) return { kind: 'url', url: urls[0] }
    if (urls.length > 1) return { kind: 'merge', urls }
  }

  const picker = Array.isArray(data.picker) ? data.picker as Array<Record<string, unknown>> : []
  const pick = picker.find(item => item.type !== 'photo' && typeof item.url === 'string' && /^https?:\/\//.test(item.url))
  if (pick && typeof pick.url === 'string') return { kind: 'url', url: pick.url }
  return null
}

/** Asks hosted Cobalt-compatible APIs for a real download URL. */
async function resolveWithCobalt(
  canonical: string,
  settings: OnlineVideoSettings,
  signal: AbortSignal | undefined,
  onStatus: ((message: string) => void) | undefined,
): Promise<ResolvedMedia> {
  const endpoints = await automaticResolverCandidates(settings.resolverEndpoint, signal, onStatus)
  const failures: string[] = []
  const recordFailure = (message: string): void => {
    failures.push(message)
    // Surfaced so automatic fallback to the Space is explainable, not silent.
    onStatus?.(`Resolver unavailable: ${message}.`)
  }

  for (let index = 0; index < endpoints.length; index += 1) {
    if (signal?.aborted) throw abortError(signal)
    const endpoint = endpoints[index]
    onStatus?.(`Checking online video resolver ${index + 1} of ${endpoints.length}…`)

    const sitekey = await discoverSitekey(endpoint, signal)
    const authorization = settings.apiKey
      ? `Api-Key ${settings.apiKey}`
      : sitekey
        ? `Bearer ${await createResolverSession(endpoint, sitekey, signal, onStatus)}`
        : ''
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(authorization && !authorization.endsWith(' ') ? { Authorization: authorization } : {}),
    }

    let response: Response
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(cobaltRequestBody(canonical)),
        signal,
      })
    } catch {
      if (signal?.aborted) throw abortError(signal)
      recordFailure(`${endpoint.replace(/^https?:\/\//, '')} could not be reached`)
      continue
    }

    const contentType = response.headers.get('content-type') || ''
    if (!response.ok) {
      recordFailure(jsonMessage(await safeJson(response)) || `responder returned status ${response.status}`)
      continue
    }
    if (!contentType.includes('json')) return { kind: 'response', response }

    const data = await safeJson(response)
    if (data.status === 'error') {
      recordFailure(jsonMessage(data) || 'the resolver refused this link')
      continue
    }
    const media = mediaFromCobalt(data)
    if (media) return media

    const ticker = typeof data.ticker === 'string' ? data.ticker : ''
    if (ticker) {
      for (let attempt = 0; attempt < 12; attempt += 1) {
        if (signal?.aborted) throw abortError(signal)
        await new Promise<void>(resolve => setTimeout(resolve, 1000))
        const poll = await fetch(`${endpoint}/ticker/${encodeURIComponent(ticker)}`, { signal }).catch(() => null)
        if (!poll || !poll.ok) continue
        const body = await safeJson(poll)
        const found = mediaFromCobalt(body)
        if (found) return found
        if (body.status === 'error') {
          recordFailure(jsonMessage(body) || 'the resolver could not fetch that video')
          break
        }
      }
    }
    recordFailure(`${endpoint.replace(/^https?:\/\//, '')} did not return a downloadable video`)
  }

  const reason = failures[0] || 'no resolver was available'
  throw new Error(`YouTube import is unavailable right now: ${reason}. Try another public link, a direct MP4/WebM link, or set your own resolver address.`)
}

/** Cobalt may return separate audio/video tunnels; FFmpeg.wasm merges them locally. */
async function mergeTunnels(
  urls: string[],
  settings: OnlineVideoSettings,
  signal: AbortSignal | undefined,
  onStatus: ((message: string) => void) | undefined,
): Promise<Uint8Array> {
  if (typeof window === 'undefined') {
    throw new Error('This resolver returned separate audio and video streams that cannot be merged here. Try another resolver.')
  }
  onStatus?.('Combining separate video and audio streams…')
  const ffmpeg = new FFmpeg()
  const onAbort = () => ffmpeg.terminate()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    await ffmpeg.load({ coreURL, wasmURL })
    for (let i = 0; i < urls.length && i < 2; i += 1) {
      const target = proxyUrl(urls[i], settings.proxyEndpoint)
      const response = await fetch(target, { signal })
      if (!response.ok) throw new Error(`The video stream download failed with status ${response.status}.`)
      const { bytes } = await readVideoBytes(response, signal, onStatus)
      await ffmpeg.writeFile(`stream${i}`, bytes)
    }
    const exitCode = await ffmpeg.exec([
      '-i', 'stream0', '-i', 'stream1',
      '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-movflags', '+faststart', 'merged.mp4',
    ])
    if (exitCode !== 0) throw new Error('The separate streams could not be combined into an MP4.')
    return await ffmpeg.readFile('merged.mp4') as Uint8Array
  } finally {
    signal?.removeEventListener('abort', onAbort)
    ffmpeg.terminate()
  }
}

async function downloadMedia(
  resolved: ResolvedMedia,
  settings: OnlineVideoSettings,
  signal: AbortSignal | undefined,
  onStatus: ((message: string) => void) | undefined,
): Promise<{ bytes: Uint8Array; contentType: string; url: string }> {
  if (resolved.kind === 'response') {
    const { bytes, contentType } = await readVideoBytes(resolved.response, signal, onStatus)
    return { bytes, contentType, url: '' }
  }
  if (resolved.kind === 'merge') {
    const bytes = await mergeTunnels(resolved.urls, settings, signal, onStatus)
    return { bytes, contentType: 'video/mp4', url: '' }
  }
  const target = proxyUrl(resolved.url, settings.proxyEndpoint)
  if (settings.proxyEndpoint) onStatus?.('Fetching the video through your CORS proxy…')
  let response: Response
  try {
    response = await fetch(target, { signal })
  } catch {
    if (signal?.aborted) throw abortError(signal)
    throw new Error('The video host blocked this browser fetch. Set a CORS proxy address in the online import settings, or use a direct video link.')
  }
  if (!response.ok) throw new Error(`The video download failed with status ${response.status}.`)
  const contentType = response.headers.get('content-type') || ''
  if (isDocumentResponse(contentType)) {
    throw new Error('The video source returned a document instead of video bytes. Check the resolver or proxy response.')
  }
  const { bytes } = await readVideoBytes(response, signal, onStatus)
  return { bytes, contentType, url: resolved.url }
}

/** Creates the same local File whether bytes came from Cobalt or the Space. */
async function youtubeFileFromMedia(
  id: string,
  resolved: ResolvedMedia,
  settings: OnlineVideoSettings,
  signal: AbortSignal | undefined,
  onStatus: ((message: string) => void) | undefined,
): Promise<OnlineVideo> {
  const media = await downloadMedia(resolved, settings, signal, onStatus)
  const extension = extensionFor(media.url, media.contentType, 'mp4')
  return {
    file: fileFromBytes(media.bytes, `youtube-${id}.${extension}`, media.contentType),
    id,
    source: 'youtube',
  }
}

/** Fetches a real video into a File that flows through the existing local AI pipeline. */
export async function importOnlineVideo({
  url,
  settings: override,
  signal,
  onStatus,
}: OnlineVideoRequest): Promise<OnlineVideo> {
  const link = classifyVideoLink(url)
  const saved = getOnlineSettings()
  const settings: OnlineVideoSettings = {
    resolverEndpoint: override?.resolverEndpoint || saved.resolverEndpoint,
    apiKey: override?.apiKey || saved.apiKey,
    proxyEndpoint: override?.proxyEndpoint || saved.proxyEndpoint,
  }
  if (link.kind === 'youtube') {
    if (isHfSpaceEndpoint(settings.resolverEndpoint)) {
      onStatus?.('Using the Hugging Face Space converter…')
      const spaceMedia = await resolveWithHfSpace(link.canonical, { signal, onStatus })
      return youtubeFileFromMedia(link.id, { kind: 'url', url: spaceMedia.url }, settings, signal, onStatus)
    }

    let resolved: ResolvedMedia
    try {
      resolved = await resolveWithCobalt(link.canonical, settings, signal, onStatus)
    } catch (error) {
      if (signal?.aborted || !isAutomaticResolverEndpoint(settings.resolverEndpoint)) throw error
      // The owner asked for this Space as the alternative when public resolvers
      // fail (notably on "content too_long"). Its own errors stay visible.
      onStatus?.('Public resolvers failed; trying the Hugging Face Space…')
      try {
        const spaceMedia = await resolveWithHfSpace(link.canonical, { signal, onStatus })
        resolved = { kind: 'url', url: spaceMedia.url }
      } catch (spaceError) {
        const cobaltMessage = error instanceof Error ? error.message : String(error)
        const spaceMessage = spaceError instanceof Error ? spaceError.message : String(spaceError)
        throw new Error(`${cobaltMessage} The Hugging Face Space fallback also failed: ${spaceMessage}`)
      }
    }
    return youtubeFileFromMedia(link.id, resolved, settings, signal, onStatus)
  }

  onStatus?.('Fetching the online video into this browser…')
  const target = proxyUrl(link.url.toString(), settings.proxyEndpoint)
  let response: Response
  try {
    response = await fetch(target, { signal })
  } catch {
    if (signal?.aborted) throw abortError(signal)
    throw new Error('That link could not be fetched. Check the address, or set a CORS proxy in the online import settings.')
  }
  if (!response.ok) throw new Error(`The video link returned status ${response.status}.`)
  const contentType = response.headers.get('content-type') || ''
  if (isDocumentResponse(contentType)) {
    throw new Error('That link returned a webpage, not a video. Paste a direct MP4 or WebM file link.')
  }
  const { bytes } = await readVideoBytes(response, signal, onStatus)
  const fileName = link.url.pathname.split('/').filter(Boolean).pop() || 'online-video'
  let fromUrl = fileName
  try { fromUrl = decodeURIComponent(fileName) } catch { /* keep the raw name */ }
  const ext = extensionFor(link.url.toString(), contentType, 'mp4')
  const name = VIDEO_EXTENSIONS.test(fromUrl) ? fromUrl : `online-video.${ext}`
  return { file: fileFromBytes(bytes, name, contentType), id: 'direct', source: 'direct' }
}

/** Compatibility wrapper used by older callers of the local-helper import. */
export async function importYouTubeVideo(request: {
  url: string
  endpoint?: string
  settings?: Partial<OnlineVideoSettings>
  signal?: AbortSignal
  onStatus?: (message: string) => void
}): Promise<OnlineVideo> {
  return importOnlineVideo({
    url: request.url,
    settings: { ...(request.endpoint ? { resolverEndpoint: request.endpoint } : {}), ...request.settings },
    signal: request.signal,
    onStatus: request.onStatus,
  })
}
