import { Hono, type Context } from "hono"
import { describeRoute, resolver, validator } from "hono-openapi"
import { streamSSE } from "hono/streaming"
import z from "zod"
import { Effect } from "effect"
import { BusEvent } from "@/bus/bus-event"
import { SyncEvent } from "@/sync"
import { GlobalBus } from "@/bus/global"
import { Bus } from "@/bus"
import { AppRuntime } from "@/effect/app-runtime"
import { AsyncQueue } from "@/util/queue"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import * as Log from "@opencode-ai/core/util/log"
import { lazy } from "../../util/lazy"
import { Config } from "@/config/config"
import { Auth } from "@/auth"
import { ALFAGEN_PROVIDER, ALFAGEN_PROVIDER_ID } from "@/provider/alfagen"
import { errors } from "../error"
import { disposeAllInstancesAndEmitGlobalDisposed } from "../global-lifecycle"
import {
  GlobalProviderTestInput,
  GlobalProviderTestResult,
} from "./instance/httpapi/groups/global"

const log = Log.create({ service: "server" })

async function streamEvents(c: Context, subscribe: (q: AsyncQueue<string | null>) => () => void) {
  return streamSSE(c, async (stream) => {
    const q = new AsyncQueue<string | null>()
    let done = false

    q.push(
      JSON.stringify({
        payload: {
          id: Bus.createID(),
          type: "server.connected",
          properties: {},
        },
      }),
    )

    // Send heartbeat every 10s to prevent stalled proxy streams.
    const heartbeat = setInterval(() => {
      q.push(
        JSON.stringify({
          payload: {
            id: Bus.createID(),
            type: "server.heartbeat",
            properties: {},
          },
        }),
      )
    }, 10_000)

    const stop = () => {
      if (done) return
      done = true
      clearInterval(heartbeat)
      unsub()
      q.push(null)
      log.info("global event disconnected")
    }

    const unsub = subscribe(q)

    stream.onAbort(stop)

    try {
      for await (const data of q) {
        if (data === null) return
        await stream.writeSSE({ data })
      }
    } finally {
      stop()
    }
  })
}

export const GlobalRoutes = lazy(() =>
  new Hono()
    .get(
      "/health",
      describeRoute({
        summary: "Get health",
        description: "Get health information about the OpenCode server.",
        operationId: "global.health",
        responses: {
          200: {
            description: "Health information",
            content: {
              "application/json": {
                schema: resolver(z.object({ healthy: z.literal(true), version: z.string() })),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json({ healthy: true, version: InstallationVersion })
      },
    )
    .get(
      "/event",
      describeRoute({
        summary: "Get global events",
        description: "Subscribe to global events from the OpenCode system using server-sent events.",
        operationId: "global.event",
        responses: {
          200: {
            description: "Event stream",
            content: {
              "text/event-stream": {
                schema: resolver(
                  z
                    .object({
                      directory: z.string(),
                      project: z.string().optional(),
                      workspace: z.string().optional(),
                      payload: z.union([...BusEvent.payloads(), ...SyncEvent.payloads()]),
                    })
                    .meta({
                      ref: "GlobalEvent",
                    }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        log.info("global event connected")
        c.header("Cache-Control", "no-cache, no-transform")
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")

        return streamEvents(c, (q) => {
          async function handler(event: any) {
            q.push(JSON.stringify(event))
          }
          GlobalBus.on("event", handler)
          return () => GlobalBus.off("event", handler)
        })
      },
    )
    .get(
      "/config",
      describeRoute({
        summary: "Get global configuration",
        description: "Retrieve the current global OpenCode configuration settings and preferences.",
        operationId: "global.config.get",
        responses: {
          200: {
            description: "Get global config info",
            content: {
              "application/json": {
                schema: resolver(Config.Info.zod),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json(await AppRuntime.runPromise(Config.Service.use((cfg) => cfg.getGlobal())))
      },
    )
    .patch(
      "/config",
      describeRoute({
        summary: "Update global configuration",
        description: "Update global OpenCode configuration settings and preferences.",
        operationId: "global.config.update",
        responses: {
          200: {
            description: "Successfully updated global config",
            content: {
              "application/json": {
                schema: resolver(Config.Info.zod),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("json", Config.Info.zod),
      async (c) => {
        const config = c.req.valid("json")
        const result = await AppRuntime.runPromise(Config.Service.use((cfg) => cfg.updateGlobal(config)))
        if (result.changed) {
          void AppRuntime.runPromise(disposeAllInstancesAndEmitGlobalDisposed({ swallowErrors: true })).catch(
            () => undefined,
          )
        }
        return c.json(result.info)
      },
    )
    .post(
      "/dispose",
      describeRoute({
        summary: "Dispose instance",
        description: "Clean up and dispose all OpenCode instances, releasing all resources.",
        operationId: "global.dispose",
        responses: {
          200: {
            description: "Global disposed",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
        },
      }),
      async (c) => {
        await AppRuntime.runPromise(disposeAllInstancesAndEmitGlobalDisposed())
        return c.json(true)
      },
    )
    .post(
      "/provider/test",
      describeRoute({
        summary: "Probe provider credential",
        description:
          "Probe a provider with the supplied API key (or the stored credential, if `apiKey` is omitted). Returns `ok: true` on 2xx, `ok: false` with the upstream status code otherwise.",
        operationId: "global.provider.test",
        responses: {
          200: {
            description: "Probe result",
            content: {
              "application/json": {
                schema: resolver(GlobalProviderTestResult.zod),
              },
            },
          },
        },
      }),
      validator("json", GlobalProviderTestInput.zod),
      async (c) => {
        const { providerID, apiKey } = c.req.valid("json")
        const result = await AppRuntime.runPromise(
          probeProviderCredential({ providerID, apiKey }),
        )
        return c.json(result)
      },
    ),
)

async function probeViaModelsEndpoint(baseURL: string, apiKey: string) {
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
}

function probeProviderCredential(input: { providerID: string; apiKey?: string }) {
  return Effect.gen(function* () {
    let apiKey = input.apiKey
    if (!apiKey) {
      const stored = yield* Auth.Service.use((s) => s.get(input.providerID)).pipe(
        Effect.catch(() => Effect.succeed(undefined)),
      )
      if (stored?.type === "api") apiKey = stored.key
    }
    if (!apiKey) {
      return { ok: false as const, status: 401, message: "No API key available" }
    }

    const config = yield* Config.Service.use((cfg) => cfg.getGlobal())
    const provider = config.provider?.[input.providerID]
    const userBaseURL =
      provider?.options && typeof (provider.options as Record<string, unknown>).baseURL === "string"
        ? ((provider.options as Record<string, unknown>).baseURL as string)
        : undefined
    const bundledBaseURL =
      input.providerID === ALFAGEN_PROVIDER_ID
        ? ((ALFAGEN_PROVIDER.options as Record<string, unknown> | undefined)?.baseURL as string | undefined)
        : undefined
    const baseURL = userBaseURL ?? bundledBaseURL
    if (!baseURL) {
      return { ok: false as const, message: "Provider has no baseURL configured" }
    }

    return yield* Effect.promise(() => probeViaModelsEndpoint(baseURL, apiKey!))
  })
}
