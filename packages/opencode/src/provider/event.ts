import { Schema, Effect } from "effect"
import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import { Auth } from "@/auth"
import { AppRuntime } from "@/effect/app-runtime"

export const Event = {
  CredentialInvalidated: BusEvent.define(
    "provider.credential.invalidated",
    Schema.Struct({
      providerID: Schema.String,
      reason: Schema.Literals(["unauthorized", "forbidden"]),
    }),
  ),
}

export function notifyCredentialInvalidated(providerID: string, statusCode: 401 | 403) {
  const reason = statusCode === 401 ? ("unauthorized" as const) : ("forbidden" as const)
  void AppRuntime.runPromise(
    Auth.Service.use((s) => s.remove(providerID)).pipe(Effect.catch(() => Effect.void)),
  )
    .then(() => Bus.publish(Event.CredentialInvalidated, { providerID, reason }))
    .catch(() => undefined)
}

export * as ProviderEvent from "./event"
