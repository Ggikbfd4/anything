import { LegalPage, Fact } from './LegalPage'
import { LEGAL_INFO } from './legalInfo'

const ENTITY = <Fact value={LEGAL_INFO.operatorName} label="legal entity / operator name" />
const CONTACT = <Fact value={LEGAL_INFO.contactEmail} label="support email" />
const JURISDICTION = <Fact value={LEGAL_INFO.jurisdiction} label="governing law / jurisdiction" />

export default function TermsPage() {
  return (
    <LegalPage
      page="terms"
      title="Terms of Service"
      intro={(
        <>
          These terms govern your use of {LEGAL_INFO.productName}, a video clipping studio.
          By creating an account or using the service you agree to them. The operator is {ENTITY}.
        </>
      )}
      sections={[
        {
          id: 'who-can-use',
          title: '1. Who can use the service',
          body: (
            <>
              <p>
                You must be old enough to enter a binding contract where you live, and at least 13
                years old. If you use {LEGAL_INFO.productName} for a business, you confirm you may
                accept these terms for it.
              </p>
              <p>
                Google sign-in is available when configured on the deployment.
                You can also create an account using your email address and password.
              </p>
            </>
          ),
        },
        {
          id: 'accounts',
          title: '2. Accounts',
          body: (
            <>
              <p>
                You need an account to process videos. Keep your password and sign-in device secure,
                use accurate information, and tell support promptly if you believe someone else used
                your account. You are responsible for activity under your account.
              </p>
              <p>
                One account is for one person or business. Do not share credentials or resell access
                to the service.
              </p>
            </>
          ),
        },
        {
          id: 'plans',
          title: '3. Plans, prices and billing',
          body: (
            <>
              <p>
                {LEGAL_INFO.productName} has a Free plan and a Pro plan. The current price shown by
                the product is <strong>$10 (USD) per month</strong> for Pro, billed monthly, and
                $0 for the Free plan. Prices are displayed in US dollars and may exclude taxes that
                Paddle collects where required.
              </p>
              <p>
                Payments and subscription billing are handled by <strong>Paddle</strong>, which acts
                as the payment provider and merchant of record for the checkout. The app never
                receives your card details. Pro access is activated only after Paddle confirms the
                payment to our server; it cannot be granted from the browser.
              </p>
              <p>
                Pro renews each month until cancelled. You can cancel or manage the subscription
                from the “Manage plan” flow, which opens Paddle's customer portal. After cancellation,
                Pro access normally continues until the end of the paid period. See the
                <a href="/refund-policy"> Refund Policy</a> for billing questions.
              </p>
            </>
          ),
        },
        {
          id: 'limits',
          title: '4. Free and Pro limits',
          body: (
            <>
              <p>Limits are enforced by the processing server, not only hidden in the interface.</p>
              <ul>
                <li><strong>Free:</strong> 3 or 5 clips per video, the Hormozi, Creator Pop and TikTok Hype caption styles, one rewarded ad per downloaded clip, and projects kept for 30 minutes after completion.</li>
                <li><strong>Pro:</strong> 3, 5, 8 or 10 clips, every caption style, clip editing and re-rendering, downloads without rewarded ads, and projects kept for 24 hours after completion.</li>
              </ul>
              <p>
                Limits, prices and features can change. A change to a paid subscription takes effect
                according to Paddle's notice and renewal rules rather than retroactively.
              </p>
            </>
          ),
        },
        {
          id: 'your-content',
          title: '5. Your content and permissions',
          body: (
            <>
              <p>
                You keep ownership of the videos and other content you upload. You give the operator
                a limited licence to receive, store, transcribe, analyse, crop, caption, render and
                deliver that content only as needed to run the service for you, plus a short
                retention period as described in the <a href="/privacy">Privacy Policy</a>.
              </p>
              <p>
                You must own the video or have permission from its owner and from anyone whose
                voice, face or other personal data appears in it. For YouTube links, you must also
                comply with YouTube's terms. Do not upload content you have no right to process.
              </p>
            </>
          ),
        },
        {
          id: 'ai-output',
          title: '6. AI-generated clips and captions',
          body: (
            <>
              <p>
                Transcription, highlight selection, face/object tracking, speaker grouping and
                caption timing are produced by automated models. They can be wrong, incomplete or
                mis-timed, especially with music, overlapping speech, accents, rare words, low-quality
                audio or unusual framing. Review every clip before publishing it.
              </p>
              <p>
                The service does not guarantee that a clip is accurate, complete, copyright-safe or
                suitable for a particular platform. You are responsible for what you publish.
              </p>
            </>
          ),
        },
        {
          id: 'acceptable-use',
          title: '7. Acceptable use',
          body: (
            <>
              <p>You agree not to:</p>
              <ul>
                <li>upload content that is illegal, infringing, abusive, malicious, or that you lack permission to process;</li>
                <li>upload malware or attempt to break, overload, scrape or reverse engineer the service;</li>
                <li>circumvent plan limits, download gates or paid features;</li>
                <li>use the service to harass, deceive or harm another person;</li>
                <li>resell or redistribute access without the operator's permission.</li>
              </ul>
            </>
          ),
        },
        {
          id: 'availability',
          title: '8. Availability and changes',
          body: (
            <>
              <p>
                Processing runs on a small server queue, so jobs may wait. The service is provided on
                an availability basis and may be interrupted for maintenance, capacity or failures.
                Features may be changed, limited or removed. Nothing here guarantees uninterrupted
                service.
              </p>
              <p>
                Long or unsupported videos can fail. If a job fails, the interface reports it
                honestly; a failed job does not silently become a fake result.
              </p>
            </>
          ),
        },
        {
          id: 'retention',
          title: '9. Downloads and retention',
          body: (
            <>
              <p>
                Finished projects are temporary by default: 30 minutes after completion on Free and
                24 hours on Pro. Download your clips during that window. You can also delete a
                finished project yourself from My Projects. Unfinished job data is removed on the
                server's retention schedule.
              </p>
              <p>
                Rewarded-ad downloads on Free require the ad provider to confirm that an ad was
                completed. If no ad provider is configured, the app says so instead of pretending an
                ad played.
              </p>
            </>
          ),
        },
        {
          id: 'termination',
          title: '10. Termination',
          body: (
            <>
              <p>
                You can stop using the service at any time and sign out. The operator may suspend or
                end access if you break these terms, abuse the service, or create legal or security
                risk. Cancelling a subscription is separate from deleting an account: cancellation
                stops the renewal, while account records remain until deleted.
              </p>
              <p>
                On termination, your processing access ends. Stored projects are removed under the
                retention rules above. Provisions that naturally survive (for example disclaimers,
                liability limits and content permissions) remain.
              </p>
            </>
          ),
        },
        {
          id: 'disclaimer',
          title: '11. Disclaimers',
          body: (
            <p>
              To the maximum extent permitted by law, the service is provided “as is” and “as
              available”, without warranties of any kind, express or implied, including
              merchantability, fitness for a particular purpose, accuracy and non-infringement.
              Nothing in these terms limits rights that consumer law gives you and that cannot be
              excluded.
            </p>
          ),
        },
        {
          id: 'liability',
          title: '12. Limitation of liability',
          body: (
            <>
              <p>
                To the maximum extent permitted by law, the operator and its suppliers are not liable
                for indirect, incidental, special or consequential damages, or for lost profits, lost
                content or lost opportunities arising from the service. Keep your own copy of every
                source video.
              </p>
              <p>
                Where liability cannot be excluded, it is limited to the amount you paid the operator
                for the service in the months before the event giving rise to it, or the minimum the
                law allows. Nothing here excludes liability for fraud, wilful misconduct or anything
                else that cannot legally be excluded.
              </p>
            </>
          ),
        },
        {
          id: 'law',
          title: '13. Governing law and disputes',
          body: (
            <>
              <p>
                These terms are governed by the laws of {JURISDICTION}, without regard to conflict
                rules. Before starting a formal dispute, contact {CONTACT} and allow a reasonable
                time to resolve it.
              </p>
              <p>
                Payment disputes may also be handled through Paddle's buyer support process.
              </p>
            </>
          ),
        },
        {
          id: 'changes',
          title: '14. Changes to these terms',
          body: (
            <p>
              These terms may be updated. The “last updated” date at the top changes when they do,
              and material changes are shown before they take effect where practical. Continuing to
              use the service after a change means you accept the new version.
            </p>
          ),
        },
        {
          id: 'contact',
          title: '15. Contact',
          body: (
            <p>
              Questions about these terms: {CONTACT}. Operator: {ENTITY}
              {LEGAL_INFO.operatorAddress ? `, ${LEGAL_INFO.operatorAddress}` : null}.
            </p>
          ),
        },
      ]}
    />
  )
}
