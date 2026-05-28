import { afterEach, describe, expect } from "bun:test"
import { mkdir } from "fs/promises"
import path from "path"
import { Effect, Layer } from "effect"
import { BackgroundJob } from "@/background/job"
import { Bus } from "@/bus"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Session } from "@/session/session"
import { Storage } from "@/storage/storage"
import { Database } from "@/storage/db"
import { SyncEvent } from "@/sync"
import { EventTable } from "@/sync/event.sql"
import { SessionTable } from "@/session/session.sql"
import { eq } from "drizzle-orm"
import { disposeAllInstances, provideInstance, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const layer = Session.layer.pipe(
  Layer.provideMerge(SyncEvent.layer.pipe(Layer.provide(RuntimeFlags.layer({ experimentalWorkspaces: true })), Layer.provideMerge(Bus.layer))),
  Layer.provide(Storage.defaultLayer),
  Layer.provide(RuntimeFlags.layer({ experimentalWorkspaces: true })),
  Layer.provide(BackgroundJob.defaultLayer),
)

const it = testEffect(layer)

describe("session event storage", () => {
  it.instance(
    "persists session event paths with storage path invariants",
    () =>
      Effect.gen(function* () {
        if (process.platform !== "win32") return

        const test = yield* TestInstance
        const directory = path.join(test.directory, "packages", "api")
        yield* Effect.promise(() => mkdir(directory, { recursive: true }))

        const created = yield* Session.use.create({ title: "event-storage" }).pipe(provideInstance(directory))
        const row = Database.use((db) =>
          db.select({ data: EventTable.data }).from(EventTable).where(eq(EventTable.aggregate_id, created.id)).get(),
        )
        const info = (row?.data as { info?: { directory?: string; path?: string } } | undefined)?.info

        expect(info?.directory).toBe(directory.replaceAll("\\", "/"))
        expect(info?.path).toBe("packages/api")
      }),
    { git: true },
  )

  it.instance(
    "projects replayed session update paths with storage path invariants",
    () =>
      Effect.gen(function* () {
        if (process.platform !== "win32") return

        const created = yield* Session.use.create({ title: "event-update-storage" })
        yield* SyncEvent.use.replay({
          id: "evt_update_path_storage",
          aggregateID: created.id,
          seq: 1,
          type: SyncEvent.versionedType(Session.Event.Updated.type, Session.Event.Updated.version),
          data: {
            sessionID: created.id,
            info: {
              directory: "C:\\Repos\\Thing\\packages\\api",
              path: "packages\\api",
            },
          },
        })

        const row = Database.use((db) => ({
          event: db.select({ data: EventTable.data }).from(EventTable).where(eq(EventTable.id, "evt_update_path_storage")).get(),
          session: db.select().from(SessionTable).where(eq(SessionTable.id, created.id)).get(),
        }))
        const info = (row.event?.data as { info?: { directory?: string; path?: string } } | undefined)?.info

        expect(info).toEqual({ directory: "C:/Repos/Thing/packages/api", path: "packages/api" })
        expect(String(row.session?.directory)).toBe("C:/Repos/Thing/packages/api")
        expect(String(row.session?.path)).toBe("packages/api")
      }),
    { git: true },
  )
})

afterEach(async () => {
  await disposeAllInstances()
})
