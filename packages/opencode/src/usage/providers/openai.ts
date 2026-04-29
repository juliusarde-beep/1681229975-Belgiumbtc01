import z from "zod"
import { Option, Schema } from "effect"
import { Auth } from "../../auth"
import { iife } from "../../util/iife"
import { extractAccountId, refreshAccessToken } from "../../plugin/codex"
import { planTypeSchema } from "../types"
import type { CreditsSnapshot, PlanType, RateLimitWindow, UsageFetchResult } from "../types"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "usage.openai" })

const endpoint = "https://chatgpt.com/backend-api/wham/usage"

type ChatgptUsageResponseWindow = {
  used_percent: number
  limit_window_seconds: number
  reset_after_seconds: number
  reset_at: number
}

type ChatgptUsageResponse = {
  plan_type: string | null
  rate_limit: {
    allowed: boolean
    limit_reached: boolean
    primary_window: ChatgptUsageResponseWindow | null
    secondary_window: ChatgptUsageResponseWindow | null
  }
  credits: {
    has_credits: boolean
    unlimited: boolean
    balance: string | null
  } | null
}

type OpenAIAuth = Extract<Auth.Info, { type: "oauth" }>

const windowSchema = z.object({
  used_percent: z.number(),
  limit_window_seconds: z.number(),
  reset_after_seconds: z.number(),
  reset_at: z.number(),
})

const responseSchema = z.object({
  plan_type: z.string().nullable(),
  rate_limit: z.object({
    allowed: z.boolean(),
    limit_reached: z.boolean(),
    primary_window: windowSchema.nullable(),
    secondary_window: windowSchema.nullable(),
  }),
  credits: z
    .object({
      has_credits: z.boolean(),
      unlimited: z.boolean(),
      balance: z.string().nullable(),
    })
    .nullable(),
}) satisfies z.ZodType<ChatgptUsageResponse>

const decodePlanType = Schema.decodeUnknownOption(planTypeSchema)

export async function fetchChatgptUsage(accessToken: string, accountId?: string): Promise<UsageFetchResult> {
  const headers = iife(() => {
    const base = {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    }
    if (!accountId) return base
    return { ...base, "ChatGPT-Account-Id": accountId }
  })

  const response = await fetch(endpoint, {
    headers,
    signal: AbortSignal.timeout(10_000),
  }).catch((error) => {
    log.warn("usage fetch failed", {
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  })

  if (!response) {
    return {
      snapshot: null,
      error: fetchError("OpenAI ChatGPT", "network"),
    }
  }

  if (!response.ok) {
    log.warn("usage fetch failed", { status: response.status })
    return {
      snapshot: null,
      error: fetchError("OpenAI ChatGPT", String(response.status)),
    }
  }

  const body = await response.json().catch(() => null)
  if (!body) {
    return {
      snapshot: null,
      error: fetchError("OpenAI ChatGPT", "empty response"),
    }
  }

  const parsed = responseSchema.safeParse(body)
  if (!parsed.success) {
    log.warn("usage fetch parse failed", { issues: parsed.error.issues.length })
    return {
      snapshot: null,
      error: fetchError("OpenAI ChatGPT", "parse failed"),
    }
  }

  const rateLimit = parsed.data.rate_limit
  const primary = toWindow(rateLimit.primary_window)
  const secondary = toWindow(rateLimit.secondary_window)
  const credits = toCredits(parsed.data.credits)
  const planType = toPlanType(parsed.data.plan_type)

  return {
    snapshot: {
      primary,
      secondary,
      tertiary: null,
      credits,
      planType,
      updatedAt: Date.now(),
    },
  }
}

export async function fetchChatgptUsageWithAuth(authKey: string, auth: OpenAIAuth): Promise<UsageFetchResult> {
  const currentAuth = await iife(async () => {
    if (auth.expires > 0 && Date.now() >= auth.expires) return refreshAuth(auth)
    return { auth, info: null }
  })

  if (!currentAuth) {
    return {
      snapshot: null,
      error: fetchError("OpenAI ChatGPT", "token expired"),
    }
  }

  const result = await fetchChatgptUsage(currentAuth.auth.access, currentAuth.auth.accountId)
  if (!currentAuth.info) return result
  return { ...result, auth: { key: authKey, info: currentAuth.info } }
}

async function refreshAuth(auth: OpenAIAuth): Promise<{ auth: OpenAIAuth; info: Auth.Info } | null> {
  try {
    const tokens = await refreshAccessToken(auth.refresh)
    const accountId = extractAccountId(tokens) ?? auth.accountId
    const info: OpenAIAuth = {
      type: "oauth",
      refresh: tokens.refresh_token,
      access: tokens.access_token,
      expires: Date.now() + (tokens.expires_in ?? 3600) * 1000,
      ...(accountId ? { accountId } : {}),
      ...(auth.enterpriseUrl ? { enterpriseUrl: auth.enterpriseUrl } : {}),
      ...(auth.usage ? { usage: auth.usage } : {}),
    }
    return { auth: info, info }
  } catch (error) {
    log.warn("openai token refresh failed", { error: error instanceof Error ? error.message : String(error) })
    return null
  }
}

function fetchError(provider: string, detail: string | null): string {
  if (!detail) return `${provider} usage request failed`
  return `${provider} usage request failed (${detail})`
}

function toWindow(window: ChatgptUsageResponseWindow | null): RateLimitWindow | null {
  if (!window) return null
  return {
    usedPercent: window.used_percent,
    windowMinutes: Math.round(window.limit_window_seconds / 60),
    resetsAt: window.reset_at,
  }
}

function toCredits(credits: ChatgptUsageResponse["credits"]): CreditsSnapshot | null {
  if (!credits) return null
  return {
    hasCredits: credits.has_credits,
    unlimited: credits.unlimited,
    balance: credits.balance,
  }
}

function toPlanType(value: ChatgptUsageResponse["plan_type"]): PlanType | null {
  if (!value) return null
  return Option.getOrNull(decodePlanType(value))
}
