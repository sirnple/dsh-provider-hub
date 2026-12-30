const ACCOUNT_FAILOVER_CODES = Object.freeze([
  "QUOTA",
  "AUTH",
  "INVALID_CREDENTIAL",
  "MISSING_CREDENTIAL"
]);
const CREDENTIAL_EVIDENCE = /(?:invalid|expired|revoked|missing|bad)[_ .-]?(?:token|access[_ .-]?token|credential|api[_ .-]?key|key)|(?:token|credential|api[_ .-]?key)[_ .-]?(?:invalid|expired|revoked|missing)|invalid[_ .-]?grant|unauthenticated|unauthorized|not[_ .-]?authenticated|insufficient[_ .-]?(?:auth|scope|permission)|missing[_ .-]?scope/i;
const REFUSAL_EVIDENCE = /permission[_ .-]?denied|request[_ .-]?refused|\brefusal\b|content[_ .-]?(?:policy|filter)|policy[_ .-]?violation|safety[_ .-]?block/i;
function evidenceText(body) {
  if (typeof body === "string") return body;
  if (body === void 0 || body === null) return "";
  try {
    return JSON.stringify(body);
  } catch {
    return String(body);
  }
}
function classifyHttpFailure(status, body) {
  if (status === 401) return "AUTH";
  if (status === 429) return "RATE_LIMIT";
  if (status !== 403) return "SERVER";
  const evidence = evidenceText(body);
  if (CREDENTIAL_EVIDENCE.test(evidence)) return "AUTH";
  if (REFUSAL_EVIDENCE.test(evidence)) return "UPSTREAM_REFUSAL";
  return "UPSTREAM_AUTHZ_UNKNOWN";
}
function isAccountFailoverCode(code) {
  return ACCOUNT_FAILOVER_CODES.includes(code);
}
export {
  ACCOUNT_FAILOVER_CODES,
  classifyHttpFailure,
  isAccountFailoverCode
};
