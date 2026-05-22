import { Auth } from "@/auth"
import { Storage } from "@/storage/storage"
import * as Log from "@opencode-ai/core/util/log"
import { serviceUse } from "@/effect/service-use"
import { Context, Effect, Layer } from "effect"
import { createHash } from "node:crypto"
import { getUsageProviderInfo, isUsageProvider, listUsageProviders, type UsageProviderInfo } from "./registry"
import { fetchAntigravityUsageWithAuth } from "./providers/antigravity"
import { fetchClaudeUsage } from "./providers/anthropic"
import { fetchCopilotUsage } from "./providers/github-copilot"
import { fetchChatgptUsageWithAuth } from "./providers/openai"
import type { Snapshot, UsageFetchResult } from "./types"

const log = Log.create({ service: "usage" })
const USAGE_CACHE_TTL_MS = 5 * 60 * 1000

type OAuthAuth = Extract<Auth.Info, { type: "oauth" }>

export type Query = {
  provider?: string
  refresh?: boolean
  showUsageValueMode?: "used" | "remaining"
}

export type Entry = {
  provider: string
  displayName: string
  snapshot: Snapshot
}

export type ProviderError = {
  provider: string
  message: string
}

export type Response = {
  entries: Entry[]
  error?: string
  errors?: ProviderError[]
  mode?: "used" | "remaining"
}

export interface Interface {
  readonly get: (provider: string) => Effect.Effect<Snapshot | null>
  readonly update: (provider: string, update: Partial<Snapshot>) => Effect.Effect<Snapshot>
  readonly clear: (provider: string) => Effect.Effect<void>
  readonly resolveProvider: (input: string) => string | null
  readonly getProviderInfo: (provider: string) => UsageProviderInfo | null
  readonly getAuthenticatedProviders: (auth?: Record<string, Auth.Info>) => Effect.Effect<string[], Auth.AuthError>
  readonly getProviderAuth: (
    provider: string,
    auth?: Record<string, Auth.Info>,
  ) => Effect.Effect<{ key: string; auth: Auth.Info } | null, Auth.AuthError>
  readonly getResponse: (query: Query) => Effect.Effect<Response, Auth.AuthError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Usage") {}
export const use = serviceUse(Service)

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const auth = yield* Auth.Service
    const storage = yield* Storage.Service
    const inflight = new Map<string, Effect.Effect<UsageFetchResult, Auth.AuthError>>()

    const get = Effect.fn("Usage.get")(function* (provider: string) {
      return yield* storage
        .read<Snapshot>(storageKey(provider, yield* activeCacheIdentity(provider)))
        .pipe(Effect.catch(() => Effect.succeed(null)))
    })

    const update = Effect.fn("Usage.update")(function* (provider: string, update: Partial<Snapshot>) {
      return yield* updateCached(provider, yield* activeCacheIdentity(provider), update)
    })

