import path from "path"
import fs from "fs/promises"
import { randomUUID } from "crypto"
import { Global } from "@opencode-ai/core/global"
import { Filesystem } from "@/util/filesystem"
import { Process } from "@/util/process"
import { Archive } from "@/util/archive"
import { which } from "@/util/which"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "control-plane.clone" })

export interface RepoSpec {
  readonly project: string
  readonly slug: string
  readonly branch: string
  readonly subdir: string
}

export interface Credential {
  readonly token: string
}

export interface ConnectionInfo {
  readonly baseUrl: string
  readonly tlsSkipVerify?: boolean
}

export class CloneError extends Error {
  readonly repo?: RepoSpec
  override readonly cause?: unknown
  constructor(message: string, repo?: RepoSpec, cause?: unknown) {
    super(message)
    this.name = "CloneError"
    this.repo = repo
    this.cause = cause
  }
}

export function hasGit(): boolean {
  return which("git") !== null
}

function authHeader(credential: Credential): Record<string, string> {
  return {
    Authorization: `Bearer ${credential.token}`,
  }
}

function repoUrl(connection: ConnectionInfo, repo: RepoSpec): string {
  const base = connection.baseUrl.replace(/\/+$/, "")
  return `${base}/scm/${repo.project}/${repo.slug}.git`
}

