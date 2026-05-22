import type { AuthOAuthFollowup, AuthOAuthResult, Hooks } from "@opencode-ai/plugin"
import { serviceUse } from "@/effect/service-use"
import { Auth } from "@/auth"
import { InstanceState } from "@/effect/instance-state"
import { optionalOmitUndefined } from "@opencode-ai/core/schema"
import { Plugin } from "../plugin"
import { ProviderID } from "./schema"
import { Array as Arr, Effect, Layer, Record, Result, Context, Schema } from "effect"

const When = Schema.Struct({
  key: Schema.String,
  op: Schema.Literals(["eq", "neq"]),
  value: Schema.String,
})

const TextPrompt = Schema.Struct({
  type: Schema.Literal("text"),
  key: Schema.String,
  message: Schema.String,
  placeholder: optionalOmitUndefined(Schema.String),
  when: optionalOmitUndefined(When),
})

const SelectOption = Schema.Struct({
  label: Schema.String,
  value: Schema.String,
  hint: optionalOmitUndefined(Schema.String),
})

const SelectPrompt = Schema.Struct({
  type: Schema.Literal("select"),
  key: Schema.String,
  message: Schema.String,
  options: Schema.Array(SelectOption),
  when: optionalOmitUndefined(When),
})

const Prompt = Schema.Union([TextPrompt, SelectPrompt])

export class Method extends Schema.Class<Method>("ProviderAuthMethod")({
  type: Schema.Literals(["oauth", "api"]),
  label: Schema.String,
  prompts: optionalOmitUndefined(Schema.Array(Prompt)),
}) {}

export const Methods = Schema.Record(Schema.String, Schema.Array(Method))
export type Methods = typeof Methods.Type

export class Authorization extends Schema.Class<Authorization>("ProviderAuthAuthorization")({
  url: Schema.String,
  method: Schema.Literals(["auto", "code"]),
  instructions: Schema.String,
  followup: Schema.optional(
    Schema.Struct({
      message: Schema.String,
    }),
  ),
}) {}

export class FollowupAuthorization extends Schema.Class<FollowupAuthorization>("ProviderAuthFollowupAuthorization")({
  url: Schema.String,
  method: Schema.Literals(["auto", "code"]),
  instructions: Schema.String,
}) {}

export const AuthorizeInput = Schema.Struct({
  method: Schema.Finite.annotate({ description: "Auth method index" }),
  inputs: Schema.optional(Schema.Record(Schema.String, Schema.String)).annotate({ description: "Prompt inputs" }),
})
export type AuthorizeInput = Schema.Schema.Type<typeof AuthorizeInput>

export const CallbackInput = Schema.Struct({
  method: Schema.Finite.annotate({ description: "Auth method index" }),
  code: Schema.optional(Schema.String).annotate({ description: "OAuth authorization code" }),
})
export type CallbackInput = Schema.Schema.Type<typeof CallbackInput>

export const FollowupCallbackInput = Schema.Struct({
  code: Schema.optional(Schema.String).annotate({ description: "OAuth authorization code" }),
})
export type FollowupCallbackInput = Schema.Schema.Type<typeof FollowupCallbackInput>

export class OauthMissing extends Schema.TaggedErrorClass<OauthMissing>()("ProviderAuthOauthMissing", {
  providerID: ProviderID,
}) {}

export class OauthCodeMissing extends Schema.TaggedErrorClass<OauthCodeMissing>()("ProviderAuthOauthCodeMissing", {
  providerID: ProviderID,
}) {}

export class OauthCallbackFailed extends Schema.TaggedErrorClass<OauthCallbackFailed>()(
  "ProviderAuthOauthCallbackFailed",
  {},
) {}

export class ValidationFailed extends Schema.TaggedErrorClass<ValidationFailed>()("ProviderAuthValidationFailed", {
  field: Schema.String,
  message: Schema.String,
}) {}

export class OauthFollowupMissing extends Schema.TaggedErrorClass<OauthFollowupMissing>()(
  "ProviderAuthOauthFollowupMissing",
  {
    providerID: ProviderID,
  },
) {}

export class OauthFollowupUnavailable extends Schema.TaggedErrorClass<OauthFollowupUnavailable>()(
  "ProviderAuthOauthFollowupUnavailable",
  {
    providerID: ProviderID,
  },
) {}

export class OauthFollowupFailed extends Schema.TaggedErrorClass<OauthFollowupFailed>()(
  "ProviderAuthOauthFollowupFailed",
  {
    providerID: ProviderID,
  },
) {}

