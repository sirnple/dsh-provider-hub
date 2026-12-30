function createUsageProviderCatalog(deps) {
  const agentUsageProviders = () => {
    const providers = [];
    try {
      const accounts = deps.listGoogleUsageAccounts();
      const activeRef = (accounts.find((account) => account.active) ?? accounts[0])?.ref;
      if (activeRef !== void 0) providers.push({
        id: deps.googleAgentProvider,
        name: "Antigravity",
        catalog: false,
        balanceKind: deps.googleAgentProvider,
        activeRef,
        accounts,
        usageOnly: true
      });
    } catch {
    }
    try {
      const store = deps.loadGrokUsageStore();
      const active = store.accounts.find((account) => account.active) ?? store.accounts[0];
      if (active !== void 0) {
        const accounts = store.accounts.map((account) => ({
          id: account.id,
          ref: account.usageRef,
          label: account.label,
          active: account === active
        }));
        providers.push({
          id: "grok-build",
          name: "Grok Build",
          catalog: false,
          balanceKind: "grok-build",
          activeRef: active.usageRef,
          accounts,
          usageOnly: true
        });
      }
    } catch {
    }
    try {
      for (const provider of deps.listExternalAgentUsageProviders()) {
        providers.push(provider);
      }
    } catch {
    }
    return providers;
  };
  const usageProviders = (config) => [...deps.configuredProviders(config), ...agentUsageProviders()];
  return { agentUsageProviders, usageProviders };
}
export {
  createUsageProviderCatalog
};
