import { useEffect, useRef, useState } from 'react'
import {
  createAdSession,
  fetchAdStatus,
  playRewardedAd,
  REWARDED_AD_TAG_URL,
  waitForReward,
  type AdStatus,
} from '../engine/ads/rewardedAds'
import './plans.css'

export type DownloadItem = { jobId: string; clipName: string }

type Props = {
  token: string
  items: DownloadItem[]
  onGranted: () => void
  onClose: () => void
  onUpgrade: () => void
}

/**
 * One rewarded ad per downloaded clip. The ad is played by the provider's
 * player; the download unlocks only after the API sees the provider's
 * server-to-server reward callback.
 */
export default function DownloadGate({ token, items, onGranted, onClose, onUpgrade }: Props) {
  const [status, setStatus] = useState<AdStatus | null>(null)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'working' | 'error'>('loading')
  const [message, setMessage] = useState('')
  const [index, setIndex] = useState(0)
  const onGrantedRef = useRef(onGranted)
  useEffect(() => {
    onGrantedRef.current = onGranted
  }, [onGranted])

  useEffect(() => {
    let active = true
    fetchAdStatus(token)
      .then(value => {
        if (!active) return
        setStatus(value)
        setPhase('ready')
        if (!value.rewardRequired) onGrantedRef.current()
      })
      .catch(reason => {
        if (!active) return
        setPhase('error')
        setMessage(reason instanceof Error ? reason.message : 'Could not read the ad configuration.')
      })
    return () => { active = false }
  }, [token])

  async function start() {
    if (phase === 'working') return
    setPhase('working')
    setMessage('')
    try {
      for (let position = 0; position < items.length; position += 1) {
        setIndex(position)
        const item = items[position]
        setMessage(`Ad ${position + 1} of ${items.length} · ${item.clipName}`)
        const session = await createAdSession(token, item.jobId, item.clipName)
        const result = await playRewardedAd({
          sessionId: session.sessionId,
          sessionToken: session.token,
        })
        if (result !== 'rewarded') {
          throw new Error(
            result === 'skipped'
              ? 'The ad was closed before it finished, so the download stays locked.'
              : 'The ad could not be played. Please try again.',
          )
        }
        setMessage(`Confirming ad ${position + 1} of ${items.length}…`)
        await waitForReward(token, session.sessionId)
      }
      onGranted()
    } catch (reason) {
      setPhase('error')
      setMessage(reason instanceof Error ? reason.message : 'The rewarded ad did not finish.')
    }
  }

  const count = items.length
  const configured = Boolean(status?.configured)
  const playerReady = configured && Boolean(REWARDED_AD_TAG_URL)

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="download-gate"
        role="dialog"
        aria-modal="true"
        aria-labelledby="download-gate-title"
        onClick={event => event.stopPropagation()}
      >
        <button type="button" className="upgrade-dialog__close" onClick={onClose} aria-label="Close">×</button>
        <span className="download-gate__lock" aria-hidden="true">▶</span>
        <span className="studio-eyebrow">FREE DOWNLOAD</span>
        <h2 id="download-gate-title">
          {count === 1 ? 'Watch one ad to download this clip' : `Watch one ad for each of the ${count} clips`}
        </h2>
        <p>
          Free downloads are unlocked by a completed rewarded ad. Pro downloads
          are unlimited and never show ads.
        </p>

        {phase === 'loading' && <p className="download-gate__status">Checking the ad setup…</p>}

        {phase !== 'loading' && !configured && (
          <div className="download-gate__pending" role="status">
            <strong>Rewarded ads are not configured yet</strong>
            <p>
              No rewarded-ad provider is connected to this deployment, so Free
              downloads are paused. Upgrade to Pro to download now.
            </p>
            <button type="button" className="glass-btn glass-btn--primary" onClick={onUpgrade}>
              Upgrade to Pro
            </button>
          </div>
        )}

        {phase !== 'loading' && configured && !REWARDED_AD_TAG_URL && (
          <div className="download-gate__pending" role="status">
            <strong>The ad player is not configured in this build</strong>
            <p>The rewarded-ad provider is set on the server, but no ad tag was built into the app.</p>
            <button type="button" className="glass-btn glass-btn--primary" onClick={onUpgrade}>
              Upgrade to Pro
            </button>
          </div>
        )}

        {playerReady && phase !== 'error' && (
          <>
            <div className="download-gate__progress" aria-live="polite">
              <span>{message || (phase === 'working' ? 'Preparing the ad…' : `${count} ad${count === 1 ? '' : 's'} needed`)}</span>
              {phase === 'working' && <span>{Math.min(index + 1, count)} / {count}</span>}
            </div>
            <button
              type="button"
              className="glass-btn glass-btn--primary"
              onClick={() => void start()}
              disabled={phase === 'working'}
            >
              {phase === 'working' ? 'Playing ad…' : count === 1 ? 'Watch rewarded ad' : 'Start rewarded ads'}
            </button>
          </>
        )}

        {phase === 'error' && (
          <>
            <p className="upgrade-dialog__error" role="alert">{message}</p>
            {playerReady && (
              <button type="button" className="glass-btn" onClick={() => void start()}>Try again</button>
            )}
            <button type="button" className="glass-btn glass-btn--primary" onClick={onUpgrade}>
              Upgrade to Pro
            </button>
          </>
        )}
      </div>
    </div>
  )
}
