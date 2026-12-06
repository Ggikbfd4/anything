import { useEffect, useState } from 'react'
import { ServerCaptionEditor } from './ServerCaptionEditor'
import UpgradeDialog from './UpgradeDialog'
import DownloadGate, { type DownloadItem } from './DownloadGate'
import { type Account } from '../engine/account/plan'
import { formatCountdown, isProjectExpired, remainingSeconds } from '../projectExpiry'
import { SiteFooter } from '../site/SiteChrome'
import './projects.css'

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')

type ClipResult = {
  name: string
  start: number
  end: number
  duration: number
  text: string
  score?: number
  reasons?: string[]
  speaker?: number | null
  speaker_label?: string | null
  speakers?: number[]
  audio?: {
    audio_score?: number
    speech_ratio?: number
    silence_ratio?: number
    energy?: number
    emphasis_rate?: number
    rms?: number
  }
  score_breakdown?: Record<string, number>
}

type SpeakerSummary = {
  id?: number
  label?: string
  duration?: number
  segments?: number
  confidence?: number
  face_track?: string | null
  face_confidence?: number | null
}

type JobSummary = {
  id: string
  step: string
  progress: number
  message?: string
  created_at?: number
  completed_at?: number
  /** Unix seconds; completed projects are deleted when this passes. */
  expires_at?: number
  ratio?: string
  clip_length?: string
  source_name?: string
  source_type?: string
  results?: ClipResult[]
  audio?: {
    engine?: string
    speech_rate?: { words_per_minute?: number; label?: string }
    silence_ratio?: number
    emphasis_ratio?: number
    dynamic_range_db?: number
  }
  speakers?: {
    engine?: string
    count?: number
    speakers?: SpeakerSummary[]
    limitations?: string
  }
  error?: string | null
}

type Props = {
  token: string
  account: Account | null
  onAccountChange: (account: Account) => void
  onStartNew: () => void
  onSignOut: () => void
}

const RATIO_LABELS: Record<string, string> = {
  '9:16': 'Vertical',
  '16:9': 'Landscape',
  '4:5': 'Portrait',
}

const LENGTH_LABELS: Record<string, string> = {
  short: 'Short clips',
  medium: 'Medium clips',
  long: 'Long clips',
}

const ACTIVE_STEPS = new Set([
  'uploading',
  'queued',
  'downloading',
  'cancelling',
  'probe',
  'audio',
  'transcribe',
  'speakers',
  'vision',
  'highlights',
  'render',
  'package',
])

function formatDuration(seconds: number) {
  const total = Math.max(0, Math.round(seconds))
  const minutes = Math.floor(total / 60)
  const rest = String(total % 60).padStart(2, '0')
  return `${minutes}:${rest}`
}

function formatProjectDate(createdAt?: number) {
  if (!createdAt) return 'Recent project'
  return new Date(createdAt * 1000).toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  })
}

function clipTitle(text: string) {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean || 'Untitled moment'
}

/**
 * A self-contained live countdown. Keeping the one-second tick here means the
 * whole project list (and every poster) does not re-render every second.
 */
function ProjectCountdown({ expiresAt, onExpire }: { expiresAt?: number; onExpire: () => void }) {
  const [nowMs, setNowMs] = useState(() => Date.now())
  const remaining = remainingSeconds(expiresAt, nowMs)

  useEffect(() => {
    if (typeof expiresAt !== 'number') return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [expiresAt])

  useEffect(() => {
    if (remaining === 0) onExpire()
  }, [onExpire, remaining])

  if (remaining === null) return null

  const soon = remaining <= 300
  return (
    <span
      className={`project__countdown${soon ? ' project__countdown--soon' : ''}`}
      role="timer"
      aria-label={`This project will be deleted in ${formatCountdown(remaining)}`}
    >
      {remaining > 0 ? `Deletes in ${formatCountdown(remaining)}` : 'Deleting now…'}
    </span>
  )
}

async function downloadClip(token: string, jobId: string, clip: ClipResult) {
  const response = await fetch(`${API_BASE}/api/jobs/${jobId}/clips/${clip.name}?download=true`, {
    headers: { Authorization: `Bearer ${token}` },
  })

  if (!response.ok) throw new Error('download failed')

  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `clipanything-${jobId.slice(0, 8)}-${clip.name}`
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8.4 5.6a1 1 0 0 1 1.52-.86l9.2 5.6a1.4 1.4 0 0 1 0 2.4l-9.2 5.6A1 1 0 0 1 8.4 17.5z" />
    </svg>
  )
}

function DownloadIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 4v10" />
      <path d="m8 10 4 4 4-4" />
      <path d="M5 19h14" />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  )
}

function ClipCard({
  token,
  job,
  clip,
  index,
  version,
  onOpen,
  onDownload,
}: {
  token: string
  job: JobSummary
  clip: ClipResult
  index: number
  /** Bumped when the clip was re-rendered so the cached poster reloads. */
  version: number
  onOpen: () => void
  onDownload: () => void
}) {
  const [poster, setPoster] = useState('')
  const [downloading, setDownloading] = useState(false)

  useEffect(() => {
    let active = true
    let objectUrl = ''

    fetch(`${API_BASE}/api/jobs/${job.id}/clips/${clip.name}/poster?v=${version}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    })
      .then(response => {
        if (!response.ok) throw new Error('poster unavailable')
        return response.blob()
      })
      .then(blob => {
        if (!active) return
        objectUrl = URL.createObjectURL(blob)
        setPoster(objectUrl)
      })
      .catch(() => {
        // The card still reads well with the designed fallback.
      })

    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [clip.name, job.id, token, version])

  async function handleDownload() {
    if (downloading) return
    setDownloading(true)
    try {
      onDownload()
    } finally {
      setDownloading(false)
    }
  }

  return (
    <article className="reel-card">
      <button
        type="button"
        className="reel-card__open"
        onClick={onOpen}
        aria-label={`Play clip ${index + 1}: ${clipTitle(clip.text)}`}
      >
        {poster ? (
          <img className="reel-card__poster reel-card__poster--image" src={poster} alt="" aria-hidden="true" />
        ) : (
          <span className="reel-card__poster" aria-hidden="true" />
        )}
        <span className="reel-card__shade" aria-hidden="true" />
        <span className="reel-card__top" aria-hidden="true">
          <span className="reel-card__badge">CLIP {String(index + 1).padStart(2, '0')}</span>
          <span className="reel-card__duration">{formatDuration(clip.duration)}</span>
        </span>
        <span className="reel-card__play" aria-hidden="true">
          <span><PlayIcon /></span>
        </span>
        <span className="reel-card__caption">{clipTitle(clip.text)}</span>
      </button>
      <button
        type="button"
        className="reel-card__download"
        onClick={() => void handleDownload()}
        disabled={downloading}
        aria-label={`Download clip ${index + 1}`}
      >
        {downloading ? <span className="mini-spinner" aria-hidden="true" /> : <DownloadIcon />}
      </button>
    </article>
  )
}

function ClipPlayer({
  token,
  job,
  clip,
  index,
  plan,
  onClose,
  onDownload,
  onClipUpdated,
  onUpgrade,
}: {
  token: string
  job: JobSummary
  clip: ClipResult
  /** Zero-based position in the project; shown as Clip #n. */
  index: number
  plan: 'free' | 'pro'
  onClose: () => void
  onDownload: () => void
  onClipUpdated: () => void
  onUpgrade: () => void
}) {
  const [videoUrl, setVideoUrl] = useState('')
  const [error, setError] = useState('')
  const [downloading, setDownloading] = useState(false)
  const [editing, setEditing] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [captionNotice, setCaptionNotice] = useState('')

  useEffect(() => {
    let active = true
    let objectUrl = ''

    fetch(`${API_BASE}/api/jobs/${job.id}/clips/${clip.name}?v=${refreshKey}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    })
      .then(response => {
        if (!response.ok) throw new Error('video unavailable')
        return response.blob()
      })
      .then(blob => {
        if (!active) return
        objectUrl = URL.createObjectURL(blob)
        setVideoUrl(objectUrl)
      })
      .catch(() => {
        if (active) setError('This clip could not be loaded. Please try again.')
      })

    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [clip.name, job.id, token, refreshKey])

  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    function onKeyDown(event: KeyboardEvent) {
      // The editor on top has its own Escape handling (and may ask before
      // discarding edits); the preview must not also close underneath it.
      if (event.key === 'Escape' && !editing) onClose()
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [editing, onClose])

  async function handleDownload() {
    if (downloading) return
    setDownloading(true)
    try {
      onDownload()
    } finally {
      setDownloading(false)
    }
  }

  const sourceName = job.source_name || 'Your video'

  return (
    <div className="clip-modal" role="dialog" aria-modal="true" aria-label="Reel preview" onClick={onClose}>
      <div className="clip-modal__panel clip-modal__panel--preview" onClick={event => event.stopPropagation()}>
        <header className="clip-modal__head">
          <div className="clip-modal__title">
            <span className="studio-eyebrow">REEL PREVIEW</span>
            <h2 title={sourceName}>
              {sourceName}
              <span className="clip-modal__clip-number"> — Clip #{index + 1}</span>
            </h2>
          </div>
          <button type="button" className="clip-modal__close" onClick={onClose} aria-label="Close preview">
            <CloseIcon />
          </button>
        </header>

        <div className="clip-modal__stage">
          <div className="clip-modal__video-wrap">
            {videoUrl ? (
              <video className="clip-modal__video" src={videoUrl} controls autoPlay playsInline />
            ) : error ? (
              <p className="clip-modal__error" role="alert">{error}</p>
            ) : (
              <span className="clip-modal__loading" aria-label="Loading Reel">
                <span className="mini-spinner" aria-hidden="true" />
              </span>
            )}
          </div>
        </div>

        <footer className="clip-modal__foot">
          <div className="clip-modal__facts">
            <span>{formatDuration(clip.duration)}</span>
            <span>{RATIO_LABELS[job.ratio || '9:16'] || 'Vertical'}</span>
            <span>{formatProjectDate(job.created_at)}</span>
            {clip.speaker_label && <span>{clip.speaker_label}</span>}
          </div>
          {(clip.reasons?.length || clip.audio) && (
            <div className="clip-modal__evidence">
              {clip.reasons?.map(reason => (
                <span className="clip-modal__chip" key={reason}>{reason}</span>
              ))}
              {typeof clip.audio?.speech_ratio === 'number' && (
                <span className="clip-modal__chip clip-modal__chip--quiet">
                  {Math.round(clip.audio.speech_ratio * 100)}% speech
                </span>
              )}
              {typeof clip.audio?.emphasis_rate === 'number' && clip.audio.emphasis_rate > 0 && (
                <span className="clip-modal__chip clip-modal__chip--quiet">
                  {Math.round(clip.audio.emphasis_rate * 100)}% emphasis
                </span>
              )}
            </div>
          )}
          {captionNotice && <p className="clip-modal__notice" role="status">{captionNotice}</p>}
          <div className="clip-modal__actions">
            <button
              type="button"
              className="glass-btn clip-modal__download"
              onClick={() => void handleDownload()}
              disabled={downloading}
            >
              {downloading ? <span className="mini-spinner" aria-hidden="true" /> : <DownloadIcon />}
              {downloading ? 'Preparing…' : 'Download MP4'}
            </button>
            <button
              type="button"
              className="glass-btn clip-modal__captions"
              onClick={() => {
                if (plan === 'pro') setEditing(true)
                else onUpgrade()
              }}
              disabled={!videoUrl}
              title={plan === 'pro' ? 'Edit captions, trim and re-render' : 'Video editing is a Pro feature'}
            >
              {plan === 'pro' ? 'Edit this Reel' : 'Edit this Reel · Pro'}
            </button>
          </div>
        </footer>
      </div>
      {editing && plan === 'pro' && videoUrl && (
        <ServerCaptionEditor
          token={token}
          jobId={job.id}
          clipName={clip.name}
          clipIndex={index + 1}
          sourceName={sourceName}
          videoUrl={videoUrl}
          onClose={() => setEditing(false)}
          onRendered={() => {
            setRefreshKey(key => key + 1)
            setCaptionNotice('The Reel was re-rendered. The preview and download now use the edited MP4.')
            onClipUpdated()
          }}
        />
      )}
    </div>
  )
}

