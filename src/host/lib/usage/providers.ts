/**
 * Provider rows visible to the usage surface: configured model providers plus
 * rows backed by the Agent account stores (Antigravity, Grok Build and the
 * external CLI agents). The catalog accepts the Agent-store readers as
 * dependencies so this typed module stays free of hand-written plugin imports.
 */

export interface UsageProviderCatalogDeps {
  configuredProviders(config: any): any[]
  listGoogleUsageAccounts(): Array<Record<string, any>>
  loadGrokUsageStore(): { enabled?: boolean; accounts: Array<Record<string, any>> }
  listExternalAgentUsageProviders(): any[]
  googleAgentProvider: string
}

export interface UsageProviderCatalog {
  agentUsageProviders(): any[]
  usageProviders(config: any): any[]
}

export function createUsageProviderCatalog(deps: UsageProviderCatalogDeps): UsageProviderCatalog {
  const agentUsageProviders = (): any[] => {
    const providers: any[] = []
    try {
      const accounts = deps.listGoogleUsageAccounts()
      const activeRef = (accounts.find(account => account.active) ?? accounts[0])?.ref
      if (activeRef !== undefined) providers.push({
        id: deps.googleAgentProvider,
        name: 'Antigravity',
        catalog: false,
        balanceKind: deps.googleAgentProvider,
        activeRef,
        accounts,
        usageOnly: true,
      })
    } catch {
    }
    try {
      const store = deps.loadGrokUsageStore()
      if (store.enabled !== false) {
        const active = store.accounts.find(account => account.active) ?? store.accounts[0]
        if (active !== undefined) {
          const accounts = store.accounts.map(account => ({
            id: account.id,
            ref: account.usageRef,
            label: account.label,
            active: account === active,
          }))
          providers.push({
            id: 'grok-build',
            name: 'Grok Build',
            catalog: false,
            balanceKind: 'grok-build',
            activeRef: active.usageRef,
            accounts,
            usageOnly: true,
          })
        }
      }
    } catch {
    }
    try {
      for (const provider of deps.listExternalAgentUsageProviders()) {
        providers.push(provider)
      }
    } catch {
    }
    return providers
  }
  const usageProviders = (config: any): any[] => [...deps.configuredProviders(config), ...agentUsageProviders()]
  return { agentUsageProviders, usageProviders }
}
