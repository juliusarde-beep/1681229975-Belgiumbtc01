import { beforeEach, describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { eq } from "drizzle-orm"
import { DataMigration } from "@/data-migration"
import { DataMigrationTable } from "@/data-migration.sql"
import { ProjectID } from "@/project/schema"
import { ProjectTable } from "@/project/project.sql"
import { SessionID } from "@/session/schema"
import { SessionTable } from "@/session/session.sql"
import { EventSequenceTable, EventTable } from "@/sync/event.sql"
import { Database } from "@/storage/db"
import { pollWithTimeout, it } from "../lib/effect"

beforeEach(() => {
  Database.close()
})

describe("path storage data migration", () => {
  it.live("normalizes existing Windows storage paths without resolving aliases", () =>
    Effect.gen(function* () {
      if (process.platform !== "win32") return

      yield* Effect.sync(() => {
        const db = Database.Client()
        db.$client.run(
          "INSERT INTO project (id, worktree, vcs, time_created, time_updated, sandboxes) VALUES (?, ?, ?, ?, ?, ?)",
          ["project_path", "Z:\\Repo\\Thing\\", "git", 1, 2, JSON.stringify(["Z:\\Repo\\Thing\\sandbox"])],
        )
        db.$client.run(
          "INSERT INTO session (id, project_id, slug, directory, path, title, version, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          ["ses_path", "project_path", "path", "Z:\\Repo\\Thing\\packages\\api", "D:\\Other\\Project", "Path", "test", 3, 4],
        )
        db.insert(EventSequenceTable).values({ aggregate_id: "ses_path", seq: 0 }).run()
        db.$client.run("INSERT INTO event (id, aggregate_id, seq, type, data) VALUES (?, ?, ?, ?, ?)", [
          "evt_path",
          "ses_path",
          0,
          "session.created.1",
          JSON.stringify({
            sessionID: "ses_path",
            info: { directory: "Z:\\Repo\\Thing\\packages\\api", path: "packages\\api" },
          }),
        ])
      })

      yield* Layer.build(DataMigration.layer)

      const rows = yield* pollWithTimeout(
        Effect.sync(() =>
          Database.use((db) => {
            const completed = db
              .select()
              .from(DataMigrationTable)
              .where(eq(DataMigrationTable.name, "normalize_storage_paths_to_forward_slashes"))
              .get()
            if (!completed) return
            return {
              project: db.select().from(ProjectTable).where(eq(ProjectTable.id, ProjectID.make("project_path"))).get(),
              session: db.select().from(SessionTable).where(eq(SessionTable.id, SessionID.make("ses_path"))).get(),
              event: db.select().from(EventTable).where(eq(EventTable.id, "evt_path")).get(),
            }
          }),
        ),
        "path storage migration did not complete",
      )

      expect(String(rows.project?.worktree)).toBe("Z:/Repo/Thing/")
      expect(rows.project?.time_updated).toBe(2)
      expect(rows.project?.sandboxes.map(String)).toEqual(["Z:/Repo/Thing/sandbox"])
      expect(String(rows.session?.directory)).toBe("Z:/Repo/Thing/packages/api")
      expect(String(rows.session?.path)).toBe("D:/Other/Project")
      expect(rows.session?.time_updated).toBe(4)
      expect((rows.event?.data as { info?: unknown } | undefined)?.info).toEqual({
        directory: "Z:/Repo/Thing/packages/api",
        path: "packages/api",
      })
    }),
  )
})
