import { Config } from "@/config/config"
import { GlobalBus, type GlobalEvent as GlobalBusEvent } from "@/bus/global"
import { EffectBridge } from "@/effect/bridge"
import { Bus } from "@/bus"
import { Auth } from "@/auth"
import { ALFAGEN_PROVIDER, ALFAGEN_PROVIDER_ID } from "@/provider/alfagen"
import { disposeAllInstancesAndEmitGlobalDisposed } from "@/server/global-lifecycle"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import * as Log from "@opencode-ai/core/util/log"
import { Effect, Queue } from "effect"
import * as Stream from "effect/Stream"
import { HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import * as Sse from "effect/unstable/encoding/Sse"
import { RootHttpApi } from "../api"
import type { GlobalProviderTestInput } from "../groups/global"

const log = Log.create({ service: "server" })

function eventData(data: unknown): Sse.Event {
  return {
    _tag: "Event",
    event: "message",
    id: undefined,
    data: JSON.stringify(data),
  }
}

function eventResponse() {
  log.info("global event connected")
  const events = Stream.callback<GlobalBusEvent>((queue) => {
    const handler = (event: GlobalBusEvent) => Queue.offerUnsafe(queue, event)
    return Effect.acquireRelease(
      Effect.sync(() => GlobalBus.on("event", handler)),
      () => Effect.sync(() => GlobalBus.off("event", handler)),
    )
  })
  const heartbeat = Stream.tick("10 seconds").pipe(
    Stream.drop(1),
    Stream.map(() => ({ payload: { id: Bus.createID(), type: "server.heartbeat", properties: {} } })),
  )

  return HttpServerResponse.stream(
    Stream.make({ payload: { id: Bus.createID(), type: "server.connected", properties: {} } }).pipe(
      Stream.concat(events.pipe(Stream.merge(heartbeat, { haltStrategy: "left" }))),
      Stream.map(eventData),
      Stream.pipeThroughChannel(Sse.encode()),
      Stream.encodeText,
      Stream.ensuring(Effect.sync(() => log.info("global event disconnected"))),
    ),
    {
      contentType: "text/event-stream",
      headers: {
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
      },
    },
  )
}

export const globalHandlers = HttpApiBuilder.group(RootHttpApi, "global", (handlers) =>
  Effect.gen(function* () {
    const config = yield* Config.Service
    const bridge = yield* EffectBridge.make()

    const health = Effect.fn("GlobalHttpApi.health")(function* () {
      return { healthy: true as const, version: InstallationVersion }
    })

    const event = Effect.fn("GlobalHttpApi.event")(function* () {
      return eventResponse()
    })

    const configGet = Effect.fn("GlobalHttpApi.configGet")(function* () {
      return yield* config.getGlobal()
    })

    const configUpdate = Effect.fn("GlobalHttpApi.configUpdate")(function* (ctx) {
      const result = yield* config.updateGlobal(ctx.payload)
      if (result.changed) bridge.fork(disposeAllInstancesAndEmitGlobalDisposed({ swallowErrors: true }))
      return result.info
    })

    const dispose = Effect.fn("GlobalHttpApi.dispose")(function* () {
      yield* disposeAllInstancesAndEmitGlobalDisposed()
      return true
    })

    const providerTest = Effect.fn("GlobalHttpApi.providerTest")(function* (ctx: {
      payload: typeof GlobalProviderTestInput.Type
    }) {
      let apiKey = ctx.payload.apiKey
      if (!apiKey) {
        const stored = yield* Auth.Service.use((s) => s.get(ctx.payload.providerID)).pipe(
          Effect.catch(() => Effect.succeed(undefined)),
        )
        if (stored?.type === "api") apiKey = stored.key
      }
      if (!apiKey) {
        return { ok: false as const, status: 401, message: "No API key available" }
      }

      const cfg = yield* config.getGlobal()
      const provider = cfg.provider?.[ctx.payload.providerID]
      const userBaseURL =
        provider?.options && typeof (provider.options as Record<string, unknown>).baseURL === "string"
          ? ((provider.options as Record<string, unknown>).baseURL as string)
          : undefined
      const bundledBaseURL =
        ctx.payload.providerID === ALFAGEN_PROVIDER_ID
          ? ((ALFAGEN_PROVIDER.options as Record<string, unknown> | undefined)?.baseURL as string | undefined)
          : undefined
      const baseURL = userBaseURL ?? bundledBaseURL
      if (!baseURL) {
        return { ok: false as const, message: "Provider has no baseURL configured" }
      }

      return yield* Effect.promise(async () => {
        const url = baseURL.replace(/\/+$/, "") + "/v1/models"
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 8000)
        try {
          const response = await fetch(url, {
            method: "GET",
            headers: { Authorization: `Bearer ${apiKey}` },
            signal: controller.signal,
          })
          if (response.ok) return { ok: true as const, status: response.status }
          return { ok: false as const, status: response.status, message: response.statusText }
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e)
          return { ok: false as const, message }
        } finally {
          clearTimeout(timer)
        }
      })
    })

    return handlers
      .handle("health", health)
      .handleRaw("event", event)
      .handle("configGet", configGet)
      .handle("configUpdate", configUpdate)
      .handle("dispose", dispose)
      .handle("providerTest", providerTest)
  }),
)
