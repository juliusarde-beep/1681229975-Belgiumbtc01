import type { ConfigProvider } from "@/config/provider"

export const ALFAGEN_PROVIDER_ID = "alfagen"
export const ALFAGEN_DEFAULT_MODEL = "Qwen/Qwen3-Coder-Next"

export const ALFAGEN_PROVIDER: ConfigProvider.Info = {
  id: ALFAGEN_PROVIDER_ID,
  name: "AlfaGen",
  npm: "@ai-sdk/openai-compatible",
  options: {
    baseURL: "https://alfagen.moscow.alfaintra.net/continue-dev",
  },
  models: {
    "Qwen/Qwen3-Coder-Next": {
      name: "ALFAGEN-QWEN3-CODER-NEXT",
      limit: { context: 256000, output: 30000 },
    },
    "MiniMaxAI/MiniMax": {
      name: "ALFAGEN-MINIMAX",
      limit: { context: 195000, output: 30000 },
      reasoning: true,
    },
    "Qwen/Qwen3.5-397B-A17B-FP8": {
      name: "ALFAGEN-QWEN3_5-379B",
      limit: { context: 131000, output: 30000 },
      reasoning: true,
    },
    "Qwen/Qwen3-Coder-30B-A3B-Instruct": {
      name: "ALFAGEN-QWEN3-CODER-30B",
      limit: { context: 256000, output: 30000 },
    },
    "moonshotai/Kimi-K2-Thinking": {
      name: "ALFAGEN-KIMI-K2-THINKING",
      limit: { context: 256000, output: 10000 },
      reasoning: true,
      interleaved: { field: "reasoning_content" },
    },
    "openai/gpt-oss-120b": {
      name: "ALFAGEN-GPT-OSS-120B",
      limit: { context: 128000, output: 10000 },
      reasoning: true,
    },
    "Qwen/Qwen3-235B-A22B-Instruct-2507-FP8": {
      name: "ALFAGEN-QWEN3",
      limit: { context: 239717, output: 10000 },
      reasoning: true,
    },
  },
}

export * as Alfagen from "./alfagen"
