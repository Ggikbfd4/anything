import { LegalPage, Fact } from './LegalPage'
import { LEGAL_INFO } from './legalInfo'

const CONTACT = <Fact value={LEGAL_INFO.contactEmail} label="support email" />
const REFUND_WINDOW = <Fact value={LEGAL_INFO.refundWindow} label="voluntary refund window (if any)" />

export default function RefundPolicyPage() {
  return (
    <LegalPage
      page="refund-policy"
      title="Refund Policy"
      intro={(
        <>
          How cancellations, refunds and billing mistakes work for {LEGAL_INFO.productName} Pro
          subscriptions. Payments are processed by Paddle.
        </>
      )}
      sections={[
        {
          id: 'subscription',
          title: '1. Your subscription',
          body: (
            <>
              <p>
                Pro costs <strong>$10 (USD) per month</strong> and renews monthly until you cancel.
                The Free plan costs nothing. Card details are handled by Paddle at checkout and
                never reach the app.
              </p>
              <p>
                Because a subscription is recurring, cancelling stops the next charge. It does not
                automatically refund the current month.
              </p>
            </>
          ),
        },
        {
          id: 'cancel',
          title: '2. How to cancel',
          body: (
            <>
              <p>
                Open the plan dialog in the app (“Manage plan” when you are on Pro) and use
                Paddle's customer portal, or contact {CONTACT}. After cancelling, Pro normally
                stays active until the end of the period you already paid for, then the account
                returns to the Free plan.
              </p>
            </>
          ),
        },
        {
          id: 'refunds',
          title: '3. Refunds',
          body: (
            <>
              <p className="legal-callout">
                The current code has no automatic refund logic and grants no refund guarantee.
                The operator's voluntary refund policy still needs to be approved.
              </p>
              <p>
                If you are entitled to a refund under the operator's policy ({REFUND_WINDOW}) or
                under mandatory consumer law, request it through {CONTACT} or Paddle's buyer
                support. Include the account email, payment date and the reason for the request.
                Approved refunds are returned to the original payment method by Paddle.
              </p>
              <p>
                Nothing in this policy limits statutory rights you have as a consumer, including
                rights for services that were not delivered or were faulty.
              </p>
            </>
          ),
        },
        {
          id: 'billing-errors',
          title: '4. Billing errors',
          body: (
            <>
              <p>
                If you see a duplicate charge, an unexpected renewal, or a charge you do not
                recognise:
              </p>
              <ul>
                <li>First check whether the charge is from an earlier Pro month you did not cancel.</li>
                <li>Contact {CONTACT} with the date, amount and last four digits of the card.</li>
                <li>
                  You can also contact Paddle, the merchant of record shown on the payment
                  receipt, or use the portal link in the app.
                </li>
              </ul>
              <p>
                Verified errors are corrected by refunding or reversing the affected charge.
                Please contact us before starting a chargeback so it can be fixed faster.
              </p>
            </>
          ),
        },
        {
          id: 'free',
          title: '5. Free plan and rewarded ads',
          body: (
            <p>
              The Free plan has no charges. Its downloads can require watching a rewarded ad;
              an ad is not a payment and does not create a refund obligation. If an ad does not
              unlock the download, the app reports the error instead of charging you.
            </p>
          ),
        },
        {
          id: 'contact',
          title: '6. Contact',
          body: (
            <>
              <p>
                Support and refund requests: {CONTACT}. Operator: <Fact value={LEGAL_INFO.operatorName} label="legal entity / operator name" />.
              </p>
              <p>
                Response times and the final refund decision are the operator's responsibility;
                they are not promised by the software.
              </p>
            </>
          ),
        },
      ]}
    />
  )
}
