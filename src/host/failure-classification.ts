/**
 * HTTP failure classes shared by model adapters owned by this package.
 *
 * A 403 is not proof that the account credential is bad: it can be a request
 * refusal or an authorization policy with no useful explanation. Only explicit
 * credential evidence maps to AUTH. Transient 429 capacity stays RATE_LIMIT;
 * QUOTA requires a separate positive exhaustion signal.
 *
 * @module dsh-provider-hub/failure-classification
 */

/** Codes the existing account failover policy may rotate on. */
export const ACCOUNT_FAILOVER_CODES = Object.freeze([
  'QUOTA',
  'AUTH',
  'INVALID_CREDENTIAL',
  'MISSING_CREDENTIAL',
])

const CREDENTIAL_EVIDENCE = /(?:invalid|expired|revoked|missing|bad)[_ .-]?(?:token|access[_ .-]?token|credential|api[_ .-]?key|key)|(?:token|credential|api[_ .-]?key)[_ .-]?(?:invalid|expired|revoked|missing)|invalid[_ .-]?grant|unauthenticated|unauthorized|not[_ .-]?authenticated|insufficient[_ .-]?(?:auth|scope|permission)|missing[_ .-]?scope/i
const REFUSAL_EVIDENCE = /permission[_ .-]?denied|request[_ .-]?refused|\brefusal\b|content[_ .-]?(?:policy|filter)|policy[_ .-]?violation|safety[_ .-]?block/i

function evidenceText(body: any) {
  if (typeof body === 'string') return body
  if (body === undefined || body === null) return ''
  try {
    return JSON.stringify(body)
  } catch {
    return String(body)
  }
}

/**
 * Classify a non-success model-provider HTTP response. The returned code is
 * safe for the existing failover gate: only explicit credential failures can
 * become AUTH, while every uncertain or generic 403 stays non-rotating.
 *
 * @param {number} status HTTP status.
 * @param {unknown} body parsed error object or bounded response text.
 * @returns {'AUTH'|'UPSTREAM_REFUSAL'|'UPSTREAM_AUTHZ_UNKNOWN'|'RATE_LIMIT'|'SERVER'}
 */
export function classifyHttpFailure(status: any, body: any) {
  if (status === 401) return 'AUTH'
  if (status === 429) return 'RATE_LIMIT'
  if (status !== 403) return 'SERVER'
  const evidence = evidenceText(body)
  if (CREDENTIAL_EVIDENCE.test(evidence)) return 'AUTH'
  if (REFUSAL_EVIDENCE.test(evidence)) return 'UPSTREAM_REFUSAL'
  return 'UPSTREAM_AUTHZ_UNKNOWN'
}

/**
 * Whether a classified failure is allowed to rotate credentials under the
 * default account policy. QUOTA is included only when an upstream-positive
 * classifier produced it; status-only 429 never becomes QUOTA.
 */
export function isAccountFailoverCode(code: any) {
  return ACCOUNT_FAILOVER_CODES.includes(code)
}