export default function MyProjects({ token, account, onAccountChange, onStartNew, onSignOut }: Props) {
  const [jobs, setJobs] = useState<JobSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [active, setActive] = useState<{ job: JobSummary; clip: ClipResult; index: number } | null>(null)
  const [notice, setNotice] = useState('')
  const [clipsVersion, setClipsVersion] = useState(0)
  const [zipping, setZipping] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [upgradeOpen, setUpgradeOpen] = useState(false)
  const [upgradeReason, setUpgradeReason] = useState('')
  const [downloadGate, setDownloadGate] = useState<{
    items: DownloadItem[]
    action: 'clip' | 'zip'
    job: JobSummary
    clip?: ClipResult
  } | null>(null)
  const plan = account?.plan ?? 'free'

  useEffect(() => {
    let activeRequest = true

    fetch(`${API_BASE}/api/jobs`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(async response => {
        if (response.status === 401 || response.status === 403) {
          throw new Error('session')
        }
        if (!response.ok) throw new Error('load')
        return response.json() as Promise<{ jobs?: JobSummary[] }>
      })
      .then(data => {
        if (!activeRequest) return
        setJobs(data.jobs || [])
        setError('')
      })
      .catch(reason => {
        if (!activeRequest) return
        if (reason instanceof Error && reason.message === 'session') {
          onSignOut()
          return
        }
        setError('We could not load your projects just now.')
      })
      .finally(() => {
        if (activeRequest) setLoading(false)
      })

    return () => { activeRequest = false }
  }, [onSignOut, reloadKey, token])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3200)
    return () => window.clearTimeout(timer)
  }, [notice])

  // Refresh the list while a job is being processed so the progress cards move.
  useEffect(() => {
    if (!jobs.some(job => ACTIVE_STEPS.has(job.step))) return
    const timer = window.setInterval(() => setReloadKey(key => key + 1), 5000)
    return () => window.clearInterval(timer)
  }, [jobs])

  // Keep the list in sync with the server's 30-minute deletion, even if the
  // countdown is sitting at zero in a background tab.
  const hasCountdown = jobs.some(job => job.step === 'done' && typeof job.expires_at === 'number')
  useEffect(() => {
    if (!hasCountdown) return
    const timer = window.setInterval(() => setReloadKey(key => key + 1), 30000)
    return () => window.clearInterval(timer)
  }, [hasCountdown])

  // If the project open in the preview expires, stop rendering the player
  // instead of showing one whose files no longer exist.
  const activeIsAvailable = active ? jobs.some(job => job.id === active.job.id) : false

  async function performClipDownload(job: JobSummary, clip: ClipResult) {
    try {
      await downloadClip(token, job.id, clip)
      setNotice('Your clip download has started.')
    } catch {
      setNotice('That clip could not be downloaded. Please try again.')
    }
  }

  function handleDownload(job: JobSummary, clip: ClipResult) {
    if (plan !== 'pro') {
      setDownloadGate({
        items: [{ jobId: job.id, clipName: clip.name }],
        action: 'clip',
        job,
        clip,
      })
      return
    }
    void performClipDownload(job, clip)
  }

  async function performProjectDownload(job: JobSummary) {
    if (zipping) return
    setZipping(job.id)
    try {
      const response = await fetch(`${API_BASE}/api/jobs/${job.id}/download`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      if (response.status === 402) {
        throw new Error('ads')
      }
      if (!response.ok) throw new Error('download failed')
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `clipanything-${job.id.slice(0, 8)}.zip`
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setNotice('Your project ZIP download has started.')
    } catch (reason) {
      setNotice(reason instanceof Error && reason.message === 'ads'
        ? 'Watch the rewarded ad for each clip, or upgrade to Pro.'
        : 'That project could not be downloaded. Please try again.')
    } finally {
      setZipping(null)
    }
  }

  function downloadProject(job: JobSummary) {
    if (plan !== 'pro') {
      setDownloadGate({
        items: (job.results || []).map(clip => ({ jobId: job.id, clipName: clip.name })),
        action: 'zip',
        job,
      })
      return
    }
    void performProjectDownload(job)
  }

  async function deleteProject(job: JobSummary) {
    if (deleting) return
    if (!window.confirm('Delete this project and all of its clips? This cannot be undone.')) return
    setDeleting(job.id)
    try {
      const response = await fetch(`${API_BASE}/api/jobs/${job.id}/project`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!response.ok) throw new Error('delete failed')
      setJobs(items => items.filter(item => item.id !== job.id))
      if (active?.job.id === job.id) setActive(null)
      setNotice('The project and all of its files were deleted.')
    } catch {
      setNotice('That project could not be deleted. Please try again.')
    } finally {
      setDeleting(null)
    }
  }

  const doneJobs = jobs.filter(job => job.step === 'done' && (job.results?.length ?? 0) > 0 && !isProjectExpired(job.expires_at))
  const activeJobs = jobs.filter(job => ACTIVE_STEPS.has(job.step))
  const stoppedJobs = jobs.filter(job => ['error', 'interrupted', 'cancelled'].includes(job.step))
  const hasProjects = doneJobs.length > 0 || activeJobs.length > 0 || stoppedJobs.length > 0

  return (
    <div className="first-step-app projects-app">
      <header className="studio-topbar">
        <div className="studio-topbar__side">
          <button type="button" className="glass-btn studio-nav" onClick={onStartNew}>
            New video
          </button>
        </div>
        <img className="brand studio-brand" src="/brand.png" alt="ClipAnything" />
        <div className="studio-topbar__side studio-topbar__side--right">
          <span className={`plan-pill plan-pill--${plan}`}>{plan === 'pro' ? 'PRO' : 'FREE'}</span>
          <button
            type="button"
            className="glass-btn studio-nav"
            onClick={() => {
              setUpgradeReason('')
              setUpgradeOpen(true)
            }}
            aria-haspopup="dialog"
          >
            {plan === 'pro' ? 'Manage plan' : 'Upgrade'}
          </button>
          <button type="button" className="glass-btn studio-nav" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </header>

      <main className="projects-main">
        <section className="projects-heading">
          <span className="studio-eyebrow">MY PROJECTS</span>
          <h1>Your best moments,<br /><em>ready to post.</em></h1>
          <p>Every clip below is a real render. Tap one to watch it, or download it straight to your device.</p>
        </section>

        {loading ? (
          <div className="projects-loading" aria-label="Loading projects">
            {Array.from({ length: 4 }, (_, index) => (
              <span key={index} className="skeleton-card" aria-hidden="true" />
            ))}
          </div>
        ) : error ? (
          <section className="projects-empty" role="alert">
            <span className="projects-empty__orb" aria-hidden="true" />
            <h2>We could not load your projects.</h2>
            <p>Check your connection, then try again.</p>
            <button
              type="button"
              className="glass-btn"
              onClick={() => {
                setLoading(true)
                setReloadKey(key => key + 1)
              }}
            >
              Try again
            </button>
          </section>
        ) : !hasProjects ? (
          <section className="projects-empty">
            <span className="projects-empty__orb" aria-hidden="true" />
            <h2>Your first clips are waiting to be made.</h2>
            <p>Choose a video, pick a format, and ClipAnything will find the moments worth sharing.</p>
            <button type="button" className="glass-btn" onClick={onStartNew}>
              Create my first clips
            </button>
          </section>
        ) : (
          <>
            {activeJobs.length > 0 && (
              <section className="projects-working" aria-label="Projects in progress">
                <div className="project__head">
                  <div>
                    <span className="project__eyebrow">IN PROGRESS</span>
                    <h2>Still creating your clips</h2>
                  </div>
                </div>
                <div className="working-list">
                  {activeJobs.map(job => (
                    <article className="working-card" key={job.id}>
                      <div className="working-card__copy">
                        <strong>{job.source_name || 'Your video'}</strong>
                        <span>{job.progress > 0 ? `${Math.round(job.progress * 100)}% complete` : 'Getting started'}</span>
                      </div>
                      <div className="working-card__track" aria-hidden="true">
                        <span style={{ width: `${Math.max(3, Math.min(100, job.progress * 100))}%` }} />
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            )}

            {stoppedJobs.length > 0 && (
              <section className="projects-working" aria-label="Projects that stopped">
                <div className="project__head">
                  <div>
                    <span className="project__eyebrow">NEEDS ATTENTION</span>
                    <h2>Projects that did not finish</h2>
                  </div>
                </div>
                <div className="working-list">
                  {stoppedJobs.map(job => (
                    <article className="working-card working-card--stopped" key={job.id}>
                      <div className="working-card__copy">
                        <strong>{job.source_name || 'Your video'}</strong>
                        <span>
                          {job.step === 'cancelled'
                            ? 'You cancelled this job.'
                            : job.error || job.message || 'Processing stopped before it finished.'}
                        </span>
                      </div>
                      <div className="working-card__actions">
                        <button type="button" className="glass-btn glass-btn--small" onClick={onStartNew}>
                          Try another video
                        </button>
                        <button
                          type="button"
                          className="glass-btn glass-btn--small"
                          onClick={() => void deleteProject(job)}
                          disabled={deleting === job.id}
                        >
                          {deleting === job.id ? 'Deleting…' : 'Delete'}
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            )}

            {doneJobs.map(job => (
              <section className="project" key={job.id}>
                <div className="project__head">
                  <div>
                    <span className="project__eyebrow">PROJECT</span>
                    <h2>{formatProjectDate(job.created_at)}</h2>
                  </div>
                  <div className="project__actions">
                    <ProjectCountdown
                      expiresAt={job.expires_at}
                      onExpire={() => {
                        setJobs(items => items.filter(item => item.id !== job.id))
                        setActive(current => (current?.job.id === job.id ? null : current))
                      }}
                    />
                    <span className="project__meta">
                      {job.results?.length ?? 0} {job.results?.length === 1 ? 'clip' : 'clips'}
                      <span aria-hidden="true"> · </span>
                      {RATIO_LABELS[job.ratio || '9:16'] || 'Vertical'}
                      <span aria-hidden="true"> · </span>
                      {LENGTH_LABELS[job.clip_length || 'medium'] || 'Medium clips'}
                      {job.speakers?.count ? (
                        <>
                          <span aria-hidden="true"> · </span>
                          {job.speakers.count} {job.speakers.count === 1 ? 'speaker' : 'speakers'}
                        </>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      className="glass-btn glass-btn--small"
                      onClick={() => void downloadProject(job)}
                      disabled={zipping === job.id}
                    >
                      {zipping === job.id ? 'Preparing ZIP…' : 'Download all (.zip)'}
                    </button>
                    <button
                      type="button"
                      className="glass-btn glass-btn--small"
                      onClick={() => void deleteProject(job)}
                      disabled={deleting === job.id}
                    >
                      {deleting === job.id ? 'Deleting…' : 'Delete'}
                    </button>
                  </div>
                </div>
                <div className="reel-grid">
                  {(job.results || []).map((clip, index) => (
                    <ClipCard
                      key={`${job.id}-${clip.name}`}
                      token={token}
                      job={job}
                      clip={clip}
                      index={index}
                      version={clipsVersion}
                      onOpen={() => setActive({ job, clip, index })}
                      onDownload={() => handleDownload(job, clip)}
                    />
                  ))}
                </div>
              </section>
            ))}
          </>
        )}
      </main>

      <SiteFooter compact />

      {notice && <p className="projects-notice" role="status">{notice}</p>}

      {active && activeIsAvailable && (
        <ClipPlayer
          token={token}
          job={active.job}
          clip={active.clip}
          index={active.index}
          plan={plan}
          onClose={() => setActive(null)}
          onDownload={() => handleDownload(active.job, active.clip)}
          onClipUpdated={() => {
            setClipsVersion(version => version + 1)
            setReloadKey(key => key + 1)
          }}
          onUpgrade={() => {
            setUpgradeReason('Editing clips is included with Pro.')
            setUpgradeOpen(true)
          }}
        />
      )}

      <UpgradeDialog
        key={upgradeOpen ? 'upgrade-open' : 'upgrade-closed'}
        open={upgradeOpen}
        token={token}
        account={account}
        reason={upgradeReason}
        onClose={() => setUpgradeOpen(false)}
        onAccountChange={onAccountChange}
      />

      {downloadGate && (
        <DownloadGate
          token={token}
          items={downloadGate.items}
          onGranted={() => {
            const pending = downloadGate
            setDownloadGate(null)
            if (!pending) return
            if (pending.action === 'clip' && pending.clip) {
              void performClipDownload(pending.job, pending.clip)
            } else {
              void performProjectDownload(pending.job)
            }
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