export type Error =
  | Auth.AuthError
  | OauthMissing
  | OauthCodeMissing
  | OauthCallbackFailed
  | OauthFollowupMissing
  | OauthFollowupUnavailable
  | OauthFollowupFailed
  | ValidationFailed

type Hook = NonNullable<Hooks["auth"]>

export interface Interface {
  readonly methods: () => Effect.Effect<Methods>
  readonly authorize: (
    input: {
      providerID: ProviderID
    } & AuthorizeInput,
  ) => Effect.Effect<Authorization | undefined, Error>
  readonly callback: (input: { providerID: ProviderID } & CallbackInput) => Effect.Effect<void, Error>
  readonly followupAuthorize: (input: { providerID: ProviderID }) => Effect.Effect<FollowupAuthorization, Error>
  readonly followupCallback: (input: { providerID: ProviderID } & FollowupCallbackInput) => Effect.Effect<void, Error>
}

type FollowupSource = { message: string; authorize(): Promise<AuthOAuthFollowup | null> }

interface State {
  hooks: Record<ProviderID, Hook>
  pending: Map<ProviderID, AuthOAuthResult>
  followupPending: Map<ProviderID, FollowupSource>
  followupActive: Map<ProviderID, AuthOAuthFollowup>
  followupProvider: Map<ProviderID, ProviderID>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/ProviderAuth") {}

export const use = serviceUse(Service)

export const layer: Layer.Layer<Service, never, Auth.Service | Plugin.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const auth = yield* Auth.Service
    const plugin = yield* Plugin.Service
    const state = yield* InstanceState.make<State>(
      Effect.fn("ProviderAuth.state")(function* () {
        const plugins = yield* plugin.list()
        return {
          hooks: Record.fromEntries(
            Arr.filterMap(plugins, (x) =>
              x.auth?.provider !== undefined
                ? Result.succeed([ProviderID.make(x.auth.provider), x.auth] as const)
                : Result.failVoid,
            ),
          ),
          pending: new Map<ProviderID, AuthOAuthResult>(),
          followupPending: new Map<ProviderID, FollowupSource>(),
          followupActive: new Map<ProviderID, AuthOAuthFollowup>(),
          followupProvider: new Map<ProviderID, ProviderID>(),
        }
      }),
    )

    const decode = Schema.decodeUnknownSync(Methods)
    const methods = Effect.fn("ProviderAuth.methods")(function* () {
      const hooks = (yield* InstanceState.get(state)).hooks
      return decode(
        Record.map(hooks, (item) =>
          item.methods.map((method) => ({
            type: method.type,
            label: method.label,
            ...(method.prompts && {
              prompts: method.prompts.map((prompt) => {
                if (prompt.type === "select") {
                  return {
                    type: "select" as const,
                    key: prompt.key,
                    message: prompt.message,
                    options: prompt.options,
                    ...(prompt.when && { when: prompt.when }),
                  }
                }
                return {
                  type: "text" as const,
                  key: prompt.key,
                  message: prompt.message,
                  ...(prompt.placeholder && { placeholder: prompt.placeholder }),
                  ...(prompt.when && { when: prompt.when }),
                }
              }),
            }),
          })),
        ),
      )
    })

    const authorize = Effect.fn("ProviderAuth.authorize")(function* (
      input: { providerID: ProviderID } & AuthorizeInput,
    ) {
      const { hooks, pending } = yield* InstanceState.get(state)
      const method = hooks[input.providerID]?.methods[input.method]
      if (!method) return yield* new ValidationFailed({ field: "method", message: "Invalid auth method" })
      if (method.type !== "oauth") return

      if (method.prompts && input.inputs) {
        for (const prompt of method.prompts) {
          if (prompt.type === "text" && prompt.validate && input.inputs[prompt.key] !== undefined) {
            const error = prompt.validate(input.inputs[prompt.key])
            if (error) return yield* new ValidationFailed({ field: prompt.key, message: error })
          }
        }
      }

      const result = yield* Effect.promise(() => method.authorize(input.inputs))
      pending.set(input.providerID, result)
      return new Authorization({
        url: result.url,
        method: result.method,
        instructions: result.instructions,
        ...(result.followup ? { followup: { message: result.followup.message } } : {}),
      })
    })

