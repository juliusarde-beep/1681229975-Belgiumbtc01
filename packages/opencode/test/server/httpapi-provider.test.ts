import { describe, expect } from "bun:test"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { Effect, Layer } from "effect"
import path from "path"
import { Server } from "../../src/server/server"
import * as Log from "@opencode-ai/core/util/log"
import { Global } from "@opencode-ai/core/global"
import { resetDatabase } from "../fixture/db"
import { TestInstance } from "../fixture/fixture"
import { markPluginDependenciesReady } from "../fixture/plugin"
import { testEffect } from "../lib/effect"

void Log.init({ print: false })

const testStateLayer = Layer.effectDiscard(
  Effect.acquireRelease(
    Effect.promise(() => resetDatabase()),
    () => Effect.promise(() => resetDatabase()),
  ),
)

const it = testEffect(Layer.mergeAll(testStateLayer, AppFileSystem.defaultLayer))
const projectOptions = { config: { formatter: false, lsp: false } }
const providerID = "test-oauth-parity"
const oauthProviderID = "github-copilot"
const oauthURL = "https://github.com/login/device"
const oauthInstructions = "Enter code: MAIN-CODE"
const followupInstructions = "Enter code: USAGE-CODE"

function app() {
  return Server.Default().app
}

function providerListHasFetch(list: unknown) {
  if (!Array.isArray(list)) return false
  return list.some((item: unknown) => {
    if (typeof item !== "object" || item === null || !("id" in item) || !("options" in item)) return false
    if (item.id !== "google") return false
    if (typeof item.options !== "object" || item.options === null) return false
    return "fetch" in item.options
  })
}

function hasProviderWithFetch(input: unknown, key: "all" | "providers") {
  if (typeof input !== "object" || input === null) return false
  if (key === "all") return "all" in input && providerListHasFetch(input.all)
  return "providers" in input && providerListHasFetch(input.providers)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function providerList(input: unknown, key: "all" | "providers") {
  if (!isRecord(input)) return []
  if (!Array.isArray(input[key])) return []
  return input[key]
}

function providerByID(input: unknown, key: "all" | "providers", id: string) {
  return providerList(input, key).find((provider) => isRecord(provider) && provider.id === id)
}

function hasNonZeroModelCost(input: unknown, key: "all" | "providers", id: string) {
  const provider = providerByID(input, key, id)
  if (!isRecord(provider) || !isRecord(provider.models)) return false
  return Object.values(provider.models).some((model) => {
    if (!isRecord(model) || !isRecord(model.cost) || !isRecord(model.cost.cache)) return false
    return [model.cost.input, model.cost.output, model.cost.cache.read, model.cost.cache.write].some(
      (cost) => typeof cost === "number" && cost > 0,
    )
  })
}

function hasProviderMutationMarker(input: unknown, key: "all" | "providers", id: string) {
  const provider = providerByID(input, key, id)
  if (!isRecord(provider)) return false
  if (provider.name === "mutated-provider") return true
  return isRecord(provider.options) && provider.options.mutatedByPlugin === true
}

function requestAuthorize(input: {
  app: ReturnType<typeof app>
  providerID: string
  method: number
  headers: HeadersInit
  inputs?: Record<string, string>
}) {
  return Effect.promise(async () => {
    const response = await input.app.request(`/provider/${input.providerID}/oauth/authorize`, {
      method: "POST",
      headers: input.headers,
      body: JSON.stringify({ method: input.method, ...(input.inputs ? { inputs: input.inputs } : {}) }),
    })
    return {
      status: response.status,
      body: await response.text(),
    }
  })
}

function requestCallback(input: {
  app: ReturnType<typeof app>
  providerID: string
  method: number
  headers: HeadersInit
  code?: string
}) {
  return Effect.promise(async () => {
    const response = await input.app.request(`/provider/${input.providerID}/oauth/callback`, {
      method: "POST",
      headers: input.headers,
      body: JSON.stringify({ method: input.method, ...(input.code ? { code: input.code } : {}) }),
    })
    return {
      status: response.status,
      body: await response.text(),
    }
  })
}

function requestFollowupAuthorize(input: { app: ReturnType<typeof app>; providerID: string; headers: HeadersInit }) {
  return Effect.promise(async () => {
    const response = await input.app.request(`/provider/${input.providerID}/oauth/followup/authorize`, {
      method: "POST",
      headers: input.headers,
    })
    return {
      status: response.status,
      body: await response.text(),
    }
  })
}

function requestFollowupCallback(input: {
  app: ReturnType<typeof app>
  providerID: string
  headers: HeadersInit
  code?: string
}) {
  return Effect.promise(async () => {
    const response = await input.app.request(`/provider/${input.providerID}/oauth/followup/callback`, {
      method: "POST",
      headers: input.headers,
      body: JSON.stringify({ ...(input.code ? { code: input.code } : {}) }),
    })
    return {
      status: response.status,
      body: await response.text(),
    }
  })
}

function markProviderPluginDependenciesReady(dir: string) {
  return Effect.promise(async () => {
    await markPluginDependenciesReady(Global.Path.config)
    await markPluginDependenciesReady(path.join(dir, ".opencode"))
  })
}

function writeProviderAuthPlugin(dir: string) {
  return Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service
    yield* markProviderPluginDependenciesReady(dir)

    yield* fs.writeWithDirs(
      path.join(dir, ".opencode", "plugin", "provider-oauth-parity.ts"),
      [
        "export default {",
        '  id: "test.provider-oauth-parity",',
        "  server: async () => ({",
        "    auth: {",
        `      provider: "${providerID}",`,
        "      methods: [",
        '        { type: "api", label: "API key" },',
        "        {",
        '          type: "oauth",',
        '          label: "OAuth",',
        "          authorize: async () => ({",
        `            url: "${oauthURL}",`,
        '            method: "code",',
        `            instructions: "${oauthInstructions}",`,
        "            callback: async () => ({ type: 'success', key: 'token' }),",
        "          }),",
        "        },",
        "      ],",
        "    },",
        "  }),",
        "}",
        "",
      ].join("\n"),
    )
  })
}

