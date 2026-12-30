import { count, usageKey } from "./ledger.js";
const CHATGPT_PROVIDER = "chatgpt";
function nativeAccountLabel(ref, rawLabel, identity) {
  if (identity === void 0) return rawLabel;
  const generic = rawLabel.length === 0 || rawLabel === ref || rawLabel === "Grok Build" || rawLabel === "ChatGPT" || /^Grok Build(?: 账号| account)$/i.test(rawLabel) || /^ChatGPT(?: 账号| account)$/i.test(rawLabel) || /^Grok Build · [0-9a-f]{8}$/i.test(rawLabel) || /^ChatGPT · [0-9a-f]{8}$/i.test(rawLabel);
  return generic ? identity : rawLabel;
}
function balanceSnapshot(entry) {
  if (entry === null || typeof entry !== "object") return entry;
  const wire = { ...entry };
  delete wire.error;
  return wire;
}
function accountSnapshot(provider, account, entry, active, chatgptIdentities) {
  const row = entry ?? {};
  const storedLabel = typeof account.label === "string" && account.label.length > 0 ? account.label : account.ref;
  const lastError = row.lastError !== null && typeof row.lastError === "object" ? { code: typeof row.lastError.code === "string" ? row.lastError.code.slice(0, 80) : "", at: count(row.lastError.at) } : null;
  return {
    providerId: provider.id,
    providerName: typeof provider.name === "string" && provider.name.length > 0 ? provider.name : provider.id,
    ref: account.ref,
    label: nativeAccountLabel(
      account.ref,
      storedLabel,
      provider.id === CHATGPT_PROVIDER ? chatgptIdentities.get(account.ref) : void 0
    ),
    active: active === true,
    requests: count(row.requests),
    failures: count(row.failures),
    switches: count(row.switches),
    input: count(row.input),
    output: count(row.output),
    cacheRead: count(row.cacheRead),
    cacheWrite: count(row.cacheWrite),
    reasoning: count(row.reasoning),
    lastUsedAt: count(row.lastUsedAt) || null,
    lastError,
    days: row.days ?? {},
    models: row.models ?? {}
  };
}
function buildUsageSnapshot(ctx, config, chatgptIdentities, deps) {
  deps.drainAcpEvents();
  const { accounts: ledgerAccounts, balances: ledgerBalances, updatedAt } = deps.ledger.getState();
  const providers = [];
  const accounts = [];
  for (const provider of deps.usageProviders(config)) {
    const activeRef = provider.activeRef ?? deps.currentRef(ctx, provider);
    providers.push({
      id: provider.id,
      name: typeof provider.name === "string" && provider.name.length > 0 ? provider.name : provider.id,
      catalog: provider.catalog !== false,
      balanceKind: deps.balanceKindFor(provider),
      activeRef: activeRef ?? null
    });
    for (const account of Array.isArray(provider.accounts) ? provider.accounts : []) {
      if (typeof account?.ref !== "string" || account.ref.length === 0) continue;
      accounts.push(accountSnapshot(provider, account, ledgerAccounts[usageKey(provider.id, account.ref)], account.ref === activeRef, chatgptIdentities));
    }
  }
  return {
    updatedAt,
    providers,
    accounts,
    balances: Object.fromEntries(Object.entries(ledgerBalances).map(([key, entry]) => [key, balanceSnapshot(entry)]))
  };
}
async function buildUsageSnapshotLive(ctx, config, deps) {
  await deps.refreshGoogleSystemIdentity();
  const chatgptIdentities = /* @__PURE__ */ new Map();
  for (const provider of deps.configuredProviders(config)) {
    if (provider.id !== CHATGPT_PROVIDER) continue;
    for (const account of Array.isArray(provider.accounts) ? provider.accounts : []) {
      const ref = account?.ref;
      if (typeof ref !== "string" || ref.length === 0) continue;
      try {
        chatgptIdentities.set(ref, deps.chatgptAccountIdentity(await deps.readChatGptTokens(ctx, ref)));
      } catch {
      }
    }
  }
  return buildUsageSnapshot(ctx, config, chatgptIdentities, deps);
}
export {
  accountSnapshot,
  balanceSnapshot,
  buildUsageSnapshot,
  buildUsageSnapshotLive,
  nativeAccountLabel
};