export async function getDefaultBranch(
  connection: ConnectionInfo,
  credential: Credential,
  repo: Pick<RepoSpec, "project" | "slug">,
  abort?: AbortSignal,
): Promise<string | undefined> {
  const base = connection.baseUrl.replace(/\/+$/, "")
  const url = `${base}/rest/api/latest/projects/${encodeURIComponent(repo.project)}/repos/${encodeURIComponent(repo.slug)}/branches/default`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  const composite = abort
    ? (() => {
        if (abort.aborted) controller.abort()
        else abort.addEventListener("abort", () => controller.abort(), { once: true })
        return controller.signal
      })()
    : controller.signal
  try {
    const response = await fetch(url, {
      headers: authHeader(credential),
      signal: composite,
    })
    if (!response.ok) return undefined
    const json = (await response.json()) as { displayId?: string; id?: string }
    if (json.displayId && json.displayId.length > 0) return json.displayId
    if (json.id && json.id.startsWith("refs/heads/")) return json.id.slice("refs/heads/".length)
    return undefined
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

function archiveUrl(connection: ConnectionInfo, repo: RepoSpec): string {
  const base = connection.baseUrl.replace(/\/+$/, "")
  const branch = encodeURIComponent(`refs/heads/${repo.branch}`)
  return `${base}/rest/api/latest/projects/${repo.project}/repos/${repo.slug}/archive?format=zip&at=${branch}`
}

async function ensureDir(dir: string) {
  await fs.mkdir(dir, { recursive: true })
}

async function rmrf(dir: string) {
  await fs.rm(dir, { recursive: true, force: true })
}

async function cloneWithGit(
  connection: ConnectionInfo,
  credential: Credential,
  repo: RepoSpec,
  target: string,
  abort?: AbortSignal,
): Promise<void> {
  const cleanUrl = repoUrl(connection, repo)
  // Bitbucket Server (and most "Authorization: Bearer"-compatible self-hosted
  // git servers) reject the `https://x-token-auth:<token>@host` URL convention
  // that's specific to Bitbucket Cloud. Pass the bearer header directly via
  // `http.extraHeader` instead — same scheme used for REST in authHeader() —
  // which works on both Bitbucket Server PATs and Cloud app passwords.
  const env: NodeJS.ProcessEnv = {
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "/bin/echo",
  }
  if (connection.tlsSkipVerify) env.GIT_SSL_NO_VERIFY = "true"

  await ensureDir(path.dirname(target))

  const baseArgs = [
    "git",
    "-c",
    `http.extraHeader=Authorization: Bearer ${credential.token}`,
    "clone",
    "--depth=1",
  ]

  const cloneWithBranch = async (branchName: string) =>
    Process.run([...baseArgs, "--single-branch", "--branch", branchName, cleanUrl, target], { env, abort })
  const cloneAnyHead = async () => Process.run([...baseArgs, cleanUrl, target], { env, abort })

  const wantsBranch = repo.branch.length > 0

  try {
    if (wantsBranch) {
      await cloneWithBranch(repo.branch)
    } else {
      await cloneAnyHead()
    }
  } catch (err) {
    const message = (err as Error).message ?? ""
    const branchMissing =
      wantsBranch && /Remote branch .* not found in upstream/i.test(message)
    if (!branchMissing) {
      await rmrf(target).catch(() => undefined)
      throw new CloneError(
        `git clone failed for ${repo.project}/${repo.slug}@${repo.branch}: ${redactSecret(message, credential.token)}`,
        repo,
        err,
      )
    }
    await rmrf(target).catch(() => undefined)
    log.info("requested branch missing, asking Bitbucket Server for the repo default", {
      repo: `${repo.project}/${repo.slug}`,
      requested: repo.branch,
    })
    const fallback = await getDefaultBranch(connection, credential, repo, abort)
    try {
      if (fallback && fallback !== repo.branch) {
        await cloneWithBranch(fallback)
      } else {
        await cloneAnyHead()
      }
    } catch (retryErr) {
      await rmrf(target).catch(() => undefined)
      throw new CloneError(
        `git clone failed for ${repo.project}/${repo.slug}${fallback ? `@${fallback}` : ""}: ${redactSecret((retryErr as Error).message, credential.token)}`,
        repo,
        retryErr,
      )
    }
  }

  await Process.run(["git", "remote", "set-url", "origin", cleanUrl], {
    cwd: target,
    nothrow: true,
  }).catch(() => undefined)
}

function redactSecret(message: string, secret: string): string {
  if (!secret) return message
  return message.split(secret).join("***")
}

async function cloneViaArchive(
  connection: ConnectionInfo,
  credential: Credential,
  repo: RepoSpec,
  target: string,
  abort?: AbortSignal,
): Promise<void> {
  const url = archiveUrl(connection, repo)
  const tmpZip = path.join(Global.Path.tmp, `bitbucket-archive-${randomUUID()}.zip`)
  const stagingDir = path.join(Global.Path.tmp, `bitbucket-extract-${randomUUID()}`)

  try {
    const response = await fetch(url, {
      headers: authHeader(credential),
      signal: abort,
    })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`)
    }
    if (!response.body) throw new Error("Archive response has no body")

    const arr = new Uint8Array(await response.arrayBuffer())
    await fs.writeFile(tmpZip, arr)

    await ensureDir(stagingDir)
    await Archive.extractZip(tmpZip, stagingDir)

    const entries = await fs.readdir(stagingDir, { withFileTypes: true })
    const dirs = entries.filter((e) => e.isDirectory())

    await ensureDir(path.dirname(target))
    if (dirs.length === 1) {
      await fs.rename(path.join(stagingDir, dirs[0].name), target)
    } else {
      await fs.rename(stagingDir, target)
    }
  } catch (err) {
    await rmrf(target).catch(() => undefined)
    throw new CloneError(
      `archive download failed for ${repo.project}/${repo.slug}@${repo.branch}: ${(err as Error).message}`,
      repo,
      err,
    )
  } finally {
    await rmrf(tmpZip).catch(() => undefined)
    await rmrf(stagingDir).catch(() => undefined)
  }
}

async function cloneOne(
  connection: ConnectionInfo,
  credential: Credential,
  repo: RepoSpec,
  target: string,
  abort?: AbortSignal,
): Promise<{ method: "git" | "archive" }> {
  if (hasGit()) {
    await cloneWithGit(connection, credential, repo, target, abort)
    return { method: "git" }
  }
  log.info("git binary not found, falling back to REST archive", { repo: `${repo.project}/${repo.slug}` })
  await cloneViaArchive(connection, credential, repo, target, abort)
  return { method: "archive" }
}

export interface CloneAllOptions {
  readonly connection: ConnectionInfo
  readonly credential: Credential
  readonly repos: ReadonlyArray<RepoSpec>
  readonly directory: string
  readonly concurrency?: number
  readonly abort?: AbortSignal
}

export async function cloneAll(opts: CloneAllOptions): Promise<void> {
  const concurrency = opts.concurrency ?? 2
  await ensureDir(opts.directory)

  const queue: RepoSpec[] = []
  for (const repo of opts.repos) {
    const target = path.join(opts.directory, repo.subdir)
    if (await Filesystem.exists(target)) continue
    queue.push(repo)
  }

  const errors: CloneError[] = []
  let cursor = 0
  const worker = async () => {
    while (cursor < queue.length) {
      const i = cursor++
      const repo = queue[i]
      const target = path.join(opts.directory, repo.subdir)
      try {
        await cloneOne(opts.connection, opts.credential, repo, target, opts.abort)
      } catch (err) {
        const cloneErr = err instanceof CloneError ? err : new CloneError(String(err), repo, err)
        errors.push(cloneErr)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()))

  if (errors.length > 0) {
    throw new CloneError(errors.map((e) => e.message).join("\n"), errors[0]?.repo, errors)
  }
}

export interface TestConnectionResult {
  readonly ok: boolean
  readonly status?: number
  readonly version?: string
  readonly displayName?: string
  readonly message?: string
}

export async function testConnection(
  connection: ConnectionInfo,
  credential: Credential,
  abort?: AbortSignal,
): Promise<TestConnectionResult> {
  const base = connection.baseUrl.replace(/\/+$/, "")
  const url = `${base}/rest/api/latest/application-properties`
  try {
    const response = await fetch(url, {
      headers: authHeader(credential),
      signal: abort,
    })
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        message: `HTTP ${response.status} ${response.statusText}`,
      }
    }
    const json = (await response.json()) as { version?: string; displayName?: string }
    return {
      ok: true,
      status: response.status,
      version: json.version,
      displayName: json.displayName,
    }
  } catch (err) {
    return {
      ok: false,
      message: (err as Error).message,
    }
  }
}

export async function removeWorkspaceDirectory(directory: string): Promise<void> {
  await rmrf(directory)
}

export * as RemoteGitClone from "./clone"
