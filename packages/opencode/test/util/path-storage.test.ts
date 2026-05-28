import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "fs"
import { execFileSync } from "child_process"
import os from "os"
import path from "path"
import * as PathStorage from "@/util/path-storage"

type Expect<T extends true> = T
type _AbsolutePathName = Expect<ReturnType<typeof PathStorage.absolute> extends PathStorage.AbsolutePath ? true : false>
type _RelativePathName = Expect<ReturnType<typeof PathStorage.relative> extends PathStorage.RelativePath ? true : false>
type _PathName = Expect<ReturnType<typeof PathStorage.path> extends PathStorage.Path ? true : false>

function withPlatform<T>(platform: NodeJS.Platform, fn: () => T) {
  const original = Object.getOwnPropertyDescriptor(process, "platform")
  Object.defineProperty(process, "platform", { value: platform })
  try {
    return fn()
  } finally {
    if (original) Object.defineProperty(process, "platform", original)
  }
}

describe("PathStorage", () => {
  test("keeps POSIX paths byte-for-byte", () => {
    if (process.platform === "win32") return

    expect(String(PathStorage.absolute("/tmp/foo\\bar"))).toBe("/tmp/foo\\bar")
    expect(String(PathStorage.relative("src\\file.ts"))).toBe("src\\file.ts")
    expect(PathStorage.toPlatform(PathStorage.absolute("/tmp/foo\\bar"))).toBe("/tmp/foo\\bar")
  })

  test("converts only Windows separators", () => {
    if (process.platform !== "win32") return

    expect(String(PathStorage.absolute("Z:\\Thing"))).toBe("Z:/Thing")
    expect(String(PathStorage.absolute("C:\\Repo\\.\\Thing\\"))).toBe("C:/Repo/./Thing/")
    expect(String(PathStorage.absolute("\\\\server\\share\\Thing"))).toBe("//server/share/Thing")
    expect(String(PathStorage.absolute("\\\\?\\Z:\\Thing"))).toBe("//?/Z:/Thing")
    expect(String(PathStorage.absolute("\\\\?\\UNC\\server\\share\\Thing"))).toBe("//?/UNC/server/share/Thing")
    expect(String(PathStorage.relative("packages\\api"))).toBe("packages/api")
    expect(String(PathStorage.path("packages\\api"))).toBe("packages/api")
    expect(String(PathStorage.path("D:\\Repo"))).toBe("D:/Repo")
    expect(PathStorage.toPlatform(PathStorage.absolute("/"))).toBe("/")
    expect(PathStorage.toPlatform(PathStorage.absolute("/tmp/project"))).toBe("/tmp/project")
    expect(PathStorage.toPlatform(PathStorage.absolute("Z:\\Thing"))).toBe("Z:\\Thing")
    expect(PathStorage.toPlatform(PathStorage.absolute("\\\\server\\share\\Thing"))).toBe("\\\\server\\share\\Thing")
  })

  test("rejects paths that do not match the requested storage form", () => {
    if (process.platform === "win32") {
      expect(() => PathStorage.absolute("packages\\api")).toThrow()
      expect(() => PathStorage.relative("C:\\Repo")).toThrow()
      expect(() => PathStorage.relative("\\\\server\\share\\Thing")).toThrow()
      return
    }

    expect(() => PathStorage.absolute("src/file.ts")).toThrow()
    expect(() => PathStorage.relative("/tmp/file.ts")).toThrow()
  })

  test("accepts Windows storage absolute paths on POSIX hosts", () => {
    withPlatform("linux", () => {
      expect(String(PathStorage.absolute("C:/Repo/project"))).toBe("C:/Repo/project")
      expect(String(PathStorage.absolute("C:\\Repo\\project"))).toBe("C:/Repo/project")
      expect(String(PathStorage.path("C:/Repo/project"))).toBe("C:/Repo/project")
    })
  })

  test("does not resolve Windows junctions", () => {
    if (process.platform !== "win32") return

    const root = mkdtempSync(path.join(os.tmpdir(), "opencode-path-storage-"))
    try {
      const target = path.join(root, "target")
      const child = path.join(target, "child")
      const junction = path.join(root, "junction")
      mkdirSync(child, { recursive: true })
      symlinkSync(target, junction, "junction")

      const visible = path.join(junction, "child")
      expect(String(PathStorage.absolute(visible))).toBe(visible.replaceAll("\\", "/"))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("does not resolve Windows drive aliases", () => {
    if (process.platform !== "win32") return

    const drive = Array.from("ZYXWVUTSRQPONM").find((letter) => !existsSync(`${letter}:\\`))
    if (!drive) return

    const root = mkdtempSync(path.join(os.tmpdir(), "opencode-path-storage-"))
    try {
      mkdirSync(path.join(root, "child"), { recursive: true })
      execFileSync("subst", [`${drive}:`, root], { stdio: "ignore" })

      expect(String(PathStorage.absolute(`${drive}:\\child`))).toBe(`${drive}:/child`)
    } finally {
      try {
        execFileSync("subst", [`${drive}:`, "/D"], { stdio: "ignore" })
      } catch {}
      rmSync(root, { recursive: true, force: true })
    }
  })
})
