import { afterEach, describe, expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import type { Snapshot } from "../../src/usage/types"
import { fetchChatgptUsage } from "../../src/usage/providers/openai"
import { fetchClaudeUsage } from "../../src/usage/providers/anthropic"
import { Usage } from "../../src/usage/usage"
import type { Auth } from "../../src/auth"
import { Global } from "@opencode-ai/core/global"
import * as Log from "@opencode-ai/core/util/log"
import { Server } from "../../src/server/server"
import { iife } from "../../src/util/iife"
import { makeRuntime } from "../../src/effect/run-service"
import { provideTestInstance } from "../fixture/fixture"

Log.init({ print: false })
const app = Server.Default().app
const usage = makeRuntime(Usage.Service, Usage.defaultLayer)

const clearUsage = (provider: string) => usage.runPromise((svc) => svc.clear(provider))
const getUsage = (provider: string) => usage.runPromise((svc) => svc.get(provider))
const updateUsage = (provider: string, update: Partial<Snapshot>) =>
  usage.runPromise((svc) => svc.update(provider, update))

function authFile() {
  return path.join(Global.Path.data, "auth.json")
}

function antigravityAccountsFile() {
  return path.join(Global.Path.config, "antigravity-accounts.json")
}

function assertTestDataPath() {
  if (Global.Path.data.includes("opencode-test-data-")) return
  throw new Error(`Refusing to mutate non-test auth path: ${Global.Path.data}`)
}

async function writeAuthJson(entries: Record<string, Auth.Info>): Promise<void> {
  assertTestDataPath()
  await fs.mkdir(Global.Path.data, { recursive: true })
  await fs.writeFile(authFile(), JSON.stringify(entries), { mode: 0o600 })
}

async function writeAntigravityAccountsJson(content: unknown): Promise<void> {
  assertTestDataPath()
  await fs.mkdir(Global.Path.config, { recursive: true })
  await fs.writeFile(antigravityAccountsFile(), JSON.stringify(content), { mode: 0o600 })
}

async function clearAuthJson(): Promise<void> {
  assertTestDataPath()
  await fs.rm(authFile(), { force: true })
  await fs.rm(antigravityAccountsFile(), { force: true })
}

afterEach(async () => {
  await clearAuthJson()
})
const authHeader = iife(() => {
  const password = process.env.OPENCODE_SERVER_PASSWORD
  if (!password) return null
  const username = process.env.OPENCODE_SERVER_USERNAME ?? "opencode"
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`
})

function request(path: string, init?: RequestInit) {
  return requestApp(app, path, init)
}

type RequestApp = {
  request: (path: string, init?: RequestInit) => Response | Promise<Response>
}

function requestApp(app: RequestApp, path: string, init?: RequestInit) {
  if (!authHeader) return app.request(path, init)
  const headers = new Headers(init?.headers ?? {})
  headers.set("Authorization", authHeader)
  return app.request(path, {
    ...init,
    headers,
  })
}

const openaiUsageResponse = {
  plan_type: "plus",
  rate_limit: {
    allowed: true,
    limit_reached: false,
    primary_window: {
      used_percent: 10,
      limit_window_seconds: 5 * 60 * 60,
      reset_after_seconds: 60,
      reset_at: 1_700_000_000,
    },
    secondary_window: {
      used_percent: 25,
      limit_window_seconds: 7 * 24 * 60 * 60,
      reset_after_seconds: 120,
      reset_at: 1_700_604_800,
    },
  },
  credits: {
    has_credits: true,
    unlimited: false,
    balance: "12.34",
  },
}

function cachedOpenaiSnapshot(): Snapshot {
  return {
    primary: { usedPercent: 10, windowMinutes: 300, resetsAt: 1_700_000_000 },
    secondary: null,
    tertiary: null,
    credits: null,
    planType: "plus",
    updatedAt: Date.now(),
  }
}

async function withInstance(run: () => Promise<void>) {
  await provideTestInstance({ directory: process.cwd(), fn: run })
}

describe("/usage", () => {
  test("returns openai usage with org header", async () => {
    const originalFetch = globalThis.fetch
    const accountId = "acct_123"
    const seen = { accountId: "" }

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString()
      if (url === "https://chatgpt.com/backend-api/wham/usage") {
        const headers = new Headers(init?.headers ?? {})
        seen.accountId = headers.get("ChatGPT-Account-Id") ?? ""
        return Promise.resolve(new Response(JSON.stringify(openaiUsageResponse), { status: 200 }))
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      const result = await fetchChatgptUsage("codex-token", accountId)
      const snapshot = result.snapshot
      expect(snapshot?.primary?.usedPercent).toBe(10)
      expect(snapshot?.secondary?.usedPercent).toBe(25)
      expect(seen.accountId).toBe(accountId)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("refresh=false uses cache without calling fetch", async () => {
    const originalFetch = globalThis.fetch
    const calls = { count: 0 }

    await writeAuthJson({
      openai: {
        type: "oauth",
        access: "codex-token",
        refresh: "codex-refresh",
        expires: 0,
      },
    })

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = input.toString()
      if (url === "https://chatgpt.com/backend-api/wham/usage") {
        calls.count += 1
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await clearUsage("openai")
        await updateUsage("openai", cachedOpenaiSnapshot())

        const response = await request("/usage?provider=openai&refresh=false")
        expect(response.status).toBe(200)
        const body = (await response.json()) as { entries: Array<{ snapshot: { planType: string | null } }> }
        expect(body.entries.length).toBe(1)
        expect(body.entries[0].snapshot.planType).toBe("plus")
        expect(calls.count).toBe(0)
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("cached usage is scoped to the authenticated token", async () => {
    const originalFetch = globalThis.fetch
    const calls = { count: 0 }

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString()
      if (url === "https://chatgpt.com/backend-api/wham/usage") {
        calls.count += 1
        const headers = new Headers(init?.headers ?? {})
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ...openaiUsageResponse,
              plan_type: headers.get("Authorization") === "Bearer token-b" ? "pro" : "plus",
            }),
            { status: 200 },
          ),
        )
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await clearUsage("openai")
        await writeAuthJson({
          openai: {
            type: "oauth",
            access: "token-a",
            refresh: "refresh-a",
            expires: 0,
          },
        })

        const first = await request("/usage?provider=openai&refresh=false")
        expect(first.status).toBe(200)
        const firstBody = (await first.json()) as { entries: Array<{ snapshot: { planType: string | null } }> }
        expect(firstBody.entries[0].snapshot.planType).toBe("plus")

        await writeAuthJson({
          openai: {
            type: "oauth",
            access: "token-b",
            refresh: "refresh-b",
            expires: 0,
          },
        })

        const second = await request("/usage?provider=openai&refresh=false")
        expect(second.status).toBe(200)
        const secondBody = (await second.json()) as { entries: Array<{ snapshot: { planType: string | null } }> }
        expect(secondBody.entries[0].snapshot.planType).toBe("pro")
        expect(calls.count).toBe(2)
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("openai usage refreshes expired oauth before fetching", async () => {
    const originalFetch = globalThis.fetch
    const calls = {
      token: 0,
      usage: 0,
    }

    await writeAuthJson({
      openai: {
        type: "oauth",
        access: "expired-token",
        refresh: "openai-refresh",
        expires: 1,
      },
    })

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString()
      if (url === "https://auth.openai.com/oauth/token") {
        calls.token += 1
        return Promise.resolve(
          new Response(
            JSON.stringify({
              access_token: "new-openai-token",
              refresh_token: "new-openai-refresh",
              expires_in: 3600,
            }),
            { status: 200 },
          ),
        )
      }
      if (url === "https://chatgpt.com/backend-api/wham/usage") {
        calls.usage += 1
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer new-openai-token")
        return Promise.resolve(new Response(JSON.stringify(openaiUsageResponse), { status: 200 }))
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await clearUsage("openai")
        const response = await request("/usage?provider=openai&refresh=true")
        expect(response.status).toBe(200)
        const body = (await response.json()) as { entries: Array<{ provider: string; snapshot: Snapshot }> }
        expect(body.entries[0].provider).toBe("openai")
        expect(body.entries[0].snapshot.primary?.usedPercent).toBe(10)
        expect(calls).toEqual({ token: 1, usage: 1 })

        const auth = JSON.parse(await fs.readFile(authFile(), "utf8")) as Record<string, Auth.Info>
        expect(auth.openai).toMatchObject({
          type: "oauth",
          access: "new-openai-token",
          refresh: "new-openai-refresh",
        })
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("usage route returns cached response shape", async () => {
    await writeAuthJson({
      openai: {
        type: "oauth",
        access: "codex-token",
        refresh: "codex-refresh",
        expires: 0,
      },
    })

    await withInstance(async () => {
      await clearUsage("openai")
      await updateUsage("openai", cachedOpenaiSnapshot())

      const response = await request("/usage?provider=openai&refresh=%20FALSE%20")
      const text = await response.text()
      if (response.status !== 200) throw new Error(text)
      expect(response.status).toBe(200)
      expect(JSON.parse(text)).toEqual({
        entries: [
          {
            provider: "openai",
            displayName: "OpenAI ChatGPT",
            snapshot: await getUsage("openai"),
          },
        ],
      })
    })
  })

  test("usage route refresh updates provider auth", async () => {
    const originalFetch = globalThis.fetch
    const calls = {
      token: 0,
      usage: 0,
    }
    await writeAuthJson({
      anthropic: {
        type: "oauth",
        access: "expired-claude-token",
        refresh: "claude-refresh",
        expires: 1,
      },
    })

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString()
      if (url === "https://platform.claude.com/v1/oauth/token") {
        calls.token += 1
        return Promise.resolve(
          new Response(
            JSON.stringify({
              access_token: "new-claude-token",
              refresh_token: "new-claude-refresh",
              expires_in: 3600,
            }),
            { status: 200 },
          ),
        )
      }
      if (url === "https://api.anthropic.com/api/oauth/usage") {
        calls.usage += 1
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer new-claude-token")
        return Promise.resolve(
          new Response(
            JSON.stringify({
              five_hour: { utilization: 25, resets_at: null },
              seven_day: null,
              extra_usage: { is_enabled: false },
            }),
            { status: 200 },
          ),
        )
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await clearUsage("anthropic")
        const response = await request("/usage?provider=anthropic&refresh=true")
        expect(response.status).toBe(200)
        const body = (await response.json()) as { entries: Array<{ provider: string; snapshot: Snapshot }> }
        expect(body.entries[0].provider).toBe("anthropic")
        expect(body.entries[0].snapshot.primary?.usedPercent).toBe(25)
        expect(calls).toEqual({ token: 1, usage: 1 })

        const auth = JSON.parse(await fs.readFile(authFile(), "utf8")) as Record<string, Auth.Info>
        expect(auth.anthropic).toMatchObject({
          type: "oauth",
          access: "new-claude-token",
          refresh: "new-claude-refresh",
        })
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("missing auth suggests login command", async () => {
    await writeAuthJson({})

    await withInstance(async () => {
      const response = await request("/usage?provider=openai")
      expect(response.status).toBe(200)
      const body = (await response.json()) as { error?: string }
      expect(body.error).toContain("opencode auth login")
      expect(body.error).not.toContain("opencode auth add")
    })
  })

  test("anthropic API key auth reports OAuth usage requirement", async () => {
    await writeAuthJson({
      anthropic: {
        type: "api",
        key: "anthropic-api-key",
      },
    })

    await withInstance(async () => {
      const response = await request("/usage?provider=anthropic")
      expect(response.status).toBe(200)
      const body = (await response.json()) as { error?: string }
      expect(body.error).toContain("Claude usage requires Anthropic OAuth credentials")
      expect(body.error).toContain("API key auth cannot access Claude usage")
      expect(body.error).toContain("OAuth-capable Claude plugin")
    })
  })

  test("google API key auth reports Antigravity OAuth usage requirement", async () => {
    await writeAuthJson({
      google: {
        type: "api",
        key: "google-api-key",
      },
    })

    await withInstance(async () => {
      const response = await request("/usage?provider=google")
      expect(response.status).toBe(200)
      const body = (await response.json()) as { error?: string }
      expect(body.error).toContain("Google Antigravity usage requires OAuth credentials")
      expect(body.error).toContain("API key auth cannot access Antigravity usage")
      expect(body.error).toContain("OAuth-capable Antigravity auth plugin")
    })
  })

  test("usage route reads Google Antigravity OAuth from auth json", async () => {
    const originalFetch = globalThis.fetch
    const calls = { quota: 0 }
    const reset = "2026-05-22T00:00:00.000Z"

    await writeAuthJson({
      google: {
        type: "oauth",
        access: "antigravity-token",
        refresh: "antigravity-refresh|project-123",
        expires: 0,
      },
    })

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString()
      if (url === "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels") {
        calls.quota += 1
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer antigravity-token")
        expect(init?.body).toBe(JSON.stringify({ project: "project-123" }))
        return Promise.resolve(
          new Response(
            JSON.stringify({
              models: {
                "claude-sonnet-4-6": {
                  quotaInfo: { remainingFraction: 0.25, resetTime: reset },
                },
                "gemini-3.1-pro-high": {
                  quotaInfo: { remainingFraction: 0.5, resetTime: reset },
                },
                "gemini-3.5-flash": {
                  quotaInfo: { remainingFraction: 0.8, resetTime: reset },
                },
              },
            }),
            { status: 200 },
          ),
        )
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await clearUsage("google")
        const response = await request("/usage?provider=google&refresh=true")
        expect(response.status).toBe(200)
        const body = (await response.json()) as { entries: Array<{ provider: string; snapshot: Snapshot }> }
        expect(body.entries[0].provider).toBe("google")
        expect(body.entries[0].snapshot.primary?.usedPercent).toBe(75)
        expect(body.entries[0].snapshot.secondary?.usedPercent).toBe(50)
        expect(body.entries[0].snapshot.tertiary?.usedPercent).toBe(20)
        expect(body.entries[0].snapshot.primary?.resetsAt).toBe(Math.floor(Date.parse(reset) / 1000))
        expect(calls.quota).toBe(1)
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("usage route reads Google Antigravity cached quota from account storage", async () => {
    const originalFetch = globalThis.fetch
    const resetMs = Date.now() + 6 * 24 * 60 * 60 * 1000
    const reset = new Date(resetMs).toISOString()
    const updatedAt = 1_763_600_000_000
    let quotaCalls = 0

    await writeAuthJson({
      google: {
        type: "oauth",
        access: "",
        refresh: "antigravity-refresh|project-123|managed-456",
        expires: 0,
      },
    })
    await writeAntigravityAccountsJson({
      version: 4,
      activeIndex: 0,
      activeIndexByFamily: { claude: 0, gemini: 0 },
      accounts: [
        {
          email: "test@example.com",
          refreshToken: "antigravity-refresh",
          projectId: "project-123",
          managedProjectId: "managed-456",
          addedAt: 1,
          lastUsed: 1,
          cachedQuotaUpdatedAt: updatedAt,
          cachedQuota: {
            claude: { remainingFraction: 0.25, resetTime: reset, modelCount: 1 },
            "gemini-pro": { remainingFraction: 0.5, resetTime: reset, modelCount: 1 },
            "gemini-flash": { remainingFraction: 0.8, resetTime: reset, modelCount: 1 },
          },
        },
      ],
    })

    globalThis.fetch = ((input: RequestInfo | URL) => {
      if (input.toString() === "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels") {
        quotaCalls += 1
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await clearUsage("google")
        const response = await request("/usage?provider=google&refresh=true")
        expect(response.status).toBe(200)
        const body = (await response.json()) as { entries: Array<{ provider: string; snapshot: Snapshot }> }
        expect(body.entries[0].provider).toBe("google")
        expect(body.entries[0].snapshot.primary?.usedPercent).toBe(75)
        expect(body.entries[0].snapshot.secondary?.usedPercent).toBe(50)
        expect(body.entries[0].snapshot.tertiary?.usedPercent).toBe(20)
        expect(body.entries[0].snapshot.primary?.resetsAt).toBe(Math.floor(resetMs / 1000))
        expect(body.entries[0].snapshot.updatedAt).toBe(updatedAt)
        expect(quotaCalls).toBe(0)
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("usage route treats Google Antigravity rate-limit reset as exhausted quota", async () => {
    const originalFetch = globalThis.fetch
    const staleReset = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const resetMs = Date.now() + 6 * 24 * 60 * 60 * 1000
    let quotaCalls = 0

    await writeAuthJson({
      google: {
        type: "oauth",
        access: "",
        refresh: "antigravity-refresh|project-123|managed-456",
        expires: 0,
      },
    })
    await writeAntigravityAccountsJson({
      version: 4,
      activeIndex: 0,
      activeIndexByFamily: { claude: 0, gemini: 0 },
      accounts: [
        {
          email: "test@example.com",
          refreshToken: "antigravity-refresh",
          projectId: "project-123",
          managedProjectId: "managed-456",
          addedAt: 1,
          lastUsed: 1,
          cachedQuotaUpdatedAt: 1,
          rateLimitResetTimes: { claude: resetMs },
          cachedQuota: {
            claude: { remainingFraction: 1, resetTime: staleReset, modelCount: 1 },
            "gemini-pro": { remainingFraction: 0.5, resetTime: staleReset, modelCount: 1 },
            "gemini-flash": { remainingFraction: 0.8, resetTime: staleReset, modelCount: 1 },
          },
        },
      ],
    })

    globalThis.fetch = ((input: RequestInfo | URL) => {
      if (input.toString() === "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels") {
        quotaCalls += 1
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await clearUsage("google")
        const response = await request("/usage?provider=google&refresh=true")
        expect(response.status).toBe(200)
        const body = (await response.json()) as { entries: Array<{ provider: string; snapshot: Snapshot }> }
        expect(body.entries[0].provider).toBe("google")
        expect(body.entries[0].snapshot.primary?.usedPercent).toBe(100)
        expect(body.entries[0].snapshot.primary?.resetsAt).toBe(Math.floor(resetMs / 1000))
        expect(body.entries[0].snapshot.secondary?.usedPercent).toBe(50)
        expect(body.entries[0].snapshot.secondary?.resetsAt).toBe(null)
        expect(body.entries[0].snapshot.tertiary?.usedPercent).toBe(20)
        expect(body.entries[0].snapshot.tertiary?.resetsAt).toBe(null)
        expect(quotaCalls).toBe(0)
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("expired Google Antigravity auth asks the plugin to refresh credentials", async () => {
    const originalFetch = globalThis.fetch
    let calls = 0

    await writeAuthJson({
      google: {
        type: "oauth",
        access: "expired-antigravity-token",
        refresh: "antigravity-refresh|project-123|managed-456",
        expires: 1,
      },
    })

    globalThis.fetch = ((_input: RequestInfo | URL) => {
      calls += 1
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await clearUsage("google")
        const response = await request("/usage?provider=google&refresh=true")
        expect(response.status).toBe(200)
        const body = (await response.json()) as { error?: string }
        expect(body.error).toContain("Google Antigravity usage request failed")
        expect(body.error).toContain("token expired; refresh Antigravity credentials")
        expect(calls).toBe(0)
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("rejects inherited provider names", async () => {
    await withInstance(async () => {
      const response = await request("/usage?provider=toString")
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ entries: [], error: 'Unknown provider: "toString"' })
    })
  })

  test("server refreshes all authenticated providers and returns explicit mode", async () => {
    const originalFetch = globalThis.fetch

    await writeAuthJson({
      openai: {
        type: "oauth",
        access: "codex-token",
        refresh: "codex-refresh",
        expires: 0,
      },
    })

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = input.toString()
      if (url === "https://chatgpt.com/backend-api/wham/usage") {
        return Promise.resolve(new Response(JSON.stringify(openaiUsageResponse), { status: 200 }))
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await clearUsage("openai")
        const response = await request("/usage?refresh=true&showUsageValueMode=remaining")
        expect(response.status).toBe(200)
        const body = (await response.json()) as {
          entries: Array<{ provider: string }>
          mode?: string
          error?: string
        }
        expect(body.error).toBeUndefined()
        expect(body.mode).toBe("remaining")
        expect(body.entries.length).toBe(1)
        expect(body.entries[0].provider).toBe("openai")
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("explicit refresh refreshes all authenticated providers", async () => {
    const originalFetch = globalThis.fetch
    const calls = {
      openai: 0,
      anthropic: 0,
    }

    await writeAuthJson({
      openai: {
        type: "oauth",
        access: "codex-token",
        refresh: "codex-refresh",
        expires: 0,
      },
      anthropic: {
        type: "oauth",
        access: "claude-token",
        refresh: "claude-refresh",
        expires: 0,
      },
    })

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = input.toString()
      if (url === "https://chatgpt.com/backend-api/wham/usage") {
        calls.openai += 1
        return Promise.resolve(new Response(JSON.stringify(openaiUsageResponse), { status: 200 }))
      }
      if (url === "https://api.anthropic.com/api/oauth/usage") {
        calls.anthropic += 1
        return Promise.resolve(
          new Response(
            JSON.stringify({
              five_hour: { utilization: 10, resets_at: null },
              seven_day: { utilization: 20, resets_at: null },
              extra_usage: { is_enabled: false },
            }),
            { status: 200 },
          ),
        )
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await clearUsage("openai")
        await clearUsage("anthropic")

        const response = await request("/usage?refresh=true")
        expect(response.status).toBe(200)
        const body = (await response.json()) as {
          entries: Array<{ provider: string }>
          error?: string
        }
        expect(body.error).toBeUndefined()
        expect(body.entries.map((entry) => entry.provider)).toEqual(["anthropic", "openai"])
        expect(calls).toEqual({ openai: 1, anthropic: 1 })
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("concurrent refresh requests share one provider fetch", async () => {
    const originalFetch = globalThis.fetch
    const calls = { count: 0 }

    await writeAuthJson({
      openai: {
        type: "oauth",
        access: "codex-token",
        refresh: "codex-refresh",
        expires: 0,
      },
    })

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = input.toString()
      if (url === "https://chatgpt.com/backend-api/wham/usage") {
        calls.count += 1
        await Bun.sleep(25)
        return new Response(JSON.stringify(openaiUsageResponse), { status: 200 })
      }
      return new Response("", { status: 404 })
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await clearUsage("openai")

        const [first, second] = await Promise.all([
          request("/usage?provider=openai&refresh=true"),
          request("/usage?provider=openai&refresh=true"),
        ])

        expect(first.status).toBe(200)
        expect(second.status).toBe(200)
        expect(calls.count).toBe(1)
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("concurrent refresh requests with rotated auth do not dedupe", async () => {
    const originalFetch = globalThis.fetch
    const calls = { count: 0 }
    const firstFetchStarted = Promise.withResolvers<void>()

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = input.toString()
      if (url === "https://chatgpt.com/backend-api/wham/usage") {
        calls.count += 1
        if (calls.count === 1) firstFetchStarted.resolve()
        await Bun.sleep(25)
        return new Response(JSON.stringify(openaiUsageResponse), { status: 200 })
      }
      return new Response("", { status: 404 })
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await clearUsage("openai")

        await writeAuthJson({
          openai: {
            type: "oauth",
            access: "codex-token",
            refresh: "refresh-a",
            expires: 0,
          },
        })
        const firstPromise = request("/usage?provider=openai&refresh=true")

        await firstFetchStarted.promise
        await writeAuthJson({
          openai: {
            type: "oauth",
            access: "codex-token",
            refresh: "refresh-b",
            expires: 0,
          },
        })
        const secondPromise = request("/usage?provider=openai&refresh=true")

        const [first, second] = await Promise.all([firstPromise, secondPromise])
        expect(first.status).toBe(200)
        expect(second.status).toBe(200)
        expect(calls.count).toBe(2)
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("copilot uses copilot_internal usage with reset date", async () => {
    const originalFetch = globalThis.fetch
    const resetDate = "2026-02-01T00:00:00Z"
    const resetAt = Math.floor(new Date(resetDate).getTime() / 1000)
    const seen = { auth: "" }

    await writeAuthJson({
      "github-copilot": {
        type: "oauth",
        access: "copilot-token",
        refresh: "copilot-token",
        usage: "copilot-usage-token",
        expires: 0,
      },
    })

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString()
      if (url === "https://api.github.com/copilot_internal/user") {
        const headers = new Headers(init?.headers ?? {})
        seen.auth = headers.get("Authorization") ?? ""
        return Promise.resolve(
          new Response(
            JSON.stringify({
              quota_snapshots: {
                premium_interactions: {
                  entitlement: 100,
                  remaining: 40,
                  percent_remaining: 40,
                  quota_id: "premium",
                },
                chat: {
                  entitlement: 200,
                  remaining: 50,
                  percent_remaining: 25,
                  quota_id: "chat",
                },
              },
              copilot_plan: "copilot_for_individual",
              quota_reset_date: resetDate,
            }),
            { status: 200 },
          ),
        )
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await clearUsage("github-copilot")
        const response = await request("/usage?provider=github-copilot")
        expect(response.status).toBe(200)
        const body = (await response.json()) as {
          entries: Array<{ snapshot: Snapshot }>
        }
        expect(body.entries.length).toBe(1)
        const snapshot = body.entries[0].snapshot
        expect(snapshot.primary?.usedPercent).toBe(60)
        expect(snapshot.primary?.resetsAt).toBe(resetAt)
        expect(snapshot.credits?.balance).toBe("40")
        expect(snapshot.credits?.total).toBe(100)
        expect(snapshot.credits?.used).toBe(60)
        expect(snapshot.credits?.remaining).toBe(40)
        expect(seen.auth).toBe("token copilot-usage-token")
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("copilot requires usage token", async () => {
    await writeAuthJson({
      "github-copilot": {
        type: "oauth",
        access: "copilot-token",
        refresh: "copilot-token",
        expires: 0,
      },
    })

    await withInstance(async () => {
      await clearUsage("github-copilot")
      const response = await request("/usage?provider=github-copilot")
      expect(response.status).toBe(200)
      const body = (await response.json()) as { entries: Array<unknown>; error?: string }
      expect(body.entries.length).toBe(0)
      expect(body.error).toContain("Copilot usage requires a GitHub OAuth device token")
    })
  })

  test("fetch failure returns cached snapshot with error line", async () => {
    const originalFetch = globalThis.fetch

    await writeAuthJson({
      openai: {
        type: "oauth",
        access: "codex-token",
        refresh: "codex-refresh",
        expires: 0,
      },
    })

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = input.toString()
      if (url === "https://chatgpt.com/backend-api/wham/usage") {
        return Promise.resolve(new Response("", { status: 500 }))
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await clearUsage("openai")
        await updateUsage("openai", cachedOpenaiSnapshot())

        const response = await request("/usage?provider=openai&refresh=true")
        expect(response.status).toBe(200)
        const body = (await response.json()) as {
          entries: Array<unknown>
          error?: string
          errors?: Array<{ provider: string; message: string }>
        }
        expect(body.entries.length).toBe(1)
        expect(body.error).toContain("Showing cached results")
        expect(body.errors?.[0].provider).toBe("openai")
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("fetch failure preserves cached snapshot after oauth refresh", async () => {
    const originalFetch = globalThis.fetch
    const calls = {
      token: 0,
      usage: 0,
    }

    await writeAuthJson({
      openai: {
        type: "oauth",
        access: "expired-token",
        refresh: "openai-refresh",
        expires: 1,
      },
    })

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString()
      if (url === "https://auth.openai.com/oauth/token") {
        calls.token += 1
        return Promise.resolve(
          new Response(
            JSON.stringify({
              access_token: "new-openai-token",
              refresh_token: "new-openai-refresh",
              expires_in: 3600,
            }),
            { status: 200 },
          ),
        )
      }
      if (url === "https://chatgpt.com/backend-api/wham/usage") {
        calls.usage += 1
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer new-openai-token")
        return Promise.resolve(new Response("", { status: 500 }))
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await clearUsage("openai")
        await updateUsage("openai", cachedOpenaiSnapshot())

        const refreshed = await request("/usage?provider=openai&refresh=true")
        expect(refreshed.status).toBe(200)
        const refreshedBody = (await refreshed.json()) as { entries: Array<{ snapshot: Snapshot }>; error?: string }
        expect(refreshedBody.entries[0].snapshot.primary?.usedPercent).toBe(10)
        expect(refreshedBody.error).toContain("Showing cached results")

        const cached = await request("/usage?provider=openai&refresh=false")
        expect(cached.status).toBe(200)
        const cachedBody = (await cached.json()) as { entries: Array<{ snapshot: Snapshot }> }
        expect(cachedBody.entries[0].snapshot.primary?.usedPercent).toBe(10)
        expect(calls).toEqual({ token: 1, usage: 1 })
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("copilot fallback does not overwrite cache", async () => {
    const originalFetch = globalThis.fetch

    await writeAuthJson({
      "github-copilot": {
        type: "oauth",
        access: "sku=copilot_for_individual;cq=80",
        refresh: "copilot-token",
        usage: "copilot-usage-token",
        expires: 0,
      },
    })

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = input.toString()
      if (url === "https://api.github.com/copilot_internal/user") {
        return Promise.resolve(new Response("", { status: 500 }))
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      await withInstance(async () => {
        await updateUsage("github-copilot", {
          primary: { usedPercent: 10, windowMinutes: 60, resetsAt: 1 },
        })

        const response = await request("/usage?provider=github-copilot&refresh=true")
        expect(response.status).toBe(200)
        const body = (await response.json()) as {
          entries: Array<{ snapshot: Snapshot }>
          errors?: Array<{ provider: string; message: string }>
        }
        expect(body.entries[0].snapshot.primary?.usedPercent).toBe(10)
        expect(body.errors?.[0].message).toContain("Copilot usage request failed")

        const stored = await getUsage("github-copilot")
        expect(stored?.primary?.usedPercent).toBe(10)
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("updateUsage overwrites null fields", async () => {
    await clearUsage("openai")
    await updateUsage("openai", {
      primary: { usedPercent: 10, windowMinutes: 60, resetsAt: 123 },
      secondary: { usedPercent: 20, windowMinutes: 120, resetsAt: 456 },
      credits: { hasCredits: true, unlimited: false, balance: "50" },
      planType: "plus",
    })

    const updated = await updateUsage("openai", {
      secondary: null,
      credits: null,
    })

    expect(updated.secondary).toBeNull()
    expect(updated.credits).toBeNull()
    const stored = await getUsage("openai")
    expect(stored?.secondary).toBeNull()
    expect(stored?.credits).toBeNull()
  })

  test("claude usage credits map to credits", async () => {
    const originalFetch = globalThis.fetch
    const auth = {
      type: "oauth" as const,
      access: "claude-token",
      refresh: "claude-refresh",
      expires: 0,
    }

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = input.toString()
      if (url === "https://api.anthropic.com/api/oauth/usage") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              five_hour: { utilization: 0, resets_at: null },
              seven_day: { utilization: 50, resets_at: null },
              extra_usage: {
                is_enabled: true,
                monthly_limit: 2000,
                used_credits: 1900,
                utilization: 95,
              },
            }),
            { status: 200 },
          ),
        )
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      const result = await fetchClaudeUsage("anthropic", auth)
      const snapshot = result.snapshot
      expect(snapshot?.primary?.usedPercent).toBe(0)
      expect(snapshot?.secondary?.usedPercent).toBe(50)
      expect(snapshot?.credits?.balance).toBe("100")
      expect(snapshot?.credits?.hasCredits).toBe(true)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("claude unrecoverable auth failure suggests re-login", async () => {
    const originalFetch = globalThis.fetch
    const auth = {
      type: "oauth" as const,
      access: "claude-token",
      refresh: "claude-refresh",
      expires: 0,
    }

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = input.toString()
      if (url === "https://api.anthropic.com/api/oauth/usage") {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { message: "expired", details: { error_code: "token_expired" } } }), {
            status: 401,
          }),
        )
      }
      if (url === "https://platform.claude.com/v1/oauth/token") {
        return Promise.resolve(new Response("", { status: 401 }))
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch

    try {
      const result = await fetchClaudeUsage("anthropic", auth)
      expect(result.snapshot).toBeNull()
      expect(result.error).toBe("Claude usage authentication expired. Run: opencode auth login")
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
