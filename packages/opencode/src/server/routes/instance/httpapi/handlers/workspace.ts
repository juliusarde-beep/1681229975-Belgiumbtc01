import { listAdapters } from "@/control-plane/adapters"
import { Workspace } from "@/control-plane/workspace"
import * as InstanceState from "@/effect/instance-state"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { Auth } from "@/auth"
import { testConnection } from "@/control-plane/clone"
import { BITBUCKET_AUTH_KEY_PREFIX } from "@/control-plane/adapters/bitbucket"
import { randomUUID } from "node:crypto"
import { InstanceHttpApi } from "../api"
import {
  BitbucketCredentialPayload,
  BitbucketTestPayload,
  CreatePayload,
  WarpPayload,
  WorkspaceExtraPayload,
} from "../groups/workspace"

export const workspaceHandlers = HttpApiBuilder.group(InstanceHttpApi, "workspace", (handlers) =>
  Effect.gen(function* () {
    const workspace = yield* Workspace.Service

    const adapters = Effect.fn("WorkspaceHttpApi.adapters")(function* () {
      const instance = yield* InstanceState.context
      return yield* Effect.promise(() => listAdapters(instance.project.id))
    })

    const list = Effect.fn("WorkspaceHttpApi.list")(function* () {
      return yield* workspace.list((yield* InstanceState.context).project)
    })

    const create = Effect.fn("WorkspaceHttpApi.create")(function* (ctx: { payload: typeof CreatePayload.Type }) {
      const instance = yield* InstanceState.context
      return yield* workspace
        .create({
          ...ctx.payload,
          extra: ctx.payload.extra ?? null,
          projectID: instance.project.id,
        })
        .pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
    })

    const status = Effect.fn("WorkspaceHttpApi.status")(function* () {
      const ids = new Set((yield* workspace.list((yield* InstanceState.context).project)).map((item) => item.id))
      return (yield* workspace.status()).filter((item) => ids.has(item.workspaceID))
    })

    const remove = Effect.fn("WorkspaceHttpApi.remove")(function* (ctx: { params: { id: Workspace.Info["id"] } }) {
      return yield* workspace.remove(ctx.params.id)
    })

    const warp = Effect.fn("WorkspaceHttpApi.warp")(function* (ctx: { payload: typeof WarpPayload.Type }) {
      yield* workspace
        .sessionWarp({
          workspaceID: ctx.payload.id,
          sessionID: ctx.payload.sessionID,
        })
        .pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
    })

    const bitbucketTest = Effect.fn("WorkspaceHttpApi.bitbucketTest")(function* (ctx: {
      payload: typeof BitbucketTestPayload.Type
    }) {
      return yield* Effect.promise(() =>
        testConnection(
          { baseUrl: ctx.payload.baseUrl, tlsSkipVerify: ctx.payload.tlsSkipVerify },
          { token: ctx.payload.token },
        ),
      )
    })

    const bitbucketCredential = Effect.fn("WorkspaceHttpApi.bitbucketCredential")(function* (ctx: {
      payload: typeof BitbucketCredentialPayload.Type
    }) {
      const credentialID = ctx.payload.credentialID ?? randomUUID()
      yield* Auth.Service.use((svc) =>
        svc.set(BITBUCKET_AUTH_KEY_PREFIX + credentialID, {
          type: "api",
          key: ctx.payload.token,
          metadata: { baseUrl: ctx.payload.baseUrl, kind: "bitbucket" },
        }),
      ).pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
      return { credentialID }
    })

    const extra = Effect.fn("WorkspaceHttpApi.extra")(function* (ctx: {
      params: { id: Workspace.Info["id"] }
      payload: typeof WorkspaceExtraPayload.Type
    }) {
      return yield* workspace
        .updateExtra(ctx.params.id, ctx.payload.extra)
        .pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
    })

    return handlers
      .handle("adapters", adapters)
      .handle("list", list)
      .handle("create", create)
      .handle("status", status)
      .handle("remove", remove)
      .handle("warp", warp)
      .handle("bitbucketTest", bitbucketTest)
      .handle("bitbucketCredential", bitbucketCredential)
      .handle("extra", extra)
  }),
)
