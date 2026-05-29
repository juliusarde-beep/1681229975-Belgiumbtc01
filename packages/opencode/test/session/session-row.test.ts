import { describe, expect, test } from "bun:test"
import { Session } from "@/session/session"
import { ProjectID } from "@/project/schema"
import { SessionID } from "@/session/schema"

describe("Session.toRow", () => {
  test("stores session paths with storage path invariants", () => {
    if (process.platform !== "win32") return

    const row = Session.toRow({
      id: SessionID.make("ses_storage_path"),
      slug: "storage-path",
      projectID: ProjectID.make("project_storage_path"),
      directory: "C:\\Repo\\packages\\api",
      path: "packages\\api",
      title: "Storage Path",
      version: "test",
      time: { created: 1, updated: 1 },
    })

    expect(String(row.directory)).toBe("C:/Repo/packages/api")
    expect(String(row.path)).toBe("packages/api")
  })

  test("stores global cross-drive session paths when relative path is absolute", () => {
    if (process.platform !== "win32") return

    const row = Session.toRow({
      id: SessionID.make("ses_global_cross_drive"),
      slug: "global-cross-drive",
      projectID: ProjectID.global,
      directory: "D:\\Repo",
      path: "D:\\Repo",
      title: "Global Cross Drive",
      version: "test",
      time: { created: 1, updated: 1 },
    })

    expect(String(row.path)).toBe("D:/Repo")
  })
})