    const callback = Effect.fn("ProviderAuth.callback")(function* (input: { providerID: ProviderID } & CallbackInput) {
      const { pending, followupPending, followupActive, followupProvider } = yield* InstanceState.get(state)
      const match = pending.get(input.providerID)
      if (!match) return yield* new OauthMissing({ providerID: input.providerID })
      if (match.method === "code" && !input.code) {
        return yield* new OauthCodeMissing({ providerID: input.providerID })
      }

      const result = yield* Effect.promise(() =>
        match.method === "code" ? match.callback(input.code!) : match.callback(),
      )
      if (!result || result.type !== "success") return yield* new OauthCallbackFailed({})
      const providerID = (result.provider as ProviderID | undefined) ?? input.providerID

      if ("key" in result) {
        yield* auth.set(providerID, {
          type: "api",
          key: result.key,
          ...(result.metadata ? { metadata: result.metadata } : {}),
        })
      }

      if ("refresh" in result) {
        const { type: _, provider: __, refresh, access, expires, ...extra } = result
        yield* auth.set(providerID, {
          type: "oauth",
          access,
          refresh,
          expires,
          ...extra,
        })
      }

      // Reset any previous follow-up state for this provider and stage the new one.
      followupActive.delete(input.providerID)
      if (match.followup) {
        followupPending.set(input.providerID, {
          message: match.followup.message,
          authorize: match.followup.authorize,
        })
        followupProvider.set(input.providerID, providerID)
      } else {
        followupPending.delete(input.providerID)
        followupProvider.delete(input.providerID)
      }
    })

    const followupAuthorize = Effect.fn("ProviderAuth.followupAuthorize")(function* (input: {
      providerID: ProviderID
    }) {
      const { followupPending, followupActive } = yield* InstanceState.get(state)
      const source = followupPending.get(input.providerID)
      if (!source) {
        return yield* new OauthFollowupMissing({ providerID: input.providerID })
      }

      const authorized = yield* Effect.promise(() => source.authorize())
      if (!authorized) {
        return yield* new OauthFollowupUnavailable({ providerID: input.providerID })
      }

      followupActive.set(input.providerID, authorized)
      return new FollowupAuthorization({
        url: authorized.url,
        method: authorized.method,
        instructions: authorized.instructions,
      })
    })

    const followupCallback = Effect.fn("ProviderAuth.followupCallback")(function* (
      input: { providerID: ProviderID } & FollowupCallbackInput,
    ) {
      const { followupActive, followupPending, followupProvider } = yield* InstanceState.get(state)
      const match = followupActive.get(input.providerID)
      if (!match) {
        return yield* new OauthFollowupMissing({ providerID: input.providerID })
      }
      if (match.method === "code" && !input.code) {
        return yield* new OauthCodeMissing({ providerID: input.providerID })
      }

      const result = yield* Effect.promise(() =>
        match.method === "code" ? match.callback(input.code!) : match.callback(),
      )
      if (!result || result.type !== "success") {
        return yield* new OauthFollowupFailed({ providerID: input.providerID })
      }

      const providerID =
        (result.provider as ProviderID | undefined) ?? followupProvider.get(input.providerID) ?? input.providerID

      if (result.auth.type === "api") {
        yield* auth.set(providerID, {
          type: "api",
          key: result.auth.key,
        })
        followupActive.delete(input.providerID)
        followupPending.delete(input.providerID)
        followupProvider.delete(input.providerID)
        return
      }

      const existing = yield* auth.get(providerID)
      const current = existing && existing.type === "oauth" ? existing : undefined

      const refresh = result.auth.refresh ?? current?.refresh
      const access = result.auth.access ?? current?.access
      const expires = result.auth.expires ?? current?.expires
      if (refresh === undefined || access === undefined || expires === undefined) {
        return yield* new OauthFollowupFailed({ providerID: input.providerID })
      }

      yield* auth.set(providerID, {
        type: "oauth",
        access,
        refresh,
        expires,
        ...(current?.usage ? { usage: current.usage } : {}),
        ...(current?.accountId ? { accountId: current.accountId } : {}),
        ...(current?.enterpriseUrl ? { enterpriseUrl: current.enterpriseUrl } : {}),
        ...(result.auth.usage ? { usage: result.auth.usage } : {}),
        ...(result.auth.accountId ? { accountId: result.auth.accountId } : {}),
        ...(result.auth.enterpriseUrl ? { enterpriseUrl: result.auth.enterpriseUrl } : {}),
      })
      followupActive.delete(input.providerID)
      followupPending.delete(input.providerID)
      followupProvider.delete(input.providerID)
    })

    return Service.of({ methods, authorize, callback, followupAuthorize, followupCallback })
  }),
)

export const defaultLayer = Layer.suspend(() =>
  layer.pipe(Layer.provide(Auth.defaultLayer), Layer.provide(Plugin.defaultLayer)),
)

export * as ProviderAuth from "./auth"
