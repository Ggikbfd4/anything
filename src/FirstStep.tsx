import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ChangeEvent,
  DragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  SyntheticEvent,
} from 'react'
import type { DevicePreference } from './engine/ai/device'
import { isCancellation, transcribeUploadedVideo } from './engine/uploadTranscription'
import type { UploadPhase, UploadTranscriptionResult } from './engine/uploadTranscription'
import {
  ASPECT_RATIO_LABELS,
  CLIP_LENGTH_PRESETS,
  UPLOAD_ASPECT_RATIOS,
  detectHighlightsForUpload,
  downloadClipSegment,
  getCachedFaceAnalysis,
  getCachedObjectAnalysis,
  isHighlightCancellation,
} from './engine/uploadHighlights'
import type { ClipLengthPreset, HighlightPhase, HighlightDetectionResult, UploadAspectRatio } from './engine/uploadHighlights'
import { hasSubjectTrack, planSubjectCropPath, sampleCropPath } from './engine/clips/subjectTracking'
import type { TrackingMode } from './engine/clips/subjectTracking'
import type { CropKeyframe } from './engine/clips/cropping'
import { getCropGeometry } from './engine/clips/cropping'
import { DEFAULT_WHISPER_MODEL_ID, WHISPER_MODELS } from './engine/audio/whisperModels'
import type { WhisperModelId } from './engine/audio/whisperModels'
import {
  DEFAULT_RESOLVER_ENDPOINT,
  getOnlineSettings,
  HF_SPACE_ENDPOINT,
  importOnlineVideo,
  isAutomaticResolverEndpoint,
  isHfSpaceEndpoint,
  setOnlineSettings,
} from './engine/media/onlineVideo'
import type { OnlineVideoSettings } from './engine/media/onlineVideo'
import { clampPreviewTime, formatPreviewTime, isVideoFile } from './uploadPreview'
import { generateCaptions } from './engine/captions/generator'
import type { CaptionCue } from './engine/captions/generator'
import { SERVER_CAPTION_STYLES } from './engine/server/captions'
import type { ServerCaptionStyle } from './engine/server/captions'
import { DEFAULT_CAPITE_STYLE } from './engine/captions/capiteStyles'
import { UploadError, postFormWithProgress } from './engine/server/upload'
import { clearOAuthHash, readOAuthCallback } from './engine/auth/oauth'
import {
  ALL_CLIP_CHOICES,
  FREE_CAPTION_STYLE_IDS,
  fetchAccount,
  formatPlanDate,
  isCaptionStyleAllowed,
  isClipChoiceAllowed,
  type Account,
} from './engine/account/plan'
import CapiteStyleGallery from './components/CapiteStyleGallery'
import UpgradeDialog from './components/UpgradeDialog'
import DownloadGate from './components/DownloadGate'
import FinalVideoStudio from './components/FinalVideoStudio'
import AuthScreen from './components/AuthScreen'
import MyProjects from './components/MyProjects'
import { SiteFooter } from './site/SiteChrome'
import './first-step.css'

const MAX_FILE_BYTES = 500 * 1024 * 1024
const MAX_TILT_DEGREES = 8
const TILT_PROPERTIES = ['--tilt-x', '--tilt-y', '--glow-x', '--glow-y'] as const
const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')

/**
 * Last-used processing options. They survive a reload (and an unexpected
 * browser close) but are validated against the real option sets so stale or
 * hand-edited storage can never produce an invalid request.
 */
const SETTINGS_KEY = 'clipanything.settings.v1'
type SavedSettings = {
  clipLength?: ClipLengthPreset
  aspectRatio?: UploadAspectRatio
  captions?: boolean
  captionStyle?: ServerCaptionStyle
  maxClips?: number
}

const MAX_CLIPS_CHOICES = [3, 5, 8, 10] as const

function readSavedSettings(): SavedSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const saved: SavedSettings = {}
    if (parsed.clipLength === 'short' || parsed.clipLength === 'medium' || parsed.clipLength === 'long') {
      saved.clipLength = parsed.clipLength
    }
    if (parsed.aspectRatio === '9:16' || parsed.aspectRatio === '16:9' || parsed.aspectRatio === '4:5') {
      saved.aspectRatio = parsed.aspectRatio
    }
    if (typeof parsed.captions === 'boolean') saved.captions = parsed.captions
    if (SERVER_CAPTION_STYLES.includes(parsed.captionStyle as ServerCaptionStyle)) {
      saved.captionStyle = parsed.captionStyle as ServerCaptionStyle
    }
    if (MAX_CLIPS_CHOICES.includes(parsed.maxClips as typeof MAX_CLIPS_CHOICES[number])) {
      saved.maxClips = parsed.maxClips as number
    }
    return saved
  } catch {
    return {}
  }
}

const SAVED_SETTINGS = readSavedSettings()

type Panel = 'upgrade' | 'profile' | null
type Language = 'english' | 'arabic'

type SelectedVideo = {
  name: string
  size: number
  url: string
  file: File
  duration: number
  width: number
  height: number
}
type TranscriptionView = {
  status: 'idle' | 'running' | 'done' | 'error'
  phase: UploadPhase
  message: string
  fraction?: number
  file?: string
  result: UploadTranscriptionResult | null
  error: string
}

const IDLE_VIEW: TranscriptionView = {
  status: 'idle', phase: 'device', message: '', result: null, error: '',
}

type HighlightView = {
  status: 'idle' | 'running' | 'done' | 'error'
  phase: HighlightPhase
  message: string
  fraction?: number
  result: HighlightDetectionResult | null
  error: string
}

const IDLE_HIGHLIGHTS: HighlightView = {
  status: 'idle', phase: 'audio', message: '', result: null, error: '',
}

const TRACKING_MODE_LABELS: Record<TrackingMode, string> = {
  auto: 'Auto (faces, then objects)',
  face: 'MediaPipe faces',
  object: 'YOLOS objects',
  none: 'Centre crop',
}

type ClipDraft = {
  id: string
  start: number
  end: number
  text: string
  score: number
  reasons: string[]
}

type FinalStudioSession = {
  key: string
  clipId: string
  blob: Blob
  url: string
  fileName: string
  cues: CaptionCue[]
  start: number
  end: number
  width: number
  height: number
}

/** Exact frame size of every exported ratio; the rendered clip is already this shape. */
const FINAL_RATIO_DIMENSIONS: Record<UploadAspectRatio, { width: number; height: number }> = {
  '9:16': { width: 1080, height: 1920 },
  '16:9': { width: 1920, height: 1080 },
  '4:5': { width: 1080, height: 1350 },
}

const RATIO_UI: Record<UploadAspectRatio, { label: string; hint: string }> = {
  '9:16': { label: 'Vertical', hint: 'Reels · TikTok · Shorts' },
  '16:9': { label: 'Landscape', hint: 'YouTube · Web' },
  '4:5': { label: 'Portrait', hint: 'Feed posts' },
}

const LENGTH_UI: Record<ClipLengthPreset, { label: string; hint: string }> = {
  short: { label: 'Short', hint: '15–30 seconds' },
  medium: { label: 'Medium', hint: '30–60 seconds' },
  long: { label: 'Long', hint: '60–90 seconds' },
}

const FRIENDLY_STEPS: Record<string, { title: string; detail: string }> = {
  uploading: { title: 'Uploading your video', detail: 'Keeping the original quality intact.' },
  queued: { title: 'You are in the queue', detail: 'We will begin the moment a render slot opens.' },
  downloading: { title: 'Fetching your video', detail: 'Bringing your link into the studio.' },
  cancelling: { title: 'Stopping this job', detail: 'The server is ending the current render.' },
  probe: { title: 'Getting your video ready', detail: 'Reading its length and framing.' },
  audio: { title: 'Listening closely', detail: 'Separating the audio so we can understand it.' },
  transcribe: { title: 'Understanding the conversation', detail: 'Finding the words that matter.' },
  speakers: { title: 'Listening to the voices', detail: 'Measuring emphasis and separating speakers.' },
  vision: { title: 'Watching for key moments', detail: 'Faces, motion and scene changes.' },
  highlights: { title: 'Choosing your best moments', detail: 'Finding the clips worth posting.' },
  render: { title: 'Creating your clips', detail: 'Rendering each one in your chosen format.' },
  package: { title: 'Almost there', detail: 'Preparing your clips for preview.' },
  done: { title: 'Your clips are ready', detail: 'Taking you to My Projects.' },
  cancelled: { title: 'This job was cancelled', detail: 'Nothing was charged and your video was not kept.' },
}

function isYouTubeLink(value: string) {
  try {
    const host = new URL(value.trim()).hostname.toLowerCase()
    return [
      'youtube.com',
      'www.youtube.com',
      'm.youtube.com',
      'youtu.be',
      'www.youtube-nocookie.com',
    ].includes(host)
  } catch {
    return false
  }
}

function friendlyFailure(raw?: string) {
  const text = (raw || '').toLowerCase()

  if (text.includes('queue is full') || text.includes('429')) {
    return 'The studio is busy right now. Please try again in a few minutes.'
  }
  if (text.includes('speech') || text.includes('transcript')) {
    return 'We could not find enough clear speech in this video. Try another video with spoken audio.'
  }
  if (text.includes('youtube') || text.includes('download')) {
    return 'We could not fetch that YouTube video. Check that the link is public and try again.'
  }
  if (text.includes('session') || text.includes('401') || text.includes('403')) {
    return 'Your session expired. Please sign in again.'
  }
  if (text.includes('larger') || text.includes('limit') || text.includes('413')) {
    return 'That video is too large for the studio. Try a file under 500 MB.'
  }
  if (text.includes('interrupted')) {
    return 'Your video was interrupted before it finished. Please try again.'
  }
  return 'We could not finish this video. Please try again with another file.'
}

function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/* Tilt the surface towards the cursor and move its highlight with it. */
function onPointerMove(event: ReactPointerEvent<HTMLElement>) {
  if (event.pointerType === 'touch') return
  const element = event.currentTarget
  const rect = element.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
  const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
  element.style.setProperty('--tilt-x', `${((0.5 - y) * MAX_TILT_DEGREES).toFixed(2)}deg`)
  element.style.setProperty('--tilt-y', `${((x - 0.5) * MAX_TILT_DEGREES).toFixed(2)}deg`)
  element.style.setProperty('--glow-x', `${(x * 100).toFixed(1)}%`)
  element.style.setProperty('--glow-y', `${(y * 100).toFixed(1)}%`)
}

function onPointerEnd(event: ReactPointerEvent<HTMLElement>) {
  for (const property of TILT_PROPERTIES) {
    event.currentTarget.style.removeProperty(property)
  }
}

const tiltHandlers = {
  onPointerMove,
  onPointerLeave: onPointerEnd,
  onPointerCancel: onPointerEnd,
}

