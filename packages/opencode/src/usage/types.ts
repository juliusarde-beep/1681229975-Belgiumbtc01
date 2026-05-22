import { Schema } from "effect"
import type { Auth } from "@/auth"

export const planTypeSchema = Schema.Literals([
  "guest",
  "free",
  "go",
  "plus",
  "pro",
  "free_workspace",
  "team",
  "business",
  "education",
  "quorum",
  "k12",
  "enterprise",
  "edu",
] as const)
export type PlanType = Schema.Schema.Type<typeof planTypeSchema>

export const rateLimitWindowSchema = Schema.Struct({
  usedPercent: Schema.Finite,
  windowMinutes: Schema.NullOr(Schema.Finite),
  resetsAt: Schema.NullOr(Schema.Finite),
})
export type RateLimitWindow = Schema.Schema.Type<typeof rateLimitWindowSchema>

export const creditsSnapshotSchema = Schema.Struct({
  hasCredits: Schema.Boolean,
  unlimited: Schema.Boolean,
  balance: Schema.NullOr(Schema.String),
  total: Schema.optional(Schema.NullOr(Schema.Finite)),
  used: Schema.optional(Schema.NullOr(Schema.Finite)),
  remaining: Schema.optional(Schema.NullOr(Schema.Finite)),
})
export type CreditsSnapshot = Schema.Schema.Type<typeof creditsSnapshotSchema>

export const snapshotSchema = Schema.Struct({
  primary: Schema.NullOr(rateLimitWindowSchema),
  secondary: Schema.NullOr(rateLimitWindowSchema),
  tertiary: Schema.NullOr(rateLimitWindowSchema),
  credits: Schema.NullOr(creditsSnapshotSchema),
  planType: Schema.NullOr(planTypeSchema),
  updatedAt: Schema.Finite,
})
export type Snapshot = Schema.Schema.Type<typeof snapshotSchema>

export type UsageFetchResult = {
  snapshot: Snapshot | null
  error?: string
  auth?: {
    key: string
    info: Auth.Info
  }
}
