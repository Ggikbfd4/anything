/**
 * Business facts used by the public legal pages.
 *
 * Everything here that is empty could not be found anywhere in the project or
 * its configuration. It is rendered as a visible "to confirm" placeholder
 * instead of being invented. Fill these values in (and review the pages with a
 * lawyer) before publishing.
 */
export const LEGAL_INFO = {
  productName: 'ClipAnything',
  /** Registered company / operator name. Not present in the repository. */
  operatorName: '',
  /** Public support and privacy contact. Not present in the repository. */
  contactEmail: '',
  /** Mailing address, if one is required in the operator's jurisdiction. */
  operatorAddress: '',
  /** Country/state whose law governs the terms. Not present in the repository. */
  jurisdiction: '',
  /** Publication date of the current legal text. */
  effectiveDate: '',
  /** The production domain. The repository contains no production domain. */
  productionDomain: '',
  /** Any refund window the operator grants beyond statutory rights. */
  refundWindow: '',
} as const

export function isFilled(value: string): boolean {
  return value.trim().length > 0
}

export const FREE_PLAN_FACTS = [
  '3 or 5 clips from each video',
  'Hormozi, Creator Pop and TikTok Hype captions',
  'One rewarded ad per downloaded clip',
  'Projects kept for 30 minutes after they finish',
] as const

export const PRO_PLAN_FACTS = [
  '3, 5, 8 or 10 clips from each video',
  'Every caption style in the gallery',
  'Clip editing, trimming and re-rendering',
  'Unlimited downloads without rewarded ads',
  'Projects kept for 24 hours after they finish',
] as const

export const RETENTION_FACTS = {
  freeMinutes: 30,
  proHours: 24,
  unfinishedHours: 24,
} as const
