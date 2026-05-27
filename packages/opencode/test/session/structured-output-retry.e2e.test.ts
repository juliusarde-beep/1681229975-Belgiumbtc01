import { NodeFileSystem } from "@effect/platform-node"
import { FetchHttpClient } from "effect/unstable/http"
import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Agent as AgentSvc } from "../../src/agent/agent"
import { BackgroundJob } from "@/background/job"
import { Bus } from "../../src/bus"
import { Command } from "../../src/command"
import { Config } from "@/config/config"
import { LSP } from "@/lsp/lsp"
import { MCP } from "../../src/mcp"
import { Permission } from "../../src/permission"
import { Plugin } from "../../src/plugin"
import { Provider as ProviderSvc } from "@/provider/provider"
import { Env } from "../../src/env"
import { Git } from "../../src/git"
import { Image } from "../../src/image/image"
import { Question } from "../../src/question"
import { Todo } from "../../src/session/todo"
import { Session } from "@/session/session"
import { LLM } from "../../src/session/llm"
import { MessageV2 } from "../../src/session/message-v2"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { SessionCompaction } from "../../src/session/compaction"
import { SessionSummary } from "../../src/session/summary"
import { Instruction } from "../../src/session/instruction"
import { SessionProcessor } from "../../src/session/processor"
import { SessionPrompt } from "../../src/session/prompt"
import { SessionRevert } from "../../src/session/revert"
import { SessionRunState } from "../../src/session/run-state"
import { Skill } from "../../src/skill"
import { SessionStatus } from "../../src/session/status"
import { SystemPrompt } from "../../src/session/system"
import { Snapshot } from "../../src/snapshot"
import { ToolRegistry } from "@/tool/registry"
import { Truncate } from "@/tool/truncate"
import * as Log from "@opencode-ai/core/util/log"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Ripgrep } from "../../src/file/ripgrep"
import { Format } from "../../src/format"
import { Reference } from "../../src/reference/reference"
import { RepositoryCache } from "../../src/reference/repository-cache"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { TestLLMServer } from "../lib/llm-server"
import { SyncEvent } from "@/sync"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import path from "path"

void Log.init({ print: false })

const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
  }),
)

const mcp = Layer.succeed(
  MCP.Service,
  MCP.Service.of({
    status: () => Effect.succeed({}),
    clients: () => Effect.succeed({}),
    tools: () => Effect.succeed({}),
    prompts: () => Effect.succeed({}),
    resources: () => Effect.succeed({}),
    add: () => Effect.succeed({ status: { status: "disabled" as const } }),
    connect: () => Effect.void,
    disconnect: () => Effect.void,
    getPrompt: () => Effect.succeed(undefined),
    readResource: () => Effect.succeed(undefined),
    startAuth: () => Effect.die("unexpected MCP auth in structured-output-retry tests"),
    authenticate: () => Effect.die("unexpected MCP auth in structured-output-retry tests"),
    finishAuth: () => Effect.die("unexpected MCP auth in structured-output-retry tests"),
    removeAuth: () => Effect.void,
    supportsOAuth: () => Effect.succeed(false),
    hasStoredTokens: () => Effect.succeed(false),
    getAuthStatus: () => Effect.succeed("not_authenticated" as const),
  }),
)

const lsp = Layer.succeed(
  LSP.Service,
  LSP.Service.of({
    init: () => Effect.void,
    status: () => Effect.succeed([]),
    hasClients: () => Effect.succeed(false),
    touchFile: () => Effect.void,
    diagnostics: () => Effect.succeed({}),
    hover: () => Effect.succeed(undefined),
    definition: () => Effect.succeed([]),
    references: () => Effect.succeed([]),
    implementation: () => Effect.succeed([]),
    documentSymbol: () => Effect.succeed([]),
    workspaceSymbol: () => Effect.succeed([]),
    prepareCallHierarchy: () => Effect.succeed([]),
    incomingCalls: () => Effect.succeed([]),
    outgoingCalls: () => Effect.succeed([]),
  }),
)

const status = SessionStatus.layer.pipe(Layer.provideMerge(Bus.layer))
const run = SessionRunState.layer.pipe(Layer.provide(status))
const infra = Layer.mergeAll(NodeFileSystem.layer, CrossSpawnSpawner.defaultLayer)