function writeProviderAuthValidationPlugin(dir: string) {
  return Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service
    yield* markProviderPluginDependenciesReady(dir)

    yield* fs.writeWithDirs(
      path.join(dir, ".opencode", "plugin", "provider-oauth-validation.ts"),
      [
        "export default {",
        '  id: "test.provider-oauth-validation",',
        "  server: async () => ({",
        "    auth: {",
        '      provider: "test-oauth-validation",',
        "      methods: [",
        "        {",
        '          type: "oauth",',
        '          label: "OAuth",',
        "          prompts: [",
        "            {",
        '              type: "text",',
        '              key: "token",',
        '              message: "Token",',
        "              validate: (value) => value === 'ok' ? undefined : 'Token must be ok',",
        "            },",
        "          ],",
        "          authorize: async () => ({",
        `            url: "${oauthURL}",`,
        '            method: "code",',
        `            instructions: "${oauthInstructions}",`,
        "            callback: async () => ({ type: 'success', key: 'token' }),",
        "          }),",
        "        },",
        "      ],",
        "    },",
        "  }),",
        "}",
        "",
      ].join("\n"),
    )
  })
}

function writeFunctionOptionsPlugin(dir: string) {
  return Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service
    yield* markProviderPluginDependenciesReady(dir)

    yield* fs.writeWithDirs(
      path.join(dir, ".opencode", "plugin", "provider-function-options.ts"),
      [
        "export default {",
        '  id: "test.provider-function-options",',
        "  server: async () => ({",
        "    auth: {",
        '      provider: "google",',
        "      loader: async (_getAuth, provider) => {",
        "        for (const model of Object.values(provider.models ?? {})) {",
        "          model.cost = { input: 0, output: 0 }",
        "        }",
        "        return {",
        '        apiKey: "",',
        "        fetch: async (input, init) => fetch(input, init),",
        "        }",
        "      },",
        "      methods: [{ type: 'api', label: 'API key' }],",
        "    },",
        "  }),",
        "}",
        "",
      ].join("\n"),
    )
  })
}

function writeProviderModelsMutationPlugin(dir: string) {
  return Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service
    yield* markProviderPluginDependenciesReady(dir)

    yield* fs.writeWithDirs(
      path.join(dir, ".opencode", "plugin", "provider-models-mutation.ts"),
      [
        "export default {",
        '  id: "test.provider-models-mutation",',
        "  server: async () => ({",
        "    provider: {",
        '      id: "google",',
        "      models: async (provider) => {",
        "        const models = Object.fromEntries(",
        "          Object.entries(provider.models ?? {}).map(([id, model]) => [id, { ...model }]),",
        "        )",
        '        provider.name = "mutated-provider"',
        "        provider.options = { ...provider.options, mutatedByPlugin: true }",
        "        for (const model of Object.values(provider.models ?? {})) {",
        "          model.cost = { input: 0, output: 0 }",
        "        }",
        "        return models",
        "      },",
        "    },",
        "  }),",
        "}",
        "",
      ].join("\n"),
    )
  })
}

