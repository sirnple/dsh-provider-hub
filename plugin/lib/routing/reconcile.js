import { usageKey } from "../usage/ledger.js";
import { PI_AI_ENTRY_ID, currentRouteProfile, optionalService, piAiEntry } from "./config.js";
const CATALOG_MODEL_NAME_UPDATES = Object.freeze({
  "opencode-go": Object.freeze({
    "deepseek-v4.1-flash": Object.freeze({ from: "DeepSeek V4.1 Flash 1017", name: "DeepSeek V4.1 Flash 1214" })
  })
});
function catalogNameOverridesFor(provider, profile) {
  if (provider?.catalog === false || Array.isArray(profile?.models) && profile.models.length > 0) return {};
  const updates = CATALOG_MODEL_NAME_UPDATES[provider?.id];
  if (updates === void 0) return {};
  const current = profile?.modelOverrides !== null && typeof profile?.modelOverrides === "object" ? profile.modelOverrides : {};
  const needed = {};
  for (const [id, update] of Object.entries(updates)) {
    const existing = current[id];
    if (existing !== null && typeof existing === "object" && "name" in existing && existing.name !== update.from && existing.name !== update.name) continue;
    if (existing?.name === update.name) continue;
    needed[id] = { ...existing !== null && typeof existing === "object" ? existing : {}, name: update.name };
  }
  return needed;
}
function routeProfileForProvider(provider, ref) {
  const profile = { apiKeyEnv: ref };
  if (typeof provider?.name === "string" && provider.name.length > 0) profile.displayName = provider.name;
  const catalogNames = catalogNameOverridesFor(provider, void 0);
  if (Object.keys(catalogNames).length > 0) profile.modelOverrides = catalogNames;
  if (provider?.catalog === false) {
    if (typeof provider.api === "string" && provider.api.length > 0) profile.api = provider.api;
    if (typeof provider.baseURL === "string" && provider.baseURL.length > 0) profile.baseURL = provider.baseURL;
    if (Array.isArray(provider.models) && provider.models.length > 0) {
      profile.models = provider.models.filter((model) => typeof model?.id === "string" && model.id.length > 0);
    }
  }
  return profile;
}
async function refResolves(ctx, ref) {
  const credentials = optionalService(ctx, "credentials");
  if (typeof credentials?.describe !== "function") return true;
  try {
    const info = await credentials.describe(ref);
    return info === void 0 || info.configured !== false;
  } catch {
    return true;
  }
}
function createRouteReconciler(deps) {
  const chatgptProvider = deps.chatgptProvider ?? "chatgpt";
  const lastRefByProvider = /* @__PURE__ */ new Map();
  const currentRef = (ctx, provider) => {
    const route = currentRouteProfile(piAiEntry(ctx)?.options?.config, provider);
    const ref = typeof route?.apiKeyEnv === "string" && route.apiKeyEnv.length > 0 ? route.apiKeyEnv : void 0;
    const resolved = ref ?? (Array.isArray(provider?.accounts) ? provider.accounts[0]?.ref : void 0);
    if (typeof provider?.id === "string" && typeof resolved === "string" && resolved.length > 0) {
      lastRefByProvider.set(provider.id, resolved);
    }
    return resolved;
  };
  const preferredAccount = (provider) => {
    const accounts = Array.isArray(provider?.accounts) ? provider.accounts : [];
    const usable = accounts.filter((account) => typeof account?.ref === "string" && account.ref.length > 0);
    for (const account of usable) {
      const balance = deps.ledger.getBalance(usageKey(provider.id, account.ref));
      if (balance !== void 0 && balance.ok === true) return account;
    }
    return usable[0];
  };
  const restoreAccount = (provider) => {
    const accounts = (Array.isArray(provider?.accounts) ? provider.accounts : []).filter((account) => typeof account?.ref === "string" && account.ref.length > 0);
    const remembered = lastRefByProvider.get(provider?.id);
    if (typeof remembered === "string") {
      const match = accounts.find((account) => account.ref === remembered);
      if (match !== void 0) return match;
    }
    return preferredAccount(provider);
  };
  const ensureManagedRoutes = async (ctx, config) => {
    const editor = optionalService(ctx, "configEditor");
    if (typeof editor?.edit !== "function" || typeof editor?.entries !== "function") return 0;
    const entry = editor.entries().find((row) => row?.options?.id === PI_AI_ENTRY_ID);
    if (entry === void 0) return 0;
    const repairs = [];
    for (const provider of deps.configuredProviders(config)) {
      if (provider.id === chatgptProvider) continue;
      const accounts = (Array.isArray(provider.accounts) ? provider.accounts : []).filter((account2) => typeof account2?.ref === "string" && account2.ref.length > 0);
      if (accounts.length === 0) continue;
      if (provider.catalog === false && (!Array.isArray(provider.models) || provider.models.length === 0)) continue;
      const route = currentRouteProfile(entry.options?.config, provider);
      const ref = typeof route?.apiKeyEnv === "string" && route.apiKeyEnv.length > 0 ? route.apiKeyEnv : void 0;
      if (route === void 0) {
        const account2 = restoreAccount(provider);
        if (account2 !== void 0) repairs.push({ provider, action: "create", ref: account2.ref });
        continue;
      }
      if (ref === void 0) {
        const account2 = restoreAccount(provider);
        if (account2 !== void 0) repairs.push({ provider, action: "point", ref: account2.ref });
        continue;
      }
      if (await refResolves(ctx, ref)) {
        lastRefByProvider.set(provider.id, ref);
        const unlabelled = typeof provider.name === "string" && provider.name.length > 0 && (typeof route.displayName !== "string" || route.displayName.length === 0);
        const catalogNames = catalogNameOverridesFor(provider, route);
        if (unlabelled || Object.keys(catalogNames).length > 0) {
          repairs.push({ provider, action: unlabelled ? "label" : "catalog-names", ref, catalogNames });
        }
        continue;
      }
      const account = restoreAccount(provider) ?? accounts[0];
      if (account.ref !== ref) {
        repairs.push({ provider, action: "repoint", ref: account.ref, catalogNames: catalogNameOverridesFor(provider, route) });
      }
    }
    if (repairs.length === 0) return 0;
    await editor.edit(entry, (current) => {
      const providers = current !== null && typeof current === "object" && current.providers !== null && typeof current.providers === "object" ? current.providers : {};
      const next = { ...providers };
      for (const { provider, action, ref, catalogNames } of repairs) {
        if (action === "create") {
          next[provider.id] = routeProfileForProvider(provider, ref);
          continue;
        }
        const profile = providers[provider.id] !== null && typeof providers[provider.id] === "object" ? providers[provider.id] : {};
        const labeled = typeof provider.name === "string" && provider.name.length > 0 && (typeof profile.displayName !== "string" || profile.displayName.length === 0) ? { displayName: provider.name } : {};
        const names = catalogNames !== void 0 && Object.keys(catalogNames).length > 0 ? { modelOverrides: { ...profile.modelOverrides !== null && typeof profile.modelOverrides === "object" ? profile.modelOverrides : {}, ...catalogNames } } : {};
        next[provider.id] = action === "label" ? { ...profile, ...labeled, ...names } : { ...profile, ...labeled, ...names, apiKeyEnv: ref };
      }
      return { ...current, providers: next };
    });
    for (const { provider, ref } of repairs) lastRefByProvider.set(provider.id, ref);
    ctx.logger?.warn?.("provider-accounts: repaired " + repairs.length + " llm-pi-ai route(s): " + repairs.map(({ provider, action, ref }) => provider.id + " " + action + " -> " + ref).join(", "));
    return repairs.length;
  };
  return { currentRef, preferredAccount, restoreAccount, ensureManagedRoutes };
}
export {
  CATALOG_MODEL_NAME_UPDATES,
  catalogNameOverridesFor,
  createRouteReconciler,
  routeProfileForProvider
};
