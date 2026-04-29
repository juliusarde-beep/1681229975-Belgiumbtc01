export type UsageProviderInfo = {
  authKeys: readonly string[]
  displayName: string
  oauthRequiredMessage?: string
  requiresOAuth: boolean
}

// Providers are listed in alphabetical order by company name. Display order
// follows this declaration order end-to-end (see usage/usage.ts getAuthenticatedProviders
// and the HttpApi usage handler response mapping, both preserve order).
export const usageProviders = {
  anthropic: {
    authKeys: ["anthropic"],
    displayName: "Anthropic Claude",
    oauthRequiredMessage:
      "Claude usage requires Anthropic OAuth credentials. Anthropic API key auth cannot access Claude usage; authenticate with an OAuth-capable Claude plugin.",
    requiresOAuth: true,
  },
  "github-copilot": {
    authKeys: ["github-copilot"],
    displayName: "GitHub Copilot",
    requiresOAuth: true,
  },
  google: {
    authKeys: ["google"],
    displayName: "Google Antigravity",
    oauthRequiredMessage:
      "Google Antigravity usage requires OAuth credentials. API key auth cannot access Antigravity usage; authenticate with an OAuth-capable Antigravity auth plugin.",
    requiresOAuth: true,
  },
  openai: {
    authKeys: ["openai"],
    displayName: "OpenAI ChatGPT",
    requiresOAuth: true,
  },
} as const

export type UsageProviderId = keyof typeof usageProviders

export function isUsageProvider(provider: string): provider is UsageProviderId {
  return Object.hasOwn(usageProviders, provider)
}

export function getUsageProviderInfo(provider: string): UsageProviderInfo | null {
  if (!isUsageProvider(provider)) return null
  return usageProviders[provider]
}

export function listUsageProviders(): Array<{ id: UsageProviderId } & UsageProviderInfo> {
  const providers = Object.keys(usageProviders) as UsageProviderId[]
  return providers.map((id) => ({ id, ...usageProviders[id] }))
}