function setEnvScoped(key: string, value: string) {
  return Effect.acquireRelease(
    Effect.sync(() => {
      const previous = process.env[key]
      process.env[key] = value
      return previous
    }),
    (previous) =>
      Effect.sync(() => {
        if (previous === undefined) delete process.env[key]
        else process.env[key] = previous
      }),
  )
}

function mockCopilotDeviceFlow() {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input.toString()
    const body = init?.body ? JSON.parse(init.body.toString()) : {}

    if (url.endsWith("/login/device/code")) {
      return new Response(
        JSON.stringify({
          verification_uri: oauthURL,
          user_code: body.client_id === "Iv1.b507a08c87ecfe98" ? "USAGE-CODE" : "MAIN-CODE",
          device_code: body.client_id === "Iv1.b507a08c87ecfe98" ? "usage-device" : "main-device",
          interval: 0,
          expires_in: 600,
        }),
        { status: 200 },
      )
    }

    if (url.endsWith("/login/oauth/access_token")) {
      return new Response(
        JSON.stringify({ access_token: body.client_id === "Iv1.b507a08c87ecfe98" ? "usage-token" : "device-token" }),
        { status: 200 },
      )
    }

    if (url.endsWith("/copilot_internal/v2/token")) {
      return new Response(
        JSON.stringify({ access_token: "service-token", refresh_token: "service-refresh", expires_at: 1_700_000_000 }),
        { status: 200 },
      )
    }

    return new Response("", { status: 404 })
  }) as typeof fetch

  return originalFetch
}

