import { test, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import path from "path"
import { provideInstance, tmpdirScoped } from "../fixture/fixture"
import { Config } from "@/config/config"
import { Agent as AgentSvc } from "../../src/agent/agent"
import { Color } from "@/util/color"
import { AppRuntime } from "../../src/effect/app-runtime"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.mergeAll(AgentSvc.defaultLayer, CrossSpawnSpawner.defaultLayer))

const writeConfig = (dir: string, agent: Config.Info["agent"]) =>
  Effect.promise(() =>
    Bun.write(
      path.join(dir, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        agent,
      }),
    ),
  )

it.live("agent color parsed from project config", () =>
  Effect.gen(function* () {
    const dir = yield* tmpdirScoped()
    yield* writeConfig(dir, {
      ask: { color: "#FFA500" },
      explore: { color: "primary" },
    })

    yield* Effect.gen(function* () {
      const cfg = yield* Effect.promise(() => AppRuntime.runPromise(Config.Service.use((svc) => svc.get())))
      expect(cfg.agent?.["ask"]?.color).toBe("#FFA500")
      expect(cfg.agent?.["explore"]?.color).toBe("primary")
    }).pipe(provideInstance(dir))
  }),
)

it.live("Agent.get includes color from config", () =>
  Effect.gen(function* () {
    const dir = yield* tmpdirScoped()
    yield* writeConfig(dir, {
      explore: { color: "#A855F7" },
      ask: { color: "accent" },
    })

    yield* Effect.gen(function* () {
      const explore = yield* AgentSvc.Service.use((svc) => svc.get("explore"))
      expect(explore?.color).toBe("#A855F7")
      const ask = yield* AgentSvc.Service.use((svc) => svc.get("ask"))
      expect(ask?.color).toBe("accent")
    }).pipe(provideInstance(dir))
  }),
)

test("Color.hexToAnsiBold converts valid hex to ANSI", () => {
  const result = Color.hexToAnsiBold("#FFA500")
  expect(result).toBe("\x1b[38;2;255;165;0m\x1b[1m")
})

test("Color.hexToAnsiBold returns undefined for invalid hex", () => {
  expect(Color.hexToAnsiBold(undefined)).toBeUndefined()
  expect(Color.hexToAnsiBold("")).toBeUndefined()
  expect(Color.hexToAnsiBold("#FFF")).toBeUndefined()
  expect(Color.hexToAnsiBold("FFA500")).toBeUndefined()
  expect(Color.hexToAnsiBold("#GGGGGG")).toBeUndefined()
})