    const writeSnapshot = Effect.fn("Usage.writeSnapshot")(function* (
      provider: string,
      identity: string,
      snapshot: Snapshot,
    ) {
      yield* storage.write(storageKey(provider, identity), snapshot).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            log.debug("usage write failed", { provider, error })
          }),
        ),
      )
    })

    const updateCached = Effect.fn("Usage.updateCached")(function* (
      provider: string,
      identity: string,
      update: Partial<Snapshot>,
    ) {
      const existing = yield* storage
        .read<Snapshot>(storageKey(provider, identity))
        .pipe(Effect.catch(() => Effect.succeed(null)))
      const snapshot: Snapshot = {
        primary: update.primary !== undefined ? update.primary : (existing?.primary ?? null),
        secondary: update.secondary !== undefined ? update.secondary : (existing?.secondary ?? null),
        tertiary: update.tertiary !== undefined ? update.tertiary : (existing?.tertiary ?? null),
        credits: update.credits !== undefined ? update.credits : (existing?.credits ?? null),
        planType: update.planType !== undefined ? update.planType : (existing?.planType ?? null),
        updatedAt: update.updatedAt ?? Date.now(),
      }

      yield* writeSnapshot(provider, identity, snapshot)

      return snapshot
    })

    const clear = Effect.fn("Usage.clear")(function* (provider: string) {
      const keys = yield* storage.list(["usage", provider]).pipe(Effect.catch(() => Effect.succeed<string[][]>([])))
      yield* Effect.all(
        keys.map((key) => storage.remove(key)),
        { concurrency: "unbounded" },
      ).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            log.debug("usage clear failed", { provider, error })
          }),
        ),
      )
    })

    const resolveProvider = (input: string) => {
      const normalized = input.trim().toLowerCase()
      if (isUsageProvider(normalized)) return normalized
      return null
    }

    const getProviderInfo = (provider: string) => getUsageProviderInfo(provider)

    const getAuthenticatedProviders = Effect.fn("Usage.getAuthenticatedProviders")(function* (
      input?: Record<string, Auth.Info>,
    ) {
      const entries = input ?? (yield* auth.all())
      return listUsageProviders()
        .filter((provider) =>
          provider.authKeys.some((key) => {
            const providerAuth = entries[key]
            if (!providerAuth) return false
            if (provider.requiresOAuth && providerAuth.type !== "oauth") return false
            return true
          }),
        )
        .map((provider) => provider.id)
    })

    const getProviderAuth = Effect.fn("Usage.getProviderAuth")(function* (
      provider: string,
      input?: Record<string, Auth.Info>,
    ) {
      const info = getUsageProviderInfo(provider)
      if (!info) return null
      const entries = input ?? (yield* auth.all())

      for (const key of info.authKeys) {
        const providerAuth = entries[key]
        if (!providerAuth) continue
        return { key, auth: providerAuth }
      }

      return null
    })

    const activeCacheIdentity = Effect.fn("Usage.activeCacheIdentity")(function* (provider: string) {
      const authEntry = yield* getProviderAuth(provider).pipe(Effect.catch(() => Effect.succeed(null)))
      if (!authEntry) return "manual"
      return cacheIdentity(provider, authEntry.key, authEntry.auth) ?? "manual"
    })

    const fetchProviderUsageUncached = Effect.fn("Usage.fetchProviderUsageUncached")(function* (input: {
      provider: string
      isCopilot: boolean
      accessToken: string
      usageToken: string
      oauth: OAuthAuth
      authKey: string
    }) {
      const result = yield* Effect.promise(() => {
        if (input.provider === "openai") {
          return fetchChatgptUsageWithAuth(input.authKey, input.oauth)
        }
        if (input.provider === "google") {
          return fetchAntigravityUsageWithAuth(input.authKey, input.oauth)
        }
        if (input.isCopilot) {
          return fetchCopilotUsage({
            access: input.accessToken,
            refresh: input.oauth.refresh,
            usage: input.usageToken,
            enterpriseUrl: input.oauth.enterpriseUrl,
          })
        }
        if (input.provider === "anthropic") {
          return fetchClaudeUsage(input.authKey, input.oauth)
        }
        return Promise.resolve({
          snapshot: null,
          error: `${input.provider} usage is not supported`,
        })
      })

      if (!result.auth) return result
      return yield* auth.set(result.auth.key, result.auth.info).pipe(
        Effect.as(result),
        Effect.catch((error) =>
          Effect.succeed({
            ...result,
            error: [result.error, `Failed to persist refreshed auth: ${error.message}`].filter(Boolean).join("\n"),
          }),
        ),
      )
    })

    const fetchProviderUsage = Effect.fn("Usage.fetchProviderUsage")(function* (input: {
      provider: string
      isCopilot: boolean
      accessToken: string
      usageToken: string
      oauth: OAuthAuth
      authKey: string
      cacheIdentity: string
    }) {
      const key = `${input.provider}:${input.cacheIdentity}`
      const existing = inflight.get(key)
      if (existing) return yield* existing

      let task: Effect.Effect<UsageFetchResult, Auth.AuthError>
      task = yield* Effect.cached(
        fetchProviderUsageUncached(input).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (inflight.get(key) === task) inflight.delete(key)
            }),
          ),
        ),
      )
      inflight.set(key, task)
      return yield* task
    })

    const fetchEntry = Effect.fn("Usage.fetchEntry")(function* (
      provider: string,
      entries: Record<string, Auth.Info>,
      refresh: boolean,
    ) {
      const errors: string[] = []
      const providerErrors: ProviderError[] = []
      const pushError = (message: string) => {
        errors.push(message)
        providerErrors.push({ provider, message })
      }

      const info = getProviderInfo(provider)
      if (!info) {
        pushError(`Provider "${provider}" does not support usage tracking.`)
        return { provider, entry: null, errors, providerErrors }
      }

      const authEntry = yield* getProviderAuth(provider, entries)
      if (!authEntry) {
        pushError(`Not authenticated with ${info.displayName}. Run: opencode auth login`)
        return { provider, entry: null, errors, providerErrors }
      }

      const oauth = authEntry.auth.type === "oauth" ? authEntry.auth : null
      if (info.requiresOAuth && !oauth) {
        pushError(info.oauthRequiredMessage ?? `${info.displayName} usage requires OAuth credentials.`)
        return { provider, entry: null, errors, providerErrors }
      }
      if (!oauth) {
        pushError(`Missing OAuth access token for ${info.displayName}.`)
        return { provider, entry: null, errors, providerErrors }
      }

      const isCopilot = provider === "github-copilot"
      const isAntigravity = provider === "google"
      const accessToken = oauth.access
      if (!accessToken && !isAntigravity) {
        pushError(`Missing OAuth access token for ${info.displayName}.`)
        return { provider, entry: null, errors, providerErrors }
      }

      if (isCopilot && !oauth.usage) {
        pushError("Copilot usage requires a GitHub OAuth device token. Run: opencode auth login")
        return { provider, entry: null, errors, providerErrors }
      }

      const usageToken = isCopilot ? (oauth.usage ?? "") : accessToken
      if (!usageToken && !isAntigravity) {
        pushError(`Missing OAuth access token for ${info.displayName}.`)
        return { provider, entry: null, errors, providerErrors }
      }

      const initialCacheIdentity = cacheIdentity(provider, authEntry.key, oauth)
      if (!initialCacheIdentity) {
        pushError(`Missing OAuth access token for ${info.displayName}.`)
        return { provider, entry: null, errors, providerErrors }
      }

      const cached = yield* storage
        .read<Snapshot>(storageKey(provider, initialCacheIdentity))
        .pipe(Effect.catch(() => Effect.succeed(null)))
      const stale = !cached || Date.now() - cached.updatedAt > USAGE_CACHE_TTL_MS
      const snapshot = yield* Effect.gen(function* () {
        if (!refresh && !stale) return cached

        const fetched = yield* fetchProviderUsage({
          provider,
          isCopilot,
          accessToken,
          usageToken,
          oauth,
          authKey: authEntry.key,
          cacheIdentity: initialCacheIdentity,
        })
        const fetchedSnapshot = fetched.snapshot
        const detail = fetched.error ?? `Unable to refresh usage data for ${info.displayName}.`
        const nextCacheIdentity = fetched.auth
          ? (cacheIdentity(provider, fetched.auth.key, fetched.auth.info) ?? initialCacheIdentity)
          : initialCacheIdentity

        if (fetched.error) {
          if (cached) {
            if (nextCacheIdentity !== initialCacheIdentity) yield* writeSnapshot(provider, nextCacheIdentity, cached)
            pushError(`${detail} Showing cached results.`)
            return cached
          }
          if (fetchedSnapshot) {
            pushError(detail)
            return yield* updateCached(provider, nextCacheIdentity, fetchedSnapshot)
          }
          pushError(detail)
          return null
        }

        if (!fetchedSnapshot) {
          if (cached) {
            pushError(`${detail} Showing cached results.`)
            return cached
          }
          pushError(detail)
          return null
        }

        return yield* updateCached(provider, nextCacheIdentity, fetchedSnapshot)
      })

      if (!snapshot) return { provider, entry: null, errors, providerErrors }

      return {
        provider,
        entry: { provider, displayName: info.displayName, snapshot },
        errors,
        providerErrors,
      }
    })

    const getResponse = Effect.fn("Usage.getResponse")(function* (query: Query) {
      const providerInput = query.provider?.trim()
      const refresh = query.refresh ?? false
      const mode = query.showUsageValueMode
      const resolved = providerInput ? resolveProvider(providerInput) : null
      if (providerInput && !resolved) {
        return {
          entries: [],
          error: `Unknown provider: "${providerInput}"`,
          ...(mode ? { mode } : {}),
        }
      }

      const entries = yield* auth.all()
      const providers = resolved ? [resolved] : yield* getAuthenticatedProviders(entries)
      if (providers.length === 0) {
        return {
          entries: [],
          error: "No OAuth providers with usage tracking are authenticated. Run: opencode auth login",
          ...(mode ? { mode } : {}),
        }
      }

      const results = yield* Effect.all(
        providers.map((provider) => fetchEntry(provider, entries, refresh)),
        { concurrency: providers.length },
      )
      const usageEntries = results.flatMap((result) => (result.entry ? [result.entry] : []))
      const errors = results.flatMap((result) => result.errors)
      const providerErrors = results.flatMap((result) => result.providerErrors)

      return {
        entries: usageEntries,
        ...(errors.length > 0 ? { error: errors.join("\n") } : {}),
        ...(providerErrors.length > 0 ? { errors: providerErrors } : {}),
        ...(mode ? { mode } : {}),
      }
    })

    return Service.of({
      get,
      update,
      clear,
      resolveProvider,
      getProviderInfo,
      getAuthenticatedProviders,
      getProviderAuth,
      getResponse,
    })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(Auth.defaultLayer), Layer.provide(Storage.defaultLayer))

function storageKey(provider: string, identity: string): string[] {
  return ["usage", provider, identity]
}

function cacheIdentity(provider: string, authKey: string, auth: Auth.Info) {
  if (auth.type !== "oauth") return null
  return fingerprint(
    [
      provider,
      authKey,
      auth.accountId ?? "",
      auth.enterpriseUrl ?? "",
      auth.access,
      provider === "github-copilot" ? (auth.usage ?? "") : auth.access,
      auth.refresh,
    ].join("\u0000"),
  )
}

function fingerprint(value: string) {
  return createHash("sha256").update(value).digest("hex")
}

export * as Usage from "./usage"