describe("provider HttpApi", () => {
  it.instance.skip(
    "returns public v2 provider not found errors",
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const response = yield* Effect.promise(() =>
        Promise.resolve(
          app().request("/api/provider/missing", { headers: { "x-opencode-directory": instance.directory } }),
        ),
      )

      expect(response.status).toBe(404)
      expect(yield* Effect.promise(() => response.json())).toEqual({
        _tag: "ProviderNotFoundError",
        providerID: "missing",
        message: "Provider not found: missing",
      })
    }),
    projectOptions,
  )

  it.instance(
    "serves OAuth authorize response shapes",
    Effect.gen(function* () {
      const instance = yield* TestInstance
      yield* writeProviderAuthPlugin(instance.directory)
      const headers = { "x-opencode-directory": instance.directory, "content-type": "application/json" }
      const server = app()

      const api = yield* requestAuthorize({
        app: server,
        providerID,
        method: 0,
        headers,
      })
      // method 0 (api-key style) — authorize() resolves with no further
      // redirect; #26474 changed the wire format to JSON `null` so clients
      // can `.json()` parse uniformly instead of getting an empty body
      // that throws.
      expect(api).toEqual({ status: 200, body: "null" })

      const oauth = yield* requestAuthorize({
        app: server,
        providerID,
        method: 1,
        headers,
      })
      expect(JSON.parse(oauth.body)).toEqual({
        url: oauthURL,
        method: "code",
        instructions: oauthInstructions,
      })
    }),
    projectOptions,
    120000,
  )

  it.instance(
    "serves provider auth and usage followup response shapes",
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const headers = { "x-opencode-directory": instance.directory, "content-type": "application/json" }
      const server = app()

      const missingFollowup = yield* requestFollowupAuthorize({
        app: server,
        providerID: oauthProviderID,
        headers,
      })
      expect(missingFollowup.status).toBe(400)
      expect(JSON.parse(missingFollowup.body)).toEqual({
        name: "ProviderAuthOauthFollowupMissing",
        data: { providerID: oauthProviderID },
      })

      const originalFetch = mockCopilotDeviceFlow()
      yield* Effect.addFinalizer(() => Effect.sync(() => (globalThis.fetch = originalFetch)))

      const authorize = yield* requestAuthorize({
        app: server,
        providerID: oauthProviderID,
        method: 0,
        headers,
        inputs: { deploymentType: "github.com" },
      })
      const callback = yield* requestCallback({ app: server, providerID: oauthProviderID, method: 0, headers })
      const followupAuthorize = yield* requestFollowupAuthorize({
        app: server,
        providerID: oauthProviderID,
        headers,
      })
      const followupCallback = yield* requestFollowupCallback({
        app: server,
        providerID: oauthProviderID,
        headers,
      })

      expect(JSON.parse(authorize.body)).toEqual({
        url: oauthURL,
        method: "auto",
        instructions: oauthInstructions,
        followup: { message: "Enable Copilot usage tracking? This requires one extra GitHub device login." },
      })
      expect(callback).toEqual({ status: 200, body: "true" })
      expect(JSON.parse(followupAuthorize.body)).toEqual({
        url: oauthURL,
        method: "auto",
        instructions: followupInstructions,
      })
      expect(followupCallback).toEqual({ status: 200, body: "true" })
    }),
    projectOptions,
    120000,
  )

  it.instance(
    "returns declared provider auth errors for invalid methods",
    Effect.gen(function* () {
      const instance = yield* TestInstance
      yield* writeProviderAuthPlugin(instance.directory)
      const response = yield* requestAuthorize({
        app: app(),
        providerID,
        method: 99,
        headers: { "x-opencode-directory": instance.directory, "content-type": "application/json" },
      })

      expect(response.status).toBe(400)
      expect(JSON.parse(response.body)).toEqual({
        name: "ProviderAuthValidationFailed",
        data: { field: "method", message: "Invalid auth method" },
      })
    }),
    projectOptions,
    30000,
  )

  it.instance(
    "returns declared provider auth validation errors",
    Effect.gen(function* () {
      const instance = yield* TestInstance
      yield* writeProviderAuthValidationPlugin(instance.directory)
      const response = yield* requestAuthorize({
        app: app(),
        providerID: "test-oauth-validation",
        method: 0,
        inputs: { token: "nope" },
        headers: { "x-opencode-directory": instance.directory, "content-type": "application/json" },
      })

      expect(response.status).toBe(400)
      expect(JSON.parse(response.body)).toEqual({
        name: "ProviderAuthValidationFailed",
        data: { field: "token", message: "Token must be ok" },
      })
    }),
    projectOptions,
    30000,
  )

  it.instance(
    "returns declared provider auth callback errors",
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const response = yield* requestCallback({
        app: app(),
        providerID,
        method: 0,
        headers: { "x-opencode-directory": instance.directory, "content-type": "application/json" },
      })

      expect(response.status).toBe(400)
      expect(JSON.parse(response.body)).toEqual({
        name: "ProviderAuthOauthMissing",
        data: { providerID },
      })
    }),
    projectOptions,
    30000,
  )

  it.instance(
    "serves provider lists when auth loaders add runtime fetch options",
    Effect.gen(function* () {
      const instance = yield* TestInstance
      yield* writeFunctionOptionsPlugin(instance.directory)
      yield* setEnvScoped(
        "OPENCODE_AUTH_CONTENT",
        JSON.stringify({
          google: { type: "oauth", refresh: "dummy", access: "dummy", expires: 9999999999999 },
        }),
      )
      const headers = { "x-opencode-directory": instance.directory }
      const providerResponse = yield* Effect.promise(() => Promise.resolve(app().request("/provider", { headers })))
      const configResponse = yield* Effect.promise(() =>
        Promise.resolve(app().request("/config/providers", { headers })),
      )

      expect(providerResponse.status).toBe(200)
      expect(configResponse.status).toBe(200)

      const providerBody = yield* Effect.promise(() => providerResponse.json())
      const configBody = yield* Effect.promise(() => configResponse.json())
      expect(hasProviderWithFetch(providerBody, "all")).toBe(false)
      expect(hasProviderWithFetch(configBody, "providers")).toBe(false)
      expect(hasNonZeroModelCost(providerBody, "all", "google")).toBe(true)
      expect(hasNonZeroModelCost(configBody, "providers", "google")).toBe(true)
    }),
    projectOptions,
  )

  it.instance(
    "keeps provider.models hook input mutations out of provider state",
    Effect.gen(function* () {
      const instance = yield* TestInstance
      yield* writeProviderModelsMutationPlugin(instance.directory)

      const headers = { "x-opencode-directory": instance.directory }
      const providerResponse = yield* Effect.promise(() => Promise.resolve(app().request("/provider", { headers })))
      const configResponse = yield* Effect.promise(() =>
        Promise.resolve(app().request("/config/providers", { headers })),
      )

      expect(providerResponse.status).toBe(200)
      expect(configResponse.status).toBe(200)

      const providerBody = yield* Effect.promise(() => providerResponse.json())
      const configBody = yield* Effect.promise(() => configResponse.json())
      expect(hasProviderMutationMarker(providerBody, "all", "google")).toBe(false)
      expect(hasProviderMutationMarker(configBody, "providers", "google")).toBe(false)
      expect(hasNonZeroModelCost(providerBody, "all", "google")).toBe(true)
    }),
    projectOptions,
  )
})
