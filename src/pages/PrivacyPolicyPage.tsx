import { LegalPage, Pending, Fact } from './LegalPage'
import { LEGAL_INFO, RETENTION_FACTS } from './legalInfo'

const CONTACT = <Fact value={LEGAL_INFO.contactEmail} label="privacy contact email" />
const OPERATOR = <Fact value={LEGAL_INFO.operatorName} label="legal entity / operator name" />

export default function PrivacyPolicyPage() {
  return (
    <LegalPage
      page="privacy"
      title="Privacy Policy"
      intro={(
        <>
          What {LEGAL_INFO.productName} collects, why, where it is processed, how long it is kept
          and how to delete it. The operator is {OPERATOR}.
        </>
      )}
      sections={[
        {
          id: 'collected',
          title: '1. What we collect',
          body: (
            <>
              <ul>
                <li><strong>Account:</strong> email address, a bcrypt password hash (never the plain password), account creation date, and the email returned by Google when you use social sign-in.</li>
                <li><strong>Sign-in state:</strong> a signed access token kept in your browser's local storage (<code>clipanything_token</code>). Signing out asks the server to revoke it.</li>
                <li><strong>Uploaded media and its results:</strong> the source video, extracted audio, transcript, caption files, rendered clips, posters, previews, analysis output and the ZIP archive, while the project exists.</li>
                <li><strong>Job details:</strong> source file name and type, chosen format, clip length, caption style, progress and timestamps, completion and expiry time.</li>
                <li><strong>Billing:</strong> plan, subscription status, current period end, cancellation flag, and Paddle customer/subscription identifiers. Card and payment details are handled by Paddle, not stored by the app.</li>
                <li><strong>Rewarded ads (Free downloads):</strong> ad session identifiers bound to your account, job and clip, and whether the provider confirmed the reward.</li>
                <li><strong>Local browser data:</strong> your last studio settings (<code>clipanything.settings.v1</code>) and the app-shell cache used for offline opening. You can clear these in your browser.</li>
              </ul>
              <p>
                The current code contains no third-party analytics or advertising trackers beyond
                the optional rewarded-ad player and the Paddle checkout.
              </p>
            </>
          ),
        },
        {
          id: 'auth',
          title: '2. Google sign-in',
          body: (
            <>
              <p>
                If you choose Google sign-in, you are sent to Google and return with a
                verified email. The app stores that email and the provider name on your
                account. It does not receive your Google password. Google's own privacy
                terms apply to its part of the sign-in.
              </p>
            </>
          ),
        },
        {
          id: 'videos',
          title: '3. Uploaded videos and AI processing',
          body: (
            <>
              <p>
                When you press START, the video is uploaded to the processing server operated for
                this site. There it is processed with FFmpeg, Whisper speech recognition, audio
                analysis, speaker grouping (MFCC clustering), face/object detection and caption
                rendering. Results are written to a job folder and served back to you.
              </p>
              <p>
                Some optional AI tools in the browser (Whisper via Transformers.js, MediaPipe,
                YOLOS and FFmpeg.wasm) run on your device and keep media local. The main clipping
                workflow described above is server-side, not local.
              </p>
              <p>
                This application does not use your uploads to train models. It does not sell your
                videos. Only submit videos you own or are allowed to process, and remember that
                anyone whose face or voice appears may also have privacy rights.
              </p>
            </>
          ),
        },
        {
          id: 'use',
          title: '4. How the data is used',
          body: (
            <ul>
              <li>create and secure your account, and sign you in;</li>
              <li>transcribe, analyse, clip, caption and render your video;</li>
              <li>enforce Free/Pro limits and rewarded-download rules;</li>
              <li>process Paddle payments and manage your subscription;</li>
              <li>keep the service reliable, diagnose failures and prevent abuse;</li>
              <li>comply with legal obligations.</li>
            </ul>
          ),
        },
        {
          id: 'sharing',
          title: '5. Who receives data',
          body: (
            <>
              <p>Data is shared only with services needed to run the product:</p>
              <ul>
                <li><strong>Paddle</strong> for checkout, subscriptions, invoices and the customer portal;</li>
                <li><strong>Google</strong> if you use Google sign-in;</li>
                <li>the <strong>rewarded-ad provider</strong> if you choose an ad-gated download;</li>
                <li><strong>hosting and infrastructure providers</strong> that store the site and run the processing server, under the operator's deployment.</li>
              </ul>
              <p>
                The current code does not sell personal data. The operator may disclose data if
                the law requires it or to protect rights and safety.
              </p>
            </>
          ),
        },
        {
          id: 'storage',
          title: '6. Storage and retention',
          body: (
            <>
              <p>
                Job files live in the server's data directory (SQLite metadata plus per-job
                folders). The defaults in this build are:
              </p>
              <ul>
                <li>completed Free projects: <strong>{RETENTION_FACTS.freeMinutes} minutes</strong> after completion;</li>
                <li>completed Pro projects: <strong>{RETENTION_FACTS.proHours} hours</strong> after completion;</li>
                <li>failed, cancelled or unfinished job folders: up to <strong>{RETENTION_FACTS.unfinishedHours} hours</strong>;</li>
                <li>account and subscription records: until the account is deleted;</li>
                <li>browser token/settings: until you sign out or clear browser storage.</li>
              </ul>
              <p>
                Server operators can configure these windows, so the deployed site may use
                different values. Completed projects are deleted automatically, including their
                source video and generated files.
              </p>
            </>
          ),
        },
        {
          id: 'deletion',
          title: '7. Deletion',
          body: (
            <>
              <p>
                You can delete a finished project from My Projects, and the server removes its
                whole folder and database row. Unfinished projects disappear on the retention
                schedule. Signing out revokes the browser token; clearing site data removes the
                local settings and cache.
              </p>
              <p className="legal-callout">
                This build has no self-service "delete my account" button. Account deletion
                requests need the operator's process: <Pending>account deletion contact and procedure</Pending>.
              </p>
            </>
          ),
        },
        {
          id: 'security',
          title: '8. Security',
          body: (
            <p>
              Passwords are stored only as bcrypt hashes, access tokens are signed and revoked on
              logout, Paddle webhook signatures are verified on the server, and the production site
              is expected to run over HTTPS. No system is perfectly secure; use a unique password
              and report suspected problems to {CONTACT}.
            </p>
          ),
        },
        {
          id: 'transfers',
          title: '9. International transfers',
          body: (
            <p>
              The processing server, Paddle and the OAuth providers may operate in different
              countries. The operator's hosting region and transfer safeguards are
              <Pending>hosting region and transfer mechanism</Pending>.
            </p>
          ),
        },
        {
          id: 'children',
          title: '10. Children',
          body: (
            <p>
              The service is not intended for children under 13. If local law sets a higher age for
              consenting to online services, that age applies. Contact {CONTACT} if a child's data
              was submitted and it will be deleted.
            </p>
          ),
        },
        {
          id: 'rights',
          title: '11. Your rights',
          body: (
            <p>
              Depending on where you live, you may have the right to access, correct, export or
              delete your personal data, to object to or restrict certain processing, or to
              complain to a data-protection authority. Use the project deletion controls for
              project files, and contact {CONTACT} for account-level requests. The operator may
              need to verify that the request belongs to you.
            </p>
          ),
        },
        {
          id: 'changes',
          title: '12. Changes and contact',
          body: (
            <p>
              This policy may change; the date at the top shows the latest version. Questions or
              requests: {CONTACT}. Operator: {OPERATOR}.
              {LEGAL_INFO.operatorAddress ? ` Address: ${LEGAL_INFO.operatorAddress}.` : null}
            </p>
          ),
        },
      ]}
    />
  )
}
