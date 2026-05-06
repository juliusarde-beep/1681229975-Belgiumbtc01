import { Schema } from "effect"
import { zod } from "@/util/effect-zod"
import { withStatics } from "@/util/schema"

export const Info = Schema.Struct({
  summarize: Schema.optional(Schema.Boolean).annotate({
    description:
      "Enable automatic session diff summarization during prompt processing. When false, opencode skips background session summary and per-message diff updates. Defaults to true.",
  }),
})
  .annotate({ identifier: "SessionConfig" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))

export type Info = Schema.Schema.Type<typeof Info>

export * as ConfigSession from "./session"