export default function FirstStep() {
  // A provider callback lands on the static app with its result in the URL
  // fragment. Read it once during initialization, then clean the fragment up.
  const [oauthCallback] = useState(() => readOAuthCallback(window.location.hash))
  const [authToken, setAuthToken] = useState<string | null>(() => {
    if (oauthCallback.status === 'token') return oauthCallback.token
    return localStorage.getItem('clipanything_token')
  })
  const [authChecking, setAuthChecking] = useState(() => Boolean(localStorage.getItem('clipanything_token')))
  const [authNotice] = useState(oauthCallback.status === 'error' ? oauthCallback.message : '')
  const [account, setAccount] = useState<Account | null>(null)
  const [upgradeOpen, setUpgradeOpen] = useState(false)
  const [upgradeReason, setUpgradeReason] = useState('')
  const [downloadGate, setDownloadGate] = useState<{ items: Array<{ jobId: string; clipName: string }> } | null>(null)

  useEffect(() => {
    if (oauthCallback.status === 'none') return
    clearOAuthHash()
    if (oauthCallback.status === 'token') localStorage.setItem('clipanything_token', oauthCallback.token)
  }, [oauthCallback])

  useEffect(() => {
    if (!authToken) {
      // The sign-in screen handles the signed-out state; nothing to fetch.
      return
    }

    let active = true

    fetchAccount(authToken)
      .then(value => {
        if (active) setAccount(value)
      })
      .catch(reason => {
        if (!active) return
        const status = (reason as { status?: number }).status
        if (status === 401 || status === 403) {
          localStorage.removeItem('clipanything_token')
          setAuthToken(null)
          setAccount(null)
        }
        // Keep the session if the server is temporarily unreachable.
      })
      .finally(() => {
        if (active) setAuthChecking(false)
      })

    return () => { active = false }
  }, [authToken])

  const inputRef = useRef<HTMLInputElement>(null)
  const previewRef = useRef<HTMLVideoElement>(null)
  const objectUrlRef = useRef<string | null>(null)
  const transcriptionControllerRef = useRef<AbortController | null>(null)
  const highlightControllerRef = useRef<AbortController | null>(null)
  const onlineControllerRef = useRef<AbortController | null>(null)
  const clipControllerRef = useRef<AbortController | null>(null)
  const trackingControllerRef = useRef<AbortController | null>(null)
  const previewEndRef = useRef<number | null>(null)
  const exportUrlRef = useRef<string | null>(null)
  const finalStudioUrlRef = useRef<string | null>(null)
  const modalRef = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)
  const [selected, setSelected] = useState<SelectedVideo | null>(null)
  const [error, setError] = useState('')
  const [panel, setPanel] = useState<Panel>(null)
  const [language, setLanguage] = useState<Language>('english')
  const [device, setDevice] = useState<DevicePreference>('auto')
  const [model, setModel] = useState<WhisperModelId>(DEFAULT_WHISPER_MODEL_ID)
  const [clipLength, setClipLength] = useState<ClipLengthPreset>(SAVED_SETTINGS.clipLength ?? 'medium')
  const [aspectRatio, setAspectRatio] = useState<UploadAspectRatio>(SAVED_SETTINGS.aspectRatio ?? '9:16')
  const [trackingMode, setTrackingMode] = useState<TrackingMode>('auto')
  const [trackingPreview, setTrackingPreview] = useState<{
    clipId: string
    keyframes: CropKeyframe[]
    label: string
    width: number
    height: number
  } | null>(null)
  const [trackingStatus, setTrackingStatus] = useState('')
  const [trackingBusy, setTrackingBusy] = useState(false)
  const [view, setView] = useState<TranscriptionView>(IDLE_VIEW)
  const [highlightView, setHighlightView] = useState<HighlightView>(IDLE_HIGHLIGHTS)
  const [highlightClips, setHighlightClips] = useState<ClipDraft[]>([])
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null)
  const [clipBusyId, setClipBusyId] = useState<string | null>(null)
  const [clipProgress, setClipProgress] = useState<{ id: string; fraction: number; status: string; cancelled?: boolean; trackingLabel?: string; trackingSource?: 'face' | 'object' | 'none' } | null>(null)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [previewError, setPreviewError] = useState('')
  const [exportedClip, setExportedClip] = useState<{ clipId: string; url: string; fileName: string; size: number } | null>(null)
  const [finalStudio, setFinalStudio] = useState<FinalStudioSession | null>(null)
  const [onlineUrl, setOnlineUrl] = useState('')
  const [onlineBusy, setOnlineBusy] = useState(false)
  const [onlineStatus, setOnlineStatus] = useState('')
  const [onlineError, setOnlineError] = useState('')
  const [onlineSettings, setOnlineSettingsState] = useState(getOnlineSettings)
  const [serverJob, setServerJob] = useState<{ id: string; step: string; message: string; progress: number; download?: string; error?: string; results?: Array<{name:string; start:number; end:number; duration:number; text:string}> } | null>(null)
  const [serverBusy, setServerBusy] = useState(false)
  const [serverError, setServerError] = useState('')
  const [uploadFraction, setUploadFraction] = useState<number | null>(null)
  const [captions, setCaptions] = useState(SAVED_SETTINGS.captions ?? true)
  const [captionStyle, setCaptionStyle] = useState<ServerCaptionStyle>(
    SAVED_SETTINGS.captionStyle && SAVED_SETTINGS.captionStyle !== 'none'
      ? SAVED_SETTINGS.captionStyle
      : DEFAULT_CAPITE_STYLE,
  )
  const [maxClips, setMaxClips] = useState<number>(SAVED_SETTINGS.maxClips ?? 5)
  const [sourceMode, setSourceMode] = useState<'upload' | 'youtube'>('upload')
  const [showProjects, setShowProjects] = useState(false)
  const [linkError, setLinkError] = useState('')
  const [legacyMode] = useState(false)
  const [customResolver, setCustomResolver] = useState(() => {
    const endpoint = getOnlineSettings().resolverEndpoint
    return isAutomaticResolverEndpoint(endpoint) || isHfSpaceEndpoint(endpoint) ? '' : endpoint
  })

  // What the current plan may actually submit. A saved Pro choice is kept in
  // storage but is not sent (or shown as selected) after a downgrade.
  const plan = account?.plan ?? 'free'
  const effectiveMaxClips = isClipChoiceAllowed(plan, maxClips) ? maxClips : 5
  const effectiveCaptionStyle = isCaptionStyleAllowed(plan, captionStyle)
    ? captionStyle
    : DEFAULT_CAPITE_STYLE

  const releaseUrl = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current)
      objectUrlRef.current = null
    }
  }, [])

  const revokeExportUrl = useCallback(() => {
    if (exportUrlRef.current) {
      URL.revokeObjectURL(exportUrlRef.current)
      exportUrlRef.current = null
    }
  }, [])

  const revokeFinalStudioUrl = useCallback(() => {
    if (finalStudioUrlRef.current) {
      URL.revokeObjectURL(finalStudioUrlRef.current)
      finalStudioUrlRef.current = null
    }
  }, [])

  const closeFinalStudio = useCallback(() => {
    revokeFinalStudioUrl()
    setFinalStudio(null)
  }, [revokeFinalStudioUrl])

  useEffect(() => () => {
    transcriptionControllerRef.current?.abort()
    highlightControllerRef.current?.abort()
    onlineControllerRef.current?.abort()
    clipControllerRef.current?.abort()
    trackingControllerRef.current?.abort()
    releaseUrl()
    revokeExportUrl()
    revokeFinalStudioUrl()
  }, [releaseUrl, revokeExportUrl, revokeFinalStudioUrl])

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({
        clipLength,
        aspectRatio,
        captions,
        captionStyle,
        maxClips,
      } satisfies SavedSettings))
    } catch {
      // Storage can be disabled; the choices still apply to this session.
    }
  }, [clipLength, aspectRatio, captions, captionStyle, maxClips])

  // Saved choices from a previous Pro session must not survive a downgrade.
  // They are filtered at submit/display time instead of being overwritten in
  // storage, so an upgrade restores the person's earlier choice.

  useEffect(() => {
    if (!panel) return
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPanel(null)
        return
      }
      if (event.key !== 'Tab' || !modalRef.current) return
      const focusable = [...modalRef.current.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
        .filter(element => !element.hasAttribute('disabled'))
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    const focusTimer = window.setTimeout(() => modalRef.current?.querySelector<HTMLElement>('button')?.focus(), 0)
    return () => {
      window.clearTimeout(focusTimer)
      window.removeEventListener('keydown', onKeyDown)
      previousFocus?.focus()
    }
  }, [panel])

  const downloadServerResult = useCallback(async () => {
    if (!serverJob?.download || !authToken) return

    setServerError('')

    try {
      const response = await fetch(`${API_BASE}${serverJob.download}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      })

      if (response.status === 401 || response.status === 403) {
        localStorage.removeItem('clipanything_token')
        setAuthToken(null)
        throw new Error('Your session expired. Please sign in again.')
      }

      if (!response.ok) {
        throw new Error(`Download failed (${response.status})`)
      }

      const blob = await response.blob()
      const objectUrl = URL.createObjectURL(blob)
      const link = document.createElement('a')

      link.href = objectUrl
      link.download = 'clipanything-clips.zip'
      document.body.appendChild(link)
      link.click()
      link.remove()

      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
    } catch (reason) {
      setServerError(reason instanceof Error ? reason.message : 'Could not download the ZIP file.')
    }
  }, [serverJob, authToken])

  const requestServerDownload = useCallback(() => {
    if (!serverJob?.download || !authToken) return
    if ((account?.plan ?? 'free') === 'pro') {
      void downloadServerResult()
      return
    }
    const items = (serverJob.results ?? []).map(result => ({
      jobId: serverJob.id,
      clipName: result.name,
    }))
    setDownloadGate({ items })
  }, [account?.plan, authToken, downloadServerResult, serverJob])

  const startServerProcessing = useCallback(async () => {
    if (!selected || serverBusy || !authToken) return
    setServerBusy(true)
    setServerError('')
    setServerJob(null)
    setUploadFraction(null)
    const controller = new AbortController()
    transcriptionControllerRef.current?.abort()
    transcriptionControllerRef.current = controller
    try {
      const form = new FormData()
      form.append('file', selected.file, selected.name)
      // Language is chosen automatically so the simplified flow works for every speaker.
      form.append('language', 'auto')
      form.append('clip_length', clipLength)
      form.append('ratio', aspectRatio)
      form.append('captions', captions ? 'true' : 'false')
      form.append('caption_style', captions ? effectiveCaptionStyle : 'none')
      form.append('max_clips', String(effectiveMaxClips))
      const apiBase = API_BASE
      const created = await postFormWithProgress<{ id: string; status_url: string }>(
        `${apiBase}/api/jobs`,
        form,
        authToken,
        {
          signal: controller.signal,
          onProgress: progress => setUploadFraction(progress.fraction),
        },
      )
      setUploadFraction(null)
      setServerJob({ id: created.id, step: 'queued', message: 'Uploaded. Waiting for your server…', progress: 0 })
      const statusUrl = `${apiBase}${created.status_url}`
      while (!controller.signal.aborted) {
        await new Promise(resolve => window.setTimeout(resolve, 2000))
        const statusResponse = await fetch(statusUrl, {
          signal: controller.signal,
          headers: { Authorization: `Bearer ${authToken}` },
        })
        if (statusResponse.status === 401 || statusResponse.status === 403) {
          localStorage.removeItem('clipanything_token')
          setAuthToken(null)
          throw new Error('Your session expired. Please sign in again.')
        }
        if (!statusResponse.ok) throw new Error(`Could not read job status (${statusResponse.status})`)
        const status = await statusResponse.json() as { id:string; step:string; message:string; progress:number; download?:string; error?:string; results?:Array<{name:string;start:number;end:number;duration:number;text:string}> }
        setServerJob(status)
        if (status.step === 'done') break
        if (status.step === 'error') throw new Error(status.error || status.message || 'Server processing failed.')
        if (status.step === 'interrupted') throw new Error(status.message || 'The server restarted before this job finished.')
        if (status.step === 'cancelled') break
      }
    } catch (reason) {
      if (reason instanceof UploadError && (reason.status === 401 || reason.status === 403)) {
        localStorage.removeItem('clipanything_token')
        setAuthToken(null)
      }
      if (!controller.signal.aborted) setServerError(reason instanceof Error ? reason.message : 'Could not process this video on the server.')
    } finally {
      if (transcriptionControllerRef.current === controller) transcriptionControllerRef.current = null
      setServerBusy(false)
      setUploadFraction(null)
    }
  }, [selected, serverBusy, clipLength, aspectRatio, captions, effectiveCaptionStyle, effectiveMaxClips, authToken])

  const runTranscription = useCallback(async (
    file: File,
    spokenLanguage: Language,
    preference: DevicePreference,
    modelId: WhisperModelId,
  ) => {
    transcriptionControllerRef.current?.abort()
    const controller = new AbortController()
    transcriptionControllerRef.current = controller
    setView({ status: 'running', phase: 'device', message: 'Checking for a real WebGPU device…', fraction: 0.01, result: null, error: '' })
    try {
      const result = await transcribeUploadedVideo(file, {
        language: spokenLanguage,
        device: preference,
        modelId: WHISPER_MODELS[modelId].id,
        signal: controller.signal,
        onProgress: progress => setView(previous => previous.status === 'running'
          ? { ...previous, phase: progress.phase, message: progress.status, fraction: progress.fraction, file: progress.file }
          : previous),
      })
      // When the browser cannot decode the file, FFmpeg still measures its audio.
      // Use that real duration so highlight detection is not blocked by a missing preview.
      if (result.audioSeconds > 0) {
        setSelected(previous => previous && !previous.duration
          ? { ...previous, duration: result.audioSeconds }
          : previous)
      }
      setView({
        status: 'done',
        phase: 'done',
        message: result.transcription.timingSource === 'forced'
          ? 'Word-level timings were returned by Whisper.'
          : 'Whisper returned segment timings only.',
        fraction: 1,
        result,
        error: '',
      })
    } catch (reason) {
      if (controller.signal.aborted && transcriptionControllerRef.current !== controller) return
      const cancelled = isCancellation(reason)
      setView(previous => ({
        ...previous,
        status: cancelled ? 'idle' : 'error',
        message: cancelled ? 'Transcription cancelled.' : '',
        result: null,
        error: cancelled ? '' : reason instanceof Error ? reason.message : 'Transcription failed.',
      }))
    } finally {
      if (transcriptionControllerRef.current === controller) transcriptionControllerRef.current = null
    }
  }, [])

  const acceptFile = useCallback((file?: File, fromLink = false) => {
    if (!file) return
    if (!isVideoFile(file)) {
      setError('Please choose a video file.')
      return
    }
    if (file.size > MAX_FILE_BYTES) {
      setError('That video is larger than 500 MB. Please choose a smaller file.')
      return
    }
    transcriptionControllerRef.current?.abort()
    setServerJob(null)
    setServerError('')
    setServerBusy(false)
    highlightControllerRef.current?.abort()
    onlineControllerRef.current?.abort()
    clipControllerRef.current?.abort()
    onlineControllerRef.current = null
    clipControllerRef.current = null
    releaseUrl()
    revokeExportUrl()
    setExportedClip(null)
    const url = URL.createObjectURL(file)
    objectUrlRef.current = url
    setSelected({ name: file.name, size: file.size, url, file, duration: 0, width: 0, height: 0 })
    setPlaying(false)
    setMuted(false)
    setCurrentTime(0)
    setPreviewError('')
    setError('')
    if (!fromLink) {
      setOnlineStatus('')
      setOnlineError('')
    }
    setHighlightView(IDLE_HIGHLIGHTS)
    setHighlightClips([])
    setSelectedClipId(null)
    setClipBusyId(null)
    setClipProgress(null)
    previewEndRef.current = null
  }, [releaseUrl, revokeExportUrl])

  const patchOnlineSettings = useCallback((patch: Partial<OnlineVideoSettings>) => {
    setOnlineSettingsState(setOnlineSettings(patch))
  }, [])

  const importOnline = useCallback(async () => {
    const url = onlineUrl.trim()
    if (!url || onlineBusy) return

    let isYouTube = false
    try {
      const parsed = new URL(url)
      isYouTube = [
        'youtube.com',
        'www.youtube.com',
        'm.youtube.com',
        'youtu.be',
        'www.youtube-nocookie.com',
      ].includes(parsed.hostname.toLowerCase())
    } catch {
      isYouTube = false
    }

    onlineControllerRef.current?.abort()
    const controller = new AbortController()
    onlineControllerRef.current = controller
    setOnlineBusy(true)
    setOnlineError('')
    setOnlineStatus(isYouTube
      ? 'Sending the YouTube link to your processing server...'
      : 'Preparing online video import...')

    let serverSide = false

    try {
      if (isYouTube) {
        serverSide = true
        setServerBusy(true)
        setServerError('')
        setServerJob(null)

        const form = new FormData()
        form.append('url', url)
        // Language is chosen automatically so the simplified flow works for every speaker.
        form.append('language', 'auto')
        form.append('clip_length', clipLength)
        form.append('ratio', aspectRatio)
        form.append('captions', captions ? 'true' : 'false')
      form.append('caption_style', captions ? effectiveCaptionStyle : 'none')
      form.append('max_clips', String(effectiveMaxClips))

        const response = await fetch(`${API_BASE}/api/jobs/youtube`, {
          method: 'POST',
          body: form,
          signal: controller.signal,
          headers: { Authorization: `Bearer ${authToken}` },
        })

        if (response.status === 401 || response.status === 403) {
          localStorage.removeItem('clipanything_token')
          setAuthToken(null)
          throw new Error('Your session expired. Please sign in again.')
        }

        if (!response.ok) {
          const body = await response.text()
          let message = body
          try {
            const parsed = JSON.parse(body)
            message = parsed.detail || body
          } catch {
            // Keep the original response text.
          }
          throw new Error(message || `YouTube request failed (${response.status})`)
        }

        const created = await response.json() as { id: string; status_url: string }
        setOnlineUrl('')
        setServerJob({
          id: created.id,
          step: 'queued',
          message: 'YouTube link accepted. Waiting for your server...',
          progress: 0,
        })

        const statusUrl = `${API_BASE}${created.status_url}`

        while (!controller.signal.aborted) {
          await new Promise(resolve => window.setTimeout(resolve, 2000))

          if (controller.signal.aborted) break

          const statusResponse = await fetch(statusUrl, {
            signal: controller.signal,
            headers: { Authorization: `Bearer ${authToken}` },
          })

          if (statusResponse.status === 401 || statusResponse.status === 403) {
            localStorage.removeItem('clipanything_token')
            setAuthToken(null)
            throw new Error('Your session expired. Please sign in again.')
          }

          if (!statusResponse.ok) {
            throw new Error(`Could not read job status (${statusResponse.status})`)
          }

          const status = await statusResponse.json() as {
            id: string
            step: string
            message: string
            progress: number
            download?: string
            error?: string
            results?: Array<{name:string;start:number;end:number;duration:number;text:string}>
          }

          setServerJob(status)
          setOnlineStatus(status.message)

          if (status.step === 'done') {
            setOnlineStatus('YouTube video processed successfully on your processing server.')
            break
          }

          if (status.step === 'cancelled') break
          if (status.step === 'error' || status.step === 'interrupted') {
            throw new Error(status.error || status.message || 'YouTube processing failed.')
          }
        }
      } else {
        const result = await importOnlineVideo({
          url,
          settings: onlineSettings,
          signal: controller.signal,
          onStatus: message => setOnlineStatus(message),
        })

        if (controller.signal.aborted) return
        if (onlineControllerRef.current === controller) onlineControllerRef.current = null

        setOnlineUrl('')
        acceptFile(result.file, true)

        const origin = result.source === 'youtube' ? 'Online YouTube import' : 'Online video import'
        setOnlineStatus(`${origin}: ${result.file.name} · ${formatSize(result.file.size)}. Review it below, then press START.`)
      }
    } catch (reason) {
      if (controller.signal.aborted) {
        setOnlineStatus('Online import cancelled.')
        return
      }

      setOnlineError(reason instanceof Error ? reason.message : 'Could not import that video.')
      setOnlineStatus('')
    } finally {
      if (onlineControllerRef.current === controller) onlineControllerRef.current = null
      setOnlineBusy(false)
      if (serverSide) setServerBusy(false)
    }
  }, [acceptFile, onlineBusy, onlineSettings, onlineUrl, authToken, clipLength, aspectRatio, captions, effectiveCaptionStyle, effectiveMaxClips])

  const signOut = useCallback(async () => {
    const token = authToken

    transcriptionControllerRef.current?.abort()
    onlineControllerRef.current?.abort()

    try {
      if (token) {
        await fetch(`${API_BASE}/api/auth/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        })
      }
    } catch {
      // Local logout must still work if the server is unavailable.
    } finally {
      localStorage.removeItem('clipanything_token')
      setAuthToken(null)
      setAccount(null)
      setServerJob(null)
      setServerError('')
      setPanel(null)
      setShowProjects(false)
    }
  }, [authToken])

  const startNewVideo = useCallback(() => {
    setShowProjects(false)
    setServerJob(null)
    setServerError('')
    setOnlineError('')
    setOnlineStatus('')
    setSourceMode('upload')
    setLinkError('')
    setSelected(null)
    releaseUrl()
    setExportedClip(null)
  }, [releaseUrl])

  useEffect(() => {
    if (serverJob?.step !== 'done') return undefined

    const timer = window.setTimeout(() => {
      setShowProjects(true)
      setServerJob(null)
      setServerBusy(false)
      setOnlineBusy(false)
    }, 850)

    return () => window.clearTimeout(timer)
  }, [serverJob?.step])

  const processing = serverBusy || onlineBusy || Boolean(
    serverJob && !['done', 'error', 'interrupted', 'cancelled'].includes(serverJob.step),
  )
  const failed = Boolean(
    serverError || onlineError || serverJob?.step === 'error' || serverJob?.step === 'interrupted',
  )
  const activeStep = serverJob?.step || (processing ? 'uploading' : 'queued')
  const friendlyStep = FRIENDLY_STEPS[activeStep] || FRIENDLY_STEPS.queued
  const realProgress = Math.max(0, Math.min(100, Math.round((serverJob?.progress ?? uploadFraction ?? 0) * 100)))
  const indeterminateProgress = !serverJob && uploadFraction === null && (serverBusy || onlineBusy)
  const failureText = friendlyFailure(serverJob?.error || serverError || onlineError)
  const canStart = !processing && (sourceMode === 'youtube' ? onlineUrl.trim().length > 0 : Boolean(selected))

  const cancelProcessing = useCallback(() => {
    const jobId = serverJob?.id
    if (jobId && authToken) {
      // Ask the server to stop the worker (and its FFmpeg process) instead of
      // only hiding the progress in this tab.
      void fetch(`${API_BASE}/api/jobs/${jobId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      }).catch(() => undefined)
    }
    transcriptionControllerRef.current?.abort()
    onlineControllerRef.current?.abort()
    setServerBusy(false)
    setOnlineBusy(false)
    setServerJob(null)
    setServerError('')
    setOnlineError('')
  }, [authToken, serverJob?.id])

  const startProcessing = useCallback(() => {
    setLinkError('')

    if (sourceMode === 'youtube') {
      if (!isYouTubeLink(onlineUrl)) {
        setLinkError('Paste a public YouTube link to continue.')
        return
      }
      void importOnline()
      return
    }

    if (!selected) {
      inputRef.current?.click()
      return
    }

    void startServerProcessing()
  }, [importOnline, onlineUrl, selected, sourceMode, startServerProcessing])

  const openPicker = () => inputRef.current?.click()

  // The upload box is clickable, but controls inside the inline AI area must
  // never bubble into it and open the file picker a second time.
  const onCardClick = (event: ReactMouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest('button, input, select, a, summary, details, video, audio, [data-no-picker]')) return
    openPicker()
  }
  const onCardKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      openPicker()
    }
  }

  const onInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    acceptFile(event.target.files?.[0])
    event.target.value = ''
  }

  const onDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault()
    setDragging(false)
    acceptFile(event.dataTransfer.files[0])
  }

  const onThumbMetadata = (event: SyntheticEvent<HTMLVideoElement>) => {
    const video = event.currentTarget
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0
    const width = video.videoWidth || 0
    const height = video.videoHeight || 0
    if (!duration && !width) return
    setSelected(previous => previous
      ? {
          ...previous,
          duration: duration || previous.duration,
          width: width || previous.width,
          height: height || previous.height,
        }
      : previous)
  }

  const togglePlayback = async () => {
    const video = previewRef.current
    if (!video) return
    if (video.paused || video.ended) {
      try {
        await video.play()
        setPreviewError('')
      } catch {
        setPreviewError('Playback was blocked. Use the controls on the video itself to start it.')
      }
    } else {
      video.pause()
    }
  }

  const toggleMute = () => {
    const video = previewRef.current
    if (!video) return
    video.muted = !video.muted
    setMuted(video.muted)
  }

  const seekPreview = (event: ChangeEvent<HTMLInputElement>) => {
    const time = clampPreviewTime(Number(event.target.value), selected?.duration ?? 0)
    const video = previewRef.current
    if (video) video.currentTime = time
    setCurrentTime(time)
  }

  const downloadTranscript = () => {
    const result = view.result
    if (!result) return
    const lines = result.transcription.chunks.map((chunk, index) => {
      const time = chunk.timestamp ? `${formatPreviewTime(chunk.timestamp[0])}–${formatPreviewTime(chunk.timestamp[1])}` : 'time unknown'
      return `[${time}] ${index + 1}. ${chunk.text.trim()}`
    })
    const text = [
      `ClipAnything transcript — ${selected?.name ?? 'video'}`,
      `Model: ${result.transcription.model || result.modelId}`,
      `Backend: ${result.backendLabel}`,
      '',
      ...lines,
    ].join('\n')
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${(selected?.name ?? 'transcript').replace(/\.[^.]+$/, '')}-transcript.txt`
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const runHighlightDetection = useCallback(async () => {
    if (!selected || view.status !== 'done' || !view.result) return
    highlightControllerRef.current?.abort()
    const controller = new AbortController()
    highlightControllerRef.current = controller
    setHighlightView({ status: 'running', phase: 'audio', message: 'Starting highlight detection…', fraction: 0.01, result: null, error: '' })
    setHighlightClips([])
    setSelectedClipId(null)
    previewEndRef.current = null
    try {
      const result = await detectHighlightsForUpload({
        file: selected.file,
        duration: selected.duration || view.result.audioSeconds,
        chunks: view.result.transcription.chunks,
        clipLength,
        signal: controller.signal,
        onProgress: progress => setHighlightView(previous => previous.status === 'running'
          ? { ...previous, phase: progress.phase, message: progress.status, fraction: progress.fraction }
          : previous),
      })
      const clips = result.highlights.map(highlight => ({
        id: highlight.id,
        start: highlight.start,
        end: highlight.end,
        text: highlight.text,
        score: highlight.score,
        reasons: highlight.reasons,
      }))
      setHighlightClips(clips)
      setHighlightView({
        status: 'done',
        phase: 'done',
        message: clips.length ? `Found ${clips.length} important clips.` : 'No strong highlight moments were found.',
        fraction: 1,
        result,
        error: '',
      })
    } catch (reason) {
      if (controller.signal.aborted && highlightControllerRef.current !== controller) return
      const cancelled = isHighlightCancellation(reason)
      setHighlightView({
        status: cancelled ? 'idle' : 'error',
        phase: 'audio',
        message: cancelled ? 'Highlight detection cancelled.' : '',
        fraction: undefined,
        result: null,
        error: cancelled ? '' : reason instanceof Error ? reason.message : 'Highlight detection failed.',
      })
    } finally {
      if (highlightControllerRef.current === controller) highlightControllerRef.current = null
    }
  }, [clipLength, selected, view.result, view.status])

  const stopClipPreview = useCallback(() => {
    previewEndRef.current = null
    const video = previewRef.current
    if (video && !video.paused) video.pause()
  }, [])

  const previewClip = useCallback(async (clip: ClipDraft) => {
    const video = previewRef.current
    if (!video) return
    const start = clampPreviewTime(clip.start, selected?.duration ?? 0)
    const end = clampPreviewTime(clip.end, selected?.duration ?? 0)
    if (end <= start) return
    setSelectedClipId(clip.id)
    previewEndRef.current = end
    video.currentTime = start
    setCurrentTime(start)
    try {
      await video.play()
      setPreviewError('')
    } catch {
      setPreviewError('Playback was blocked. Use the controls on the video itself to start it.')
    }
  }, [selected?.duration])

  const showTrackingPreview = useCallback(async (clip: ClipDraft) => {
    if (!selected) return
    trackingControllerRef.current?.abort()
    const controller = new AbortController()
    trackingControllerRef.current = controller
    setTrackingBusy(true)
    setTrackingPreview(null)
    setTrackingStatus('Loading subject detection…')
    try {
      const faces = trackingMode !== 'object'
        ? await getCachedFaceAnalysis(selected.file, message => setTrackingStatus(message), controller.signal)
        : null
      if (controller.signal.aborted) return
      const objects = trackingMode !== 'none' && (trackingMode === 'object' || !hasSubjectTrack(faces, null, clip.start, clip.end, 'face'))
        ? await getCachedObjectAnalysis(selected.file, message => setTrackingStatus(message), controller.signal)
        : null
      if (controller.signal.aborted) return
      const plan = planSubjectCropPath({
        start: clip.start,
        end: clip.end,
        sourceWidth: selected.width || 1920,
        sourceHeight: selected.height || 1080,
        aspectRatio,
        faces,
        objects,
        mode: trackingMode,
      })
      if (!plan.keyframes.length) {
        setTrackingStatus('No subject was detected — this clip would use a centred crop.')
        return
      }
      setTrackingPreview({
        clipId: clip.id,
        keyframes: plan.keyframes,
        label: plan.label,
        width: selected.width || 1920,
        height: selected.height || 1080,
      })
      setTrackingStatus('')
      void previewClip(clip)
    } catch (reason) {
      if (!controller.signal.aborted) {
        setTrackingStatus(reason instanceof Error ? reason.message : 'Subject detection could not finish.')
      }
    } finally {
      if (trackingControllerRef.current === controller) {
        trackingControllerRef.current = null
        setTrackingBusy(false)
      }
    }
  }, [aspectRatio, previewClip, selected, trackingMode])

  const updateClipDraft = useCallback((id: string, patch: Partial<Pick<ClipDraft, 'start' | 'end'>>) => {
    setHighlightClips(previous => previous.map(clip => {
      if (clip.id !== id) return clip
      const duration = selected?.duration ?? Number.POSITIVE_INFINITY
      const start = clampPreviewTime(patch.start ?? clip.start, duration)
      const end = clampPreviewTime(patch.end ?? clip.end, duration)
      return { ...clip, start: Math.min(start, end), end: Math.max(start, end) }
    }))
  }, [selected?.duration])

  const downloadClip = useCallback(async (clip: ClipDraft) => {
    if (!selected) return
    const start = Math.max(0, Math.min(clip.start, selected.duration || clip.start))
    const end = Math.max(start + 0.1, Math.min(clip.end, selected.duration || clip.end))
    clipControllerRef.current?.abort()
    const controller = new AbortController()
    clipControllerRef.current = controller
    setClipBusyId(clip.id)
    setClipProgress({ id: clip.id, fraction: 0, status: 'Preparing your clip…' })
    try {
      const base = (selected.name.replace(/\.[^.]+$/, '') || 'clip').slice(0, 40)
      const fileName = `${base}-${Math.round(start)}s-${Math.round(end)}s-${aspectRatio.replace(':', 'x')}.mp4`
      const blob = await downloadClipSegment({
        file: selected.file,
        start,
        end,
        aspectRatio,
        videoWidth: selected.width,
        videoHeight: selected.height,
        trackingMode,
        fileName,
        retainBlob: true,
        // The final captioned MP4 is downloaded by the automatic caption editor.
        autoDownload: false,
        signal: controller.signal,
        onProgress: progress => {
          if (clipControllerRef.current === controller) {
            setClipProgress({
              id: clip.id, fraction: progress.fraction, status: progress.status,
              trackingLabel: progress.trackingLabel, trackingSource: progress.trackingSource,
            })
          }
        },
      })
      if (clipControllerRef.current === controller && blob) {
        revokeExportUrl()
        const url = URL.createObjectURL(blob)
        exportUrlRef.current = url
        setExportedClip({ clipId: clip.id, url, fileName, size: blob.size })

        // Open the caption editor immediately: the actual rendered clip is the
        // source, so styling never re-crops or re-renders the original.
        const transcript = view.status === 'done' && view.result ? view.result.transcription : null
        const fullCues = transcript
          ? generateCaptions(transcript.chunks.map(segment => ({
              text: segment.text,
              timestamp: segment.timestamp,
              words: segment.words,
              timingSource: segment.words?.length ? 'forced' as const : 'segment' as const,
            })), { maxWords: 5, maxCharacters: 42 })
          : []
        const dimensions = FINAL_RATIO_DIMENSIONS[aspectRatio]
        revokeFinalStudioUrl()
        const finalUrl = URL.createObjectURL(blob)
        finalStudioUrlRef.current = finalUrl
        setFinalStudio({
          key: `${clip.id}-${start.toFixed(3)}-${end.toFixed(3)}-${aspectRatio}`,
          clipId: clip.id,
          blob,
          url: finalUrl,
          fileName,
          cues: fullCues,
          start,
          end,
          width: dimensions.width,
          height: dimensions.height,
        })
      }
      setPreviewError('')
    } catch (reason) {
      if (clipControllerRef.current !== controller) return
      if (isHighlightCancellation(reason) || controller.signal.aborted) {
        setClipProgress({ id: clip.id, fraction: 0, status: 'Export cancelled. Nothing was downloaded.', cancelled: true })
      } else {
        setClipProgress(null)
        setPreviewError(reason instanceof Error ? reason.message : 'Could not download this clip.')
      }
    } finally {
      if (clipControllerRef.current === controller) clipControllerRef.current = null
      setClipBusyId(current => current === clip.id ? null : current)
    }
  }, [aspectRatio, revokeExportUrl, revokeFinalStudioUrl, selected, trackingMode, view.result, view.status])

  const backendLabel = view.result?.backend === 'webgpu' ? 'WebGPU' : view.result ? 'WASM / CPU' : 'Detecting…'
  const words = view.result?.transcription.chunks.length ?? 0
  const hasVideo = Boolean(selected && (selected.duration || view.result?.audioSeconds))

  const onlineImport = (
    <form
      className="youtube-import"
      data-no-picker
      onClick={event => event.stopPropagation()}
      onSubmit={event => { event.preventDefault(); void importOnline() }}
    >
      <label className="youtube-import__label" htmlFor="online-video-link">Or paste a YouTube link or direct video link</label>
      <div className="youtube-import__row">
        <input
          id="online-video-link"
          type="url"
          inputMode="url"
          autoComplete="url"
          placeholder="YouTube URL or direct .mp4 / .webm link"
          value={onlineUrl}
          onChange={event => setOnlineUrl(event.target.value)}
          disabled={onlineBusy}
        />
        <button
          type="submit"
          className="glass-btn glass-btn--small glass-btn--primary"
          disabled={onlineBusy || !onlineUrl.trim()}
        >
          {onlineBusy ? 'Fetching…' : 'Get video'}
        </button>
        {onlineBusy && (
          <button type="button" className="glass-btn glass-btn--small" onClick={() => onlineControllerRef.current?.abort()}>
            Cancel
          </button>
        )}
      </div>
      {onlineBusy && <div className="youtube-import__busy" aria-hidden="true"><span /></div>}
      <details className="youtube-import__details">
        <summary>How online import works</summary>
        <p>
          Nothing needs to be installed. Direct MP4/WebM links are downloaded by your browser.
          Automatic YouTube import tries public resolvers that need no browser check; the live list is
          refreshed from cobalt.directory. If every resolver fails — for example with “video too long” —
          it falls back to the Hugging Face Space you suggested. You can also choose that Space directly
          below. Its own download errors are shown honestly, never replaced with a fake video.
        </p>
        <p>YouTube links are sent directly to your processing server for downloading and processing. Direct MP4/WebM links continue using the existing browser import. Only submit public videos you own or are authorized to process.</p>
        <label className="youtube-import__field">
          <span>YouTube route</span>
          <select
            value={isHfSpaceEndpoint(onlineSettings.resolverEndpoint)
              ? 'space'
              : isAutomaticResolverEndpoint(onlineSettings.resolverEndpoint) ? 'auto' : 'custom'}
            onChange={event => {
              const route = event.target.value
              if (route === 'space') patchOnlineSettings({ resolverEndpoint: HF_SPACE_ENDPOINT })
              else if (route === 'auto') patchOnlineSettings({ resolverEndpoint: DEFAULT_RESOLVER_ENDPOINT })
              else patchOnlineSettings({ resolverEndpoint: customResolver })
            }}
          >
            <option value="auto">Automatic — public resolvers, then the Space</option>
            <option value="space">Hugging Face Space (devmiles)</option>
            <option value="custom">My own Cobalt resolver</option>
          </select>
        </label>
        {!isAutomaticResolverEndpoint(onlineSettings.resolverEndpoint) && !isHfSpaceEndpoint(onlineSettings.resolverEndpoint) && (
          <label className="youtube-import__field">
            <span>Online resolver address</span>
            <input
              type="text"
              placeholder="https://your-resolver.example/api?url={url}"
              value={onlineSettings.resolverEndpoint}
              onChange={event => {
                setCustomResolver(event.target.value)
                patchOnlineSettings({ resolverEndpoint: event.target.value })
              }}
            />
          </label>
        )}
        <label className="youtube-import__field">
          <span>Resolver API key (optional)</span>
          <input
            type="text"
            value={onlineSettings.apiKey}
            onChange={event => patchOnlineSettings({ apiKey: event.target.value })}
          />
        </label>
        <label className="youtube-import__field">
          <span>CORS proxy for direct links (optional)</span>
          <input
            type="url"
            value={onlineSettings.proxyEndpoint}
            onChange={event => patchOnlineSettings({ proxyEndpoint: event.target.value })}
          />
        </label>
      </details>
      {onlineStatus && <p className="youtube-import__status" role="status" aria-live="polite">{onlineStatus}</p>}
      {!selected && serverJob && (
        <div className="ai-progress" role="status" aria-live="polite">
          <div className="ai-progress__meta">
            <span>{serverJob.message}</span>
            <span>{Math.round(serverJob.progress * 100)}%</span>
          </div>
          <div className="ai-progress__track">
            <div style={{ width: `${serverJob.progress * 100}%` }} />
          </div>
          <p className="ai-hint">Stage: {serverJob.step}</p>
          {serverJob.step === 'done' && serverJob.download && (
            <div className="ai-result">
              <strong>Processing complete</strong>
              <p className="ai-hint">{serverJob.results?.length ?? 0} clips rendered on your server.</p>
              <button type="button" className="glass-btn glass-btn--primary" onClick={requestServerDownload}>
                Download all clips (.zip)
              </button>
            </div>
          )}
        </div>
      )}
      {onlineError && <p className="youtube-import__error" role="alert">{onlineError}</p>}
    </form>
  )

  if (authChecking) {
    return <div className="auth-screen"><p>Checking your session…</p></div>
  }

  if (!authToken) {
    return <AuthScreen onAuthenticated={setAuthToken} initialError={authNotice} />
  }

  if (showProjects) {
    return (
      <MyProjects
        token={authToken}
        account={account}
        onAccountChange={setAccount}
        onStartNew={startNewVideo}
        onSignOut={() => { void signOut() }}
      />
    )
  }

  if (!legacyMode) {
    return (
      <div className="first-step-app studio-shell">
        <header className="studio-topbar">
          <div className="studio-topbar__side">
            <button
              type="button"
              className="glass-btn studio-nav"
              onClick={() => setShowProjects(true)}
              {...tiltHandlers}
            >
              My Projects
            </button>
          </div>

          <img className="brand studio-brand" src="/brand.png" alt="ClipAnything" />

          <div className="studio-topbar__side studio-topbar__side--right">
            <span className={`plan-pill plan-pill--${plan}`}>
              {plan === 'pro' ? 'PRO' : 'FREE'}
            </span>
            <button
              type="button"
              className="glass-btn studio-nav"
              onClick={() => { setUpgradeReason(''); setUpgradeOpen(true) }}
              aria-haspopup="dialog"
              {...tiltHandlers}
            >
              {plan === 'pro' ? 'Manage plan' : 'Upgrade'}
            </button>
            <button
              type="button"
              className="glass-btn studio-nav"
              onClick={() => setPanel('profile')}
              aria-haspopup="dialog"
              {...tiltHandlers}
            >
              Profile
            </button>
            <button
              type="button"
              className="glass-btn studio-nav"
              onClick={() => { void signOut() }}
              {...tiltHandlers}
            >
              Sign out
            </button>
          </div>
        </header>

        <main className="studio-main">
          {processing || failed ? (
            <section className={`process-card${failed ? ' is-error' : ''}`} aria-live="polite">
              {failed ? (
                <>
                  <div className="process-orb process-orb--error" aria-hidden="true">
                    <span />
                  </div>
                  <span className="studio-eyebrow">SOMETHING WENT WRONG</span>
                  <h1>{failureText}</h1>
                  <p>Your video was not lost. Choose another file or try this one again.</p>
                  <div className="process-actions">
                    <button type="button" className="glass-btn" onClick={startNewVideo}>
                      Choose another video
                    </button>
                    <button type="button" className="glass-btn glass-btn--primary" onClick={startProcessing}>
                      Try again
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="process-orb" aria-hidden="true"><span /></div>
                  <span className="studio-eyebrow">CREATING YOUR CLIPS</span>
                  <h1>{friendlyStep.title}</h1>
                  <p>{friendlyStep.detail}</p>

                  <div className="process-progress">
                    <div className={`process-progress__bar${indeterminateProgress ? ' is-indeterminate' : ''}`}>
                      <span style={indeterminateProgress ? undefined : { width: `${realProgress}%` }} />
                    </div>
                    <div className="process-progress__meta">
                      <span>{indeterminateProgress ? 'Getting started' : `${realProgress}%`}</span>
                      <span>You can leave this tab open</span>
                    </div>
                  </div>

                  <button type="button" className="studio-quiet-button" onClick={cancelProcessing}>
                    Cancel
                  </button>
                </>
              )}
            </section>
          ) : (
            <section className="studio-card">
              <div className="studio-intro">
                <span className="studio-eyebrow">THE CLIPANYTHING STUDIO</span>
                <h1>Long video in.<br /><em>Scroll-stopping clips out.</em></h1>
                <p>
                  Drop a video or paste a YouTube link. Choose a format, and we will find the moments
                  worth posting — captions included.
                </p>
              </div>

              <div className="source-switch" role="tablist" aria-label="Video source">
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceMode === 'upload'}
                  className={sourceMode === 'upload' ? 'is-active' : ''}
                  onClick={() => { setSourceMode('upload'); setLinkError('') }}
                >
                  Upload video
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceMode === 'youtube'}
                  className={sourceMode === 'youtube' ? 'is-active' : ''}
                  onClick={() => { setSourceMode('youtube'); setLinkError('') }}
                >
                  YouTube link
                </button>
              </div>

              {sourceMode === 'upload' ? (
                selected ? (
                  <div className="source-preview">
                    <video
                      ref={previewRef}
                      className="source-preview__video"
                      src={selected.url}
                      controls
                      playsInline
                      preload="metadata"
                      aria-label={`Preview of ${selected.name}`}
                      onLoadedMetadata={onThumbMetadata}
                    />
                    <div className="source-preview__meta">
                      <div>
                        <strong title={selected.name}>{selected.name}</strong>
                        <span>{formatSize(selected.size)}</span>
                      </div>
                      <button type="button" className="glass-btn glass-btn--small" onClick={openPicker}>
                        Replace
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    className={`dropzone${dragging ? ' is-dragging' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-label="Choose a video to upload"
                    onClick={onCardClick}
                    onKeyDown={onCardKeyDown}
                    onDragEnter={event => { event.preventDefault(); setDragging(true) }}
                    onDragOver={event => { event.preventDefault(); setDragging(true) }}
                    onDragLeave={event => { event.preventDefault(); setDragging(false) }}
                    onDrop={onDrop}
                    {...tiltHandlers}
                  >
                    <span className="dropzone__icon" aria-hidden="true">
                      <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M24 32V10" />
                        <path d="M14 20l10-10 10 10" />
                        <path d="M8 31v5a4 4 0 0 0 4 4h24a4 4 0 0 0 4-4v-5" />
                      </svg>
                    </span>
                    <h2>Drop your video here</h2>
                    <p>or click to choose a file</p>
                    <small>MP4 · MOV · WebM · up to 500 MB</small>
                  </div>
                )
              ) : (
                <div className="link-source">
                  <label htmlFor="studio-youtube-url">YouTube link</label>
                  <input
                    id="studio-youtube-url"
                    type="url"
                    inputMode="url"
                    autoComplete="url"
                    placeholder="https://www.youtube.com/watch?v=…"
                    value={onlineUrl}
                    onChange={event => { setOnlineUrl(event.target.value); setLinkError('') }}
                    disabled={processing}
                  />
                  <p>Paste a public video you own or are allowed to process.</p>
                </div>
              )}

              <div className="studio-options">
                <fieldset className="studio-option">
                  <legend>Format</legend>
                  <div className="segmented">
                    {UPLOAD_ASPECT_RATIOS.map(ratioKey => (
                      <button
                        key={ratioKey}
                        type="button"
                        className={`segmented__item${aspectRatio === ratioKey ? ' is-active' : ''}`}
                        aria-pressed={aspectRatio === ratioKey}
                        onClick={() => setAspectRatio(ratioKey)}
                      >
                        <span className={`ratio-glyph ratio-glyph--${ratioKey.replace(':', '-')}`} aria-hidden="true" />
                        <strong>{RATIO_UI[ratioKey].label}</strong>
                        <small>{RATIO_UI[ratioKey].hint}</small>
                      </button>
                    ))}
                  </div>
                </fieldset>

                <fieldset className="studio-option">
                  <legend>Clip length</legend>
                  <div className="segmented">
                    {(Object.keys(LENGTH_UI) as ClipLengthPreset[]).map(lengthKey => (
                      <button
                        key={lengthKey}
                        type="button"
                        className={`segmented__item${clipLength === lengthKey ? ' is-active' : ''}`}
                        aria-pressed={clipLength === lengthKey}
                        onClick={() => setClipLength(lengthKey)}
                      >
                        <strong>{LENGTH_UI[lengthKey].label}</strong>
                        <small>{LENGTH_UI[lengthKey].hint}</small>
                      </button>
                    ))}
                  </div>
                </fieldset>

                <fieldset className="studio-option studio-option--count">
                  <legend>Number of clips</legend>
                  <div className="segmented">
                    {ALL_CLIP_CHOICES.map(count => {
                      const locked = !isClipChoiceAllowed(plan, count)
                      return (
                        <button
                          key={count}
                          type="button"
                          className={`segmented__item${effectiveMaxClips === count ? ' is-active' : ''}${locked ? ' is-locked' : ''}`}
                          aria-pressed={effectiveMaxClips === count}
                          aria-disabled={locked || undefined}
                          onClick={() => {
                            if (locked) {
                              setUpgradeReason(`The Free plan includes 3 or 5 clips. Pro unlocks ${count}.`)
                              setUpgradeOpen(true)
                              return
                            }
                            setMaxClips(count)
                          }}
                        >
                          <strong>{count}</strong>
                          <small>{locked ? 'Pro' : 'clips'}</small>
                          {locked && <span className="segmented__lock" aria-hidden="true">🔒</span>}
                        </button>
                      )
                    })}
                  </div>
                </fieldset>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={captions}
                className={`caption-switch${captions ? ' is-on' : ''}`}
                onClick={() => setCaptions(value => !value)}
              >
                <span className="caption-switch__icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="5" width="18" height="14" rx="4" />
                    <path d="M8 12h3M13 12h3" />
                  </svg>
                </span>
                <span className="caption-switch__copy">
                  <strong>Captions</strong>
                  <small>{captions ? 'Subtitles are burned into your clips' : 'Clips are delivered without subtitles'}</small>
                </span>
                <span className="caption-switch__track" aria-hidden="true"><span /></span>
              </button>

              {captions && (
                <CapiteStyleGallery
                  value={effectiveCaptionStyle}
                  onChange={next => setCaptionStyle(next as ServerCaptionStyle)}
                  compact
                  className="caption-style-gallery"
                  allowedStyleIds={plan === 'pro' ? undefined : [...FREE_CAPTION_STYLE_IDS]}
                  onLockedStyle={() => {
                    setUpgradeReason('This caption style is included with Pro. Free includes Hormozi, Creator Pop and TikTok Hype.')
                    setUpgradeOpen(true)
                  }}
                />
              )}

              {(error || linkError) && (
                <p className="studio-error" role="alert">{error || linkError}</p>
              )}

              <button
                type="button"
                className="start-button"
                disabled={!canStart}
                onClick={startProcessing}
                {...tiltHandlers}
              >
                <span className="start-button__label">START</span>
                <span className="start-button__sub">
                  {sourceMode === 'youtube'
                    ? 'Create clips from this link'
                    : selected ? 'Create my clips' : 'Choose a video to begin'}
                </span>
              </button>
            </section>
          )}
        </main>

        <SiteFooter compact />

        <input ref={inputRef} className="visually-hidden" type="file" accept="video/*" onChange={onInputChange} aria-label="Video file" />

        {panel === 'profile' && (
          <div className="modal-backdrop" onClick={() => setPanel(null)}>
            <div
              className="modal-card account-card"
              role="dialog"
              aria-modal="true"
              aria-labelledby="panel-title"
              onClick={event => event.stopPropagation()}
            >
              <h2 id="panel-title">Profile</h2>
              <div className="account-card__rows">
                <div><span>Email</span><strong>{account?.email || 'Signed in'}</strong></div>
                <div>
                  <span>Plan</span>
                  <strong className={`plan-pill plan-pill--${plan}`}>{plan === 'pro' ? 'Pro' : 'Free'}</strong>
                </div>
                {account?.currentPeriodEnd ? (
                  <div>
                    <span>{account.cancelAtPeriodEnd ? 'Access ends' : 'Renews'}</span>
                    <strong>{formatPlanDate(account.currentPeriodEnd)}</strong>
                  </div>
                ) : null}
                <div><span>Subscription</span><strong>{account?.subscriptionStatus || 'none'}</strong></div>
              </div>
              <div className="account-card__actions">
                <button
                  type="button"
                  className="glass-btn glass-btn--primary"
                  onClick={() => {
                    setPanel(null)
                    setUpgradeReason('')
                    setUpgradeOpen(true)
                  }}
                >
                  {plan === 'pro' ? 'Manage subscription' : 'Upgrade to Pro'}
                </button>
                <button type="button" className="glass-btn" onClick={() => setPanel(null)}>Close</button>
              </div>
            </div>
          </div>
        )}

        <UpgradeDialog
          key={upgradeOpen ? 'upgrade-open' : 'upgrade-closed'}
          open={upgradeOpen}
          token={authToken}
          account={account}
          reason={upgradeReason}
          onClose={() => setUpgradeOpen(false)}
          onAccountChange={setAccount}
        />

        {downloadGate && (
          <DownloadGate
            token={authToken}
            items={downloadGate.items}
            onGranted={() => {
              setDownloadGate(null)
              void downloadServerResult()
            }}
            onClose={() => setDownloadGate(null)}
            onUpgrade={() => {
              setDownloadGate(null)
              setUpgradeReason('Pro downloads never show ads.')
              setUpgradeOpen(true)
            }}
          />
        )}
      </div>
    )
  }

  return (
    <div className="first-step-app">
      <header className="topbar">
        <div className="topbar__side topbar__side--left">
          <button
            type="button"
            className="glass-btn glass-btn--upgrade"
            onClick={() => setPanel('upgrade')}
            {...tiltHandlers}
          >
            <span className="glass-btn__spark" aria-hidden="true">✦</span>
            Upgrade
          </button>
        </div>

        <img className="brand" src="/brand.png" alt="Brand logo" />

        <div className="topbar__side topbar__side--right">
          <button
            type="button"
            className="glass-btn glass-btn--profile"
            onClick={() => setPanel('profile')}
            {...tiltHandlers}
          >
            <span className="glass-btn__avatar" aria-hidden="true">◉</span>
            Profile
          </button>
          <button
  type="button"
  className="glass-btn"
  onClick={async () => {
    const token = authToken

    transcriptionControllerRef.current?.abort()

    try {
      if (token) {
        await fetch(`${API_BASE}/api/auth/logout`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
          },
        })
      }
    } catch {
      // Local logout must still work if the server is unavailable.
    } finally {
      localStorage.removeItem('clipanything_token')
      setAuthToken(null)
      setServerJob(null)
      setServerError('')
      setPanel(null)
    }
  }}
>
  Sign out
</button>
        </div>
      </header>

      <main className="stage">
        <section
          className={`upload-card${dragging ? ' is-dragging' : ''}${selected ? ' has-file' : ''}`}
          role="group"
          aria-label="Choose a video to upload"
          tabIndex={0}
          onClick={onCardClick}
          onKeyDown={onCardKeyDown}
          {...tiltHandlers}
          onDragEnter={event => { event.preventDefault(); setDragging(true) }}
          onDragOver={event => { event.preventDefault(); setDragging(true) }}
          onDragLeave={event => { event.preventDefault(); setDragging(false) }}
          onDrop={onDrop}
        >
          <div className="upload-card__inner">
            {!selected ? (
              <div className="upload-card__empty">
                <div className="upload-icon" aria-hidden="true">
                  <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M24 32V10" />
                    <path d="M14 20l10-10 10 10" />
                    <path d="M8 31v5a4 4 0 0 0 4 4h24a4 4 0 0 0 4-4v-5" />
                  </svg>
                </div>
                <h1>Drop your video here</h1>
                <p>or click to choose a file from your device</p>
                <span className="upload-hint">MP4 · MOV · WebM · up to 500 MB</span>
              </div>
            ) : (
              <div className="upload-card__filled">
                <div className="video-preview" onClick={event => event.stopPropagation()}>
                  <video
                    ref={previewRef}
                    className="upload-thumb"
                    src={selected.url}
                    controls
                    playsInline
                    preload="metadata"
                    aria-label={`Preview of ${selected.name}`}
                    onLoadedMetadata={onThumbMetadata}
                    onTimeUpdate={event => {
                      const time = event.currentTarget.currentTime
                      setCurrentTime(time)
                      const end = previewEndRef.current
                      if (end !== null && time >= end) {
                        event.currentTarget.pause()
                        event.currentTarget.currentTime = end
                        previewEndRef.current = null
                      }
                    }}
                    onSeeked={event => setCurrentTime(event.currentTarget.currentTime)}
                    onPlay={() => setPlaying(true)}
                    onPause={() => { setPlaying(false); previewEndRef.current = null }}
                    onEnded={() => { setPlaying(false); previewEndRef.current = null }}
                    onVolumeChange={event => setMuted(event.currentTarget.muted)}
                    onError={() => setPreviewError('This browser cannot play this video here. Transcription can still continue.')}
                  />
                  <div className="preview-controls" aria-label="Video preview controls">
                    <button type="button" className="glass-btn glass-btn--small" onClick={() => void togglePlayback()}>
                      {playing ? '❚❚ Pause' : '▶ Play'}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={selected?.duration || 0}
                      step={0.01}
                      value={clampPreviewTime(currentTime, selected.duration)}
                      onChange={seekPreview}
                      aria-label="Seek through the uploaded video"
                      disabled={!hasVideo}
                    />
                    <span className="preview-time">
                      {formatPreviewTime(currentTime)} / {formatPreviewTime(selected.duration)}
                    </span>
                    <button type="button" className="glass-btn glass-btn--small" onClick={toggleMute}>
                      {muted ? 'Unmute' : 'Mute'}
                    </button>
                  </div>
                  {previewError && <p className="preview-error" role="status">{previewError}</p>}
                </div>
                <strong className="file-name" title={selected.name}>{selected.name}</strong>
                <span className="file-status">
                  {formatSize(selected.size)}
                  {selected.duration ? ` · ${formatPreviewTime(selected.duration)} · ${selected.width}×${selected.height}` : ' · Reading video…'}
                </span>
                <span className="change-link">Click the box to choose a different video</span>

                <div className="ai-inline server-processing" onClick={event => event.stopPropagation()}>
                  <div className="ai-inline__head">
                    <span className="ai-eyebrow">SERVER-SIDE VIDEO PROCESSING</span>
                    <span className="backend-pill"><span className="backend-dot" />YOUR SERVER · CPU ONLY</span>
                  </div>
                  <div className="ai-inline__settings">
                    <label className="ai-field"><span>Language</span><select value={language} onChange={event => setLanguage(event.target.value as Language)} disabled={serverBusy}><option value="english">English</option><option value="arabic">العربية · Arabic</option></select></label>
                    <label className="ai-field"><span>Clip length</span><select value={clipLength} onChange={event => setClipLength(event.target.value as ClipLengthPreset)} disabled={serverBusy}>{(Object.keys(CLIP_LENGTH_PRESETS) as ClipLengthPreset[]).map(key => <option key={key} value={key}>{CLIP_LENGTH_PRESETS[key].label}</option>)}</select></label>
                    <label className="ai-field ai-field--ratio"><span>Output ratio</span><select value={aspectRatio} onChange={event => setAspectRatio(event.target.value as UploadAspectRatio)} disabled={serverBusy}>{UPLOAD_ASPECT_RATIOS.map(ratio => <option key={ratio} value={ratio}>{ASPECT_RATIO_LABELS[ratio]}</option>)}</select></label>
                  </div>
                  <p className="ai-hint">Your video is uploaded to our processing server. Transcription, clip selection and rendering run there — not on this device. One job is processed at a time.</p>
                  {!serverJob && <button type="button" className="glass-btn glass-btn--primary" disabled={serverBusy} onClick={() => void startServerProcessing()}>{serverBusy ? 'Uploading…' : 'Upload & process on server'}</button>}
                  {serverJob && <div className="ai-progress" role="status" aria-live="polite"><div className="ai-progress__meta"><span>{serverJob.message}</span><span>{Math.round(serverJob.progress * 100)}%</span></div><div className="ai-progress__track"><div style={{width:`${serverJob.progress * 100}%`}} /></div><p className="ai-hint">Stage: {serverJob.step}</p></div>}
                  {serverError && <p className="upload-error" role="alert">{serverError}<button type="button" className="glass-btn glass-btn--small" onClick={() => void startServerProcessing()}>Retry</button></p>}
                  {serverJob?.step === 'done' && serverJob.download && <div className="ai-result"><strong>Processing complete</strong><p className="ai-hint">{serverJob.results?.length ?? 0} clips rendered on your server.</p><button type="button" className="glass-btn glass-btn--primary" onClick={requestServerDownload}>Download all clips (.zip)</button></div>}
                </div>
                {legacyMode && (
                <div className="ai-inline" onClick={event => event.stopPropagation()}>

                  <div className="ai-inline__head">
                    <span className="ai-eyebrow">LOCAL AI · HUGGING FACE WHISPER</span>
                    <span className={`backend-pill${view.result?.backend === 'webgpu' ? ' is-gpu' : ''}`}>
                      <span className="backend-dot" aria-hidden="true" />{backendLabel}
                    </span>
                  </div>

                  <div className="ai-inline__settings">
                    <label className="ai-field">
                      <span>Model</span>
                      <select value={model} onChange={event => setModel(event.target.value as WhisperModelId)}>
                        {(Object.keys(WHISPER_MODELS) as WhisperModelId[]).map(id => (
                          <option key={id} value={id}>{WHISPER_MODELS[id].label}</option>
                        ))}
                      </select>
                    </label>
                    <label className="ai-field">
                      <span>Language</span>
                      <select value={language} onChange={event => setLanguage(event.target.value as Language)}>
                        <option value="english">English</option>
                        <option value="arabic">العربية · Arabic</option>
                      </select>
                    </label>
                    <label className="ai-field">
                      <span>Device</span>
                      <select value={device} onChange={event => setDevice(event.target.value as DevicePreference)}>
                        <option value="auto">Auto</option>
                        <option value="webgpu">WebGPU</option>
                        <option value="wasm">CPU / WASM</option>
                      </select>
                    </label>
                    <label className="ai-field">
                      <span>Clip length</span>
                      <select value={clipLength} onChange={event => setClipLength(event.target.value as ClipLengthPreset)}>
                        {(Object.keys(CLIP_LENGTH_PRESETS) as ClipLengthPreset[]).map(key => (
                          <option key={key} value={key}>{CLIP_LENGTH_PRESETS[key].label}</option>
                        ))}
                      </select>
                    </label>
                    <label className="ai-field ai-field--ratio">
                      <span>Select Ratio</span>
                      <select value={aspectRatio} onChange={event => setAspectRatio(event.target.value as UploadAspectRatio)}>
                        {UPLOAD_ASPECT_RATIOS.map(ratio => (
                          <option key={ratio} value={ratio}>{ASPECT_RATIO_LABELS[ratio]}</option>
                        ))}
                      </select>
                    </label>
                    <label className="ai-field ai-field--tracking" title="Auto uses MediaPipe face tracks first, then YOLOS object tracks when no face is found. The crop follows the subject frame by frame.">
                      <span>Subject tracking</span>
                      <select value={trackingMode} onChange={event => setTrackingMode(event.target.value as TrackingMode)}>
                        <option value="auto">Auto · faces then objects</option>
                        <option value="face">MediaPipe faces</option>
                        <option value="object">YOLOS objects</option>
                        <option value="none">Off · centre crop</option>
                      </select>
                    </label>
                  </div>
                  <p className="ai-hint">
                    Whisper downloads from Hugging Face once, then runs locally. Clip length shapes the highlights; Select Ratio crops every downloaded clip to {ASPECT_RATIO_LABELS[aspectRatio]}. With tracking on, the crop moves with the detected person or object instead of staying centred. Your video never leaves this browser.
                  </p>

                  {view.status === 'running' && (
                    <div className="ai-progress" role="status" aria-live="polite">
                      <div className="ai-progress__meta">
                        <span>{view.message}</span>
                        <span>{view.fraction == null ? 'Working…' : `${Math.round((view.fraction ?? 0) * 100)}%`}</span>
                      </div>
                      <div className={`ai-progress__track${view.fraction === undefined ? ' is-indeterminate' : ''}`}>
                        <div style={view.fraction == null ? undefined : { width: `${Math.round((view.fraction ?? 0) * 100)}%` }} />
                      </div>
                      {view.file && <p className="ai-hint">Model file: {view.file}</p>}
                      <button type="button" className="glass-btn glass-btn--small" onClick={() => transcriptionControllerRef.current?.abort()}>
                        Cancel transcription
                      </button>
                    </div>
                  )}

                  {view.status === 'error' && (
                    <div className="ai-result is-error" role="alert">
                      <strong>Transcription could not finish</strong>
                      <p>{view.error}</p>
                      <div className="ai-actions">
                        <button type="button" className="glass-btn glass-btn--small" onClick={() => {
  if (!selected) return;
  void runTranscription(selected.file, language, device, model);
}}>
                          Try again
                        </button>
                      </div>
                    </div>
                  )}

                  {view.status === 'done' && view.result && (
                    <div className="ai-result" aria-live="polite">
                      <div className="ai-summary">
                        <span>{words} speech chunks</span>
                        <span>{(view.result?.audioSeconds ?? 0).toFixed(1)} s audio</span>
                        <span>{view.result?.transcription.timingSource === 'forced' ? 'Word timings' : 'Segment timings'}</span>
                      </div>
                      <details className="ai-transcript-details">
                        <summary>Read transcript</summary>
                        <div className="ai-transcript" dir={language === 'arabic' ? 'rtl' : 'ltr'}>
                          {view.result?.transcription.text || 'No speech was detected in this video.'}
                        </div>
                      </details>
                      <div className="ai-actions">
                        <button type="button" className="glass-btn glass-btn--small" onClick={() => {
  if (!selected) return;
  void runTranscription(selected.file, language, device, model);
}}>
                          Transcribe again
                        </button>
                        <button type="button" className="glass-btn glass-btn--small" onClick={downloadTranscript}>
                          Download transcript
                        </button>
                      </div>

                      <div className="next-row">
                        <p className="ai-hint next-row__hint">
                          Clip length: <strong>{CLIP_LENGTH_PRESETS[clipLength].label}</strong> · Exported ratio: <strong>{ASPECT_RATIO_LABELS[aspectRatio]}</strong> · Tracking: <strong>{TRACKING_MODE_LABELS[trackingMode]}</strong>. Next builds clips inside this range; every download uses the selected ratio and tracking mode.
                        </p>
                        <button
                          type="button"
                          className="glass-btn glass-btn--small glass-btn--primary next-row__btn"
                          onClick={() => void runHighlightDetection()}
                          disabled={highlightView.status === 'running' || !(view.result?.transcription.chunks.length)}
                        >
                          {highlightView.status === 'done' ? 'Find highlights again →' : 'Next →'}
                        </button>
                      </div>

                      {highlightView.status === 'running' && (
                        <div className="ai-progress highlight-progress" role="status" aria-live="polite">
                          <div className="ai-progress__meta">
                            <span>{highlightView.message}</span>
                            <span>{highlightView.fraction == null ? 'Working…' : `${Math.round((highlightView.fraction ?? 0) * 100)}%`}</span>
                          </div>
                          <div className={`ai-progress__track${highlightView.fraction === undefined ? ' is-indeterminate' : ''}`}>
                            <div style={highlightView.fraction == null ? undefined : { width: `${Math.round((highlightView.fraction ?? 0) * 100)}%` }} />
                          </div>
                          <p className="ai-hint">Using real tools: Whisper transcript, audio energy analysis, and scene/motion detection.</p>
                          <button type="button" className="glass-btn glass-btn--small" onClick={() => highlightControllerRef.current?.abort()}>
                            Cancel highlight detection
                          </button>
                        </div>
                      )}

                      {highlightView.status === 'error' && (
                        <div className="ai-result is-error" role="alert">
                          <strong>Highlight detection could not finish</strong>
                          <p>{highlightView.error}</p>
                          <div className="ai-actions">
                            <button type="button" className="glass-btn glass-btn--small" onClick={() => void runHighlightDetection()}>
                              Try again
                            </button>
                          </div>
                        </div>
                      )}

                      {highlightView.status === 'done' && (
                        <div className="highlight-results" aria-live="polite">
                          <div className="highlight-results__head">
                            <strong>Important clips</strong>
                            <span className="ai-hint">
                              {highlightClips.length} clip{highlightClips.length === 1 ? '' : 's'} · {highlightView.result?.tools.join(' · ')}
                            </span>
                          </div>
                          {highlightClips.length === 0 ? (
                            <p className="ai-hint">No strong highlights were detected. Try a different clip length or transcribe again.</p>
                          ) : (
                            <div className="highlight-list">
                              {highlightClips.map((clip, index) => {
                                const active = selectedClipId === clip.id
                                const busy = clipBusyId === clip.id
                                const seconds = Math.max(0, clip.end - clip.start)
                                const belowMinimum = seconds < CLIP_LENGTH_PRESETS[clipLength].minDuration - 0.5
                                return (
                                  <article key={clip.id} className={`highlight-clip${active ? ' is-active' : ''}`}>
                                    <div className="highlight-clip__top">
                                      <div className="highlight-clip__meta">
                                        <span className="highlight-clip__badge">#{index + 1}</span>
                                        <span className="highlight-clip__score">Score {clip.score}</span>
                                        <span className="highlight-clip__time">{formatPreviewTime(clip.start)} – {formatPreviewTime(clip.end)} · {seconds.toFixed(0)}s · {aspectRatio}</span>
                                        {clipProgress?.id === clip.id && clipProgress.trackingLabel && (
                                          <span className="tracking-badge" role="status" title="The real detection source used for this export" aria-label="The real detection source used for this export">
                                            {clipProgress.trackingSource === 'none' ? 'Centre crop' : `Following ${clipProgress.trackingLabel}`}
                                          </span>
                                        )}
                                      </div>
                                      <div className="highlight-clip__actions">
                                        <button type="button" className="glass-btn glass-btn--small" onClick={() => void previewClip(clip)}>Preview</button>
                                        <button type="button" className="glass-btn glass-btn--small" onClick={() => void showTrackingPreview(clip)} disabled={trackingBusy} title="Detect the subject and show the crop path over the source frame">
                                          {trackingBusy && trackingPreview?.clipId !== clip.id ? 'Detecting…' : 'Crop path'}
                                        </button>
                                        <button type="button" className="glass-btn glass-btn--small" onClick={() => void downloadClip(clip)} disabled={busy}>
                                          {busy ? 'Exporting…' : 'Download'}
                                        </button>
                                        {busy && (
                                          <button type="button" className="glass-btn glass-btn--small" onClick={() => clipControllerRef.current?.abort()}>
                                            Cancel
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                    {clipProgress?.id === clip.id && (
                                      <div className="ai-progress" aria-live="polite">
                                        <div className="ai-progress__meta">
                                          <span>{clipProgress.status}</span>
                                          <span>{Math.round(clipProgress.fraction * 100)}%</span>
                                        </div>
                                        <div className="ai-progress__track"><div style={{ width: `${clipProgress.fraction * 100}%` }} /></div>
                                        {clipProgress.cancelled && (
                                          <div className="ai-actions">
                                            <button type="button" className="glass-btn glass-btn--small glass-btn--primary" onClick={() => void downloadClip(clip)}>Retry</button>
                                            <button type="button" className="glass-btn glass-btn--small" onClick={() => setClipProgress(null)}>Dismiss</button>
                                          </div>
                                        )}
                                      </div>
                                    )}
                                    {trackingPreview?.clipId === clip.id && (() => {
                                      const geometry = getCropGeometry(trackingPreview.width, trackingPreview.height, aspectRatio)
                                      const halfWidth = geometry ? geometry.cropWidth / (2 * trackingPreview.width) : 0.5
                                      const halfHeight = geometry ? geometry.cropHeight / (2 * trackingPreview.height) : 0.5
                                      const point = sampleCropPath(trackingPreview.keyframes, Math.max(0, currentTime - clip.start))
                                      const left = Math.max(0, Math.min(1 - halfWidth * 2, point.x - halfWidth)) * 100
                                      const top = Math.max(0, Math.min(1 - halfHeight * 2, point.y - halfHeight)) * 100
                                      return (
                                        <div className="tracking-preview">
                                          <div className="tracking-preview__frame" style={{ aspectRatio: `${trackingPreview.width} / ${trackingPreview.height}` }}>
                                            <div
                                              className="tracking-preview__crop"
                                              aria-hidden="true"
                                              style={{ left: `${left}%`, top: `${top}%`, width: `${halfWidth * 200}%`, height: `${halfHeight * 200}%` }}
                                            />
                                          </div>
                                          <div className="tracking-preview__meta">
                                            <strong>{trackingPreview.label}</strong>
                                            <span>{trackingPreview.keyframes.length} path points · {aspectRatio} · moving rectangle = the crop in the exported video</span>
                                            {trackingBusy && <button type="button" className="glass-btn glass-btn--small" onClick={() => trackingControllerRef.current?.abort()}>Cancel detection</button>}
                                          </div>
                                        </div>
                                      )
                                    })()}
                                    {trackingStatus && trackingBusy && <p className="ai-hint" role="status">{trackingStatus}</p>}
                                    {trackingStatus && !trackingBusy && (
                                      <p className="ai-hint" role="status">
                                        {trackingStatus}{' '}
                                        <button type="button" className="glass-btn glass-btn--small" onClick={() => setTrackingStatus('')}>Dismiss</button>
                                      </p>
                                    )}
                                    {exportedClip?.clipId === clip.id && (
                                      <div className="tracking-preview exported-preview" aria-live="polite">
                                        <video
                                          className="exported-preview__video"
                                          src={exportedClip.url}
                                          controls
                                          playsInline
                                          preload="metadata"
                                          aria-label={`Exported MP4 for clip ${index + 1}`}
                                        />
                                        <div className="tracking-preview__meta">
                                          <strong>Exported MP4 ready</strong>
                                          <span>{exportedClip.fileName} · {(exportedClip.size / 1024 / 1024).toFixed(1)} MB. This is the real encoded file from the last render.</span>
                                          <div className="exported-preview__actions">
                                            <a className="glass-btn glass-btn--small" href={exportedClip.url} download={exportedClip.fileName}>Download again</a>
                                            <button type="button" className="glass-btn glass-btn--small" disabled={busy} onClick={() => void downloadClip(clip)}>
                                              {busy ? 'Rendering…' : 'Render updated video'}
                                            </button>
                                          </div>
                                        </div>
                                      </div>
                                    )}
                                    <p className="highlight-clip__text">{clip.text}</p>
                                    {belowMinimum && <p className="ai-hint">Shorter than the selected minimum — no longer suitable passage was found in this video.</p>}
                                    {clip.reasons.length > 0 && <p className="ai-hint">{clip.reasons.slice(0, 3).join(' · ')}</p>}
                                    <div className="highlight-clip__edit">
                                      <label className="ai-field highlight-clip__field">
                                        <span>Start (s)</span>
                                        <input
                                          type="number"
                                          min={0}
                                          max={selected?.duration || 0}
                                          step={0.1}
                                          value={clip.start.toFixed(1)}
                                          onChange={event => updateClipDraft(clip.id, { start: Number(event.target.value) })}
                                        />
                                      </label>
                                      <label className="ai-field highlight-clip__field">
                                        <span>End (s)</span>
                                        <input
                                          type="number"
                                          min={0}
                                          max={selected?.duration || 0}
                                          step={0.1}
                                          value={clip.end.toFixed(1)}
                                          onChange={event => updateClipDraft(clip.id, { end: Number(event.target.value) })}
                                        />
                                      </label>
                                      <button type="button" className="glass-btn glass-btn--small" onClick={() => { setSelectedClipId(clip.id); previewEndRef.current = null; const video = previewRef.current; if (video) { video.currentTime = clampPreviewTime(clip.start, selected?.duration ?? 0); setCurrentTime(video.currentTime) } }}>
                                        Jump to start
                                      </button>
                                      <button type="button" className="glass-btn glass-btn--small" onClick={stopClipPreview}>
                                        Stop
                                      </button>
                                    </div>
                                  </article>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )}

                      {!selected?.duration && !(view.status === 'done' && view.result?.audioSeconds)
                        && <p className="ai-hint">Reading the video length before highlight detection…</p>}
                    </div>
                  )}

                  {view.status === 'idle' && view.message && (
                    <div className="ai-result" role="status">
                      <p className="ai-hint">{view.message}</p>
                      <div className="ai-actions">
                        <button
                          type="button"
                          className="glass-btn glass-btn--small glass-btn--primary"
                          onClick={() => {
  if (!selected) return;
  void runTranscription(selected.file, language, device, model);
}}
                        >
                          Transcribe again
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                )}
              </div>
            )}
            {onlineImport}
            {error && <p className="upload-error" role="alert">{error}</p>}
          </div>
        </section>
      </main>

      <input ref={inputRef} className="visually-hidden" type="file" accept="video/*" onChange={onInputChange} aria-label="Video file" />

      {panel && (
        <div className="modal-backdrop" onClick={() => setPanel(null)}>
          <div ref={modalRef} className="modal-card" role="dialog" aria-modal="true" aria-labelledby="panel-title" onClick={event => event.stopPropagation()}>
            <h2 id="panel-title">{panel === 'upgrade' ? 'Upgrade' : 'Profile'}</h2>
            {panel === 'upgrade' ? (
              <p>Account and billing integration are not configured in this deployment.</p>
            ) : (
              <p>Videos are uploaded to the configured processing server when you start a job.</p>
            )}
            <button type="button" className="glass-btn glass-btn--close" onClick={() => setPanel(null)}>Close</button>
          </div>
        </div>
      )}

      {finalStudio && (
        <FinalVideoStudio
          key={finalStudio.key}
          sourceBlob={finalStudio.blob}
          cues={finalStudio.cues}
          clipStart={finalStudio.start}
          clipEnd={finalStudio.end}
          width={finalStudio.width}
          height={finalStudio.height}
          fileName={finalStudio.fileName}
          onClose={closeFinalStudio}
        />
      )}
    </div>
  )
}