function makePrompt() {
  const deps = Layer.mergeAll(
    Session.defaultLayer,
    Snapshot.defaultLayer,
    LLM.defaultLayer,
    Env.defaultLayer,
    AgentSvc.defaultLayer,
    Command.defaultLayer,
    Permission.defaultLayer,
    Plugin.defaultLayer,
    Config.defaultLayer,
    ProviderSvc.defaultLayer,
    lsp,
    mcp,
    AppFileSystem.defaultLayer,
    BackgroundJob.defaultLayer,
    status,
    SyncEvent.defaultLayer,
    EventV2Bridge.defaultLayer,
  ).pipe(Layer.provideMerge(infra))
  const question = Question.layer.pipe(Layer.provideMerge(deps))
  const todo = Todo.layer.pipe(Layer.provideMerge(deps))
  const registry = ToolRegistry.layer.pipe(
    Layer.provide(Skill.defaultLayer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(CrossSpawnSpawner.defaultLayer),
    Layer.provide(RepositoryCache.defaultLayer),
    Layer.provide(Git.defaultLayer),
    Layer.provide(Reference.defaultLayer),
    Layer.provide(Ripgrep.defaultLayer),
    Layer.provide(Format.defaultLayer),
    Layer.provide(RuntimeFlags.layer({ experimentalEventSystem: true })),
    Layer.provideMerge(todo),
    Layer.provideMerge(question),
    Layer.provideMerge(deps),
  )
  const trunc = Truncate.layer.pipe(Layer.provideMerge(deps))
  const proc = SessionProcessor.layer.pipe(
    Layer.provide(summary),
    Layer.provide(Image.defaultLayer),
    Layer.provide(RuntimeFlags.layer({ experimentalEventSystem: true })),
    Layer.provideMerge(deps),
  )
  const compact = SessionCompaction.layer.pipe(
    Layer.provide(RuntimeFlags.layer({ experimentalEventSystem: true })),
    Layer.provideMerge(proc),
    Layer.provideMerge(deps),
  )
  return SessionPrompt.layer.pipe(
    Layer.provide(SessionRevert.defaultLayer),
    Layer.provide(Image.defaultLayer),
    Layer.provide(Reference.defaultLayer),
    Layer.provide(summary),
    Layer.provideMerge(run),
    Layer.provideMerge(compact),
    Layer.provideMerge(proc),
    Layer.provideMerge(registry),
    Layer.provideMerge(trunc),
    Layer.provide(Instruction.defaultLayer),
    Layer.provide(SystemPrompt.defaultLayer),
    Layer.provide(RuntimeFlags.layer({ experimentalEventSystem: true })),
    Layer.provideMerge(deps),
    Layer.provide(summary),
  )
}

const cfg = {
  provider: {
    test: {
      name: "Test",
      id: "test",
      env: [],
      npm: "@ai-sdk/openai-compatible",
      models: {
        "test-model": {
          id: "test-model",
          name: "Test Model",
          attachment: false,
          reasoning: false,
          temperature: false,
          tool_call: true,
          release_date: "2025-01-01",
          limit: { context: 100000, output: 10000 },
          cost: { input: 0, output: 0 },
          options: {},
        },
      },
      options: {
        apiKey: "test-key",
        baseURL: "http://localhost:1/v1",
      },
    },
  },
}

function providerCfg(url: string) {
  return {
    ...cfg,
    provider: {
      ...cfg.provider,
      test: {
        ...cfg.provider.test,
        options: {
          ...cfg.provider.test.options,
          baseURL: url,
        },
      },
    },
  }
}

const writeConfig = Effect.fn("structured-output-retry.e2e.writeConfig")(function* (
  dir: string,
  config: Partial<Config.Info>,
) {
  const fs = yield* AppFileSystem.Service
  yield* fs.writeWithDirs(
    path.join(dir, "opencode.json"),
    JSON.stringify({ $schema: "https://opencode.ai/config.json", ...config }),
  )
})

const useServerConfig = Effect.fn("structured-output-retry.e2e.useServerConfig")(function* () {
  const { directory: dir } = yield* TestInstance
  const llm = yield* TestLLMServer
  yield* writeConfig(dir, providerCfg(llm.url))
  return { dir, llm }
})

const it = testEffect(Layer.mergeAll(TestLLMServer.layer, makePrompt()))

const schema = {
  type: "object",
  properties: { answer: { type: "number" } },
  required: ["answer"],
}

describe("structured-output retry (e2e via TestLLMServer)", () => {
  it.instance("retry succeeds on second attempt", () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig()
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "structured retry success",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hi" }],
        format: { type: "json_schema", schema, retryCount: 2 },
      })

      yield* llm.text("I prefer plain text")
      yield* llm.tool("StructuredOutput", { answer: 42 })

      const result = yield* prompt.loop({ sessionID: chat.id })

      expect(yield* llm.hits).toHaveLength(2)
      expect(result.info.role).toBe("assistant")
      if (result.info.role !== "assistant") return
      expect(result.info.structured).toEqual({ answer: 42 })

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      // Expected order: user(initial) -> assistant(failed first attempt) -> user(synthetic reminder) -> assistant(success).
      expect(msgs).toHaveLength(4)
      expect(msgs[0].info.role).toBe("user")
      expect(msgs[1].info.role).toBe("assistant")
      expect(msgs[2].info.role).toBe("user")
      expect(msgs[3].info.role).toBe("assistant")

      const firstAssistant = msgs[1]
      if (firstAssistant.info.role !== "assistant") return
      expect(firstAssistant.info.structured).toBeUndefined()

      const reminder = msgs[2]
      if (reminder.info.role !== "user") return
      expect(reminder.info.format?.type).toBe("json_schema")
      if (reminder.info.format?.type === "json_schema") {
        expect(reminder.info.format.schema).toEqual(schema)
      }
      const reminderText = reminder.parts.find((p) => p.type === "text")
      expect(reminderText?.type).toBe("text")
      if (reminderText?.type !== "text") return
      expect(reminderText.synthetic).toBe(true)
      expect(reminderText.text).toContain("StructuredOutput")

      const finalAssistant = msgs[3]
      if (finalAssistant.info.role !== "assistant") return
      expect(finalAssistant.info.structured).toEqual({ answer: 42 })
    }),
  )

  it.instance("retry exhausts attempts and produces StructuredOutputError", () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig()
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "structured retry exhaust",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hi" }],
        format: { type: "json_schema", schema, retryCount: 2 },
      })

      yield* llm.text("nope one")
      yield* llm.text("nope two")
      yield* llm.text("nope three")

      const result = yield* prompt.loop({ sessionID: chat.id })

      expect(yield* llm.hits).toHaveLength(3)
      expect(result.info.role).toBe("assistant")
      if (result.info.role !== "assistant") return
      expect(result.info.structured).toBeUndefined()
      expect(result.info.error?.name).toBe("StructuredOutputError")
      expect(result.info.error?.data).toMatchObject({ retries: 2 })

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const reminders = msgs.filter(
        (m) =>
          m.info.role === "user" &&
          m.parts.some((p) => p.type === "text" && p.synthetic === true && p.text.includes("StructuredOutput")),
      )
      expect(reminders).toHaveLength(2)
    }),
  )

  it.instance("retryCount 0 short-circuits without any retry", () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig()
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "structured retry zero",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hi" }],
        format: { type: "json_schema", schema, retryCount: 0 },
      })

      yield* llm.text("not structured")

      const result = yield* prompt.loop({ sessionID: chat.id })

      expect(yield* llm.hits).toHaveLength(1)
      expect(result.info.role).toBe("assistant")
      if (result.info.role !== "assistant") return
      expect(result.info.structured).toBeUndefined()
      expect(result.info.error?.name).toBe("StructuredOutputError")
      expect(result.info.error?.data).toMatchObject({ retries: 0 })

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const reminders = msgs.filter(
        (m) =>
          m.info.role === "user" &&
          m.parts.some((p) => p.type === "text" && p.synthetic === true && p.text.includes("StructuredOutput")),
      )
      expect(reminders).toHaveLength(0)
    }),
  )

  it.instance("format is preserved on retry — second LLM call still has StructuredOutput tool with required choice", () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig()
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "structured retry preserves format",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hi" }],
        format: { type: "json_schema", schema, retryCount: 1 },
      })

      yield* llm.text("plain text first")
      yield* llm.tool("StructuredOutput", { answer: 7 })

      const result = yield* prompt.loop({ sessionID: chat.id })

      expect(yield* llm.hits).toHaveLength(2)
      expect(result.info.role).toBe("assistant")
      if (result.info.role !== "assistant") return
      expect(result.info.structured).toEqual({ answer: 7 })

      const inputs = yield* llm.inputs
      expect(inputs).toHaveLength(2)

      // Both calls must include the StructuredOutput tool definition and tool_choice=required.
      // This proves the synthetic reminder carries the json_schema format forward so the
      // retry call still injects the tool and pins tool_choice.
      for (const body of inputs) {
        const tools = body.tools
        expect(Array.isArray(tools)).toBe(true)
        if (!Array.isArray(tools)) continue
        const names = tools
          .map((t) => {
            if (!t || typeof t !== "object") return undefined
            const fn = (t as Record<string, unknown>).function
            if (!fn || typeof fn !== "object") return undefined
            const name = (fn as Record<string, unknown>).name
            return typeof name === "string" ? name : undefined
          })
          .filter((n): n is string => typeof n === "string")
        expect(names).toContain("StructuredOutput")
        expect(body.tool_choice).toBe("required")
      }
    }),
  )
})
