import type { ReactNode } from 'react'
import { pageForPath, useCurrentPath } from './routes'
import PricingPage from '../pages/PricingPage'
import TermsPage from '../pages/TermsPage'
import RefundPolicyPage from '../pages/RefundPolicyPage'
import PrivacyPolicyPage from '../pages/PrivacyPolicyPage'

/**
 * Chooses the public page or the studio for the current path. The studio is
 * passed in so the production entry still owns and mounts it directly.
 */
export default function Root({ studio }: { studio: ReactNode }) {
  const path = useCurrentPath()

  switch (pageForPath(path)) {
    case 'pricing':
      return <PricingPage />
    case 'terms':
      return <TermsPage />
    case 'refund-policy':
      return <RefundPolicyPage />
    case 'privacy':
      return <PrivacyPolicyPage />
    default:
      return <>{studio}</>
  }
}
