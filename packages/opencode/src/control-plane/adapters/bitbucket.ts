import path from "path"
import { Schema } from "effect"
import { Global } from "@opencode-ai/core/global"
import { type WorkspaceAdapter, WorkspaceInfo } from "../types"

export const BitbucketRepo = Schema.Struct({
  project: Schema.String,
  slug: Schema.String,
  branch: Schema.String,
  subdir: Schema.String,
})
export type BitbucketRepo = Schema.Schema.Type<typeof BitbucketRepo>

export const BitbucketExtra = Schema.Struct({
  kind: Schema.Literal("bitbucket"),
  baseUrl: Schema.String,
  repos: Schema.Array(BitbucketRepo),
  credentialID: Schema.String,
  ephemeral: Schema.Boolean,
  tlsSkipVerify: Schema.optional(Schema.Boolean),
})
export type BitbucketExtra = Schema.Schema.Type<typeof BitbucketExtra>

const decodeBitbucketExtra = Schema.decodeUnknownSync(BitbucketExtra)

export const BITBUCKET_AUTH_KEY_PREFIX = "bitbucket:"

function workspaceDirectory(projectID: string, workspaceID: string): string {
  return path.join(Global.Path.data, "remote-workspaces", projectID, workspaceID)
}

async function loadDeps() {
  const [{ AppRuntime }, { Auth }, clone, { Filesystem }] = await Promise.all([
    import("@/effect/app-runtime"),
    import("@/auth"),
    import("../clone"),
    import("@/util/filesystem"),
  ])
  return { AppRuntime, Auth, clone, Filesystem }
}

async function resolveCredential(credentialID: string) {
  const { AppRuntime, Auth } = await loadDeps()
  const info = await AppRuntime.runPromise(
    Auth.Service.use((svc) => svc.get(BITBUCKET_AUTH_KEY_PREFIX + credentialID)),
  )
  if (!info) throw new Error(`Bitbucket credential not found: ${credentialID}`)
  if (info.type !== "api") throw new Error(`Bitbucket credential ${credentialID} has unexpected type: ${info.type}`)
  return { token: info.key }
}

export const BitbucketAdapter: WorkspaceAdapter = {
  name: "Bitbucket",
  description: "Connect a Bitbucket Server repository (Atlassian Bitbucket)",

  async configure(info) {
    const extra = decodeBitbucketExtra(info.extra)
    const directory = workspaceDirectory(info.projectID, info.id)
    const name = info.name && info.name.length > 0 ? info.name : deriveName(extra)
    return {
      ...info,
      type: "bitbucket",
      name,
      branch: null,
      directory,
      extra,
    }
  },

  async create(info, _env, from) {
    const extra = decodeBitbucketExtra(info.extra)
    const directory = info.directory ?? workspaceDirectory(info.projectID, info.id)
    const credential = await resolveCredential(extra.credentialID)
    const { clone } = await loadDeps()

    // When `from` is supplied this is an update — re-clone only the repos
    // whose branch/slug/project changed (others have already been cloned
    // and just sit on disk). The new ones are cloned fresh because the
    // target directory doesn't yet exist.
    let refresh: boolean[] | undefined
    if (from) {
      const prev = safeDecodeExtra(from.extra)
      const prevByKey = new Map<string, BitbucketRepo>()
      for (const r of prev?.repos ?? []) {
        prevByKey.set(`${r.subdir}`, r)
      }
      refresh = extra.repos.map((next) => {
        const previous = prevByKey.get(next.subdir)
        if (!previous) return false // brand new — let cloneAll's exists check handle it
        return (
          previous.project !== next.project ||
          previous.slug !== next.slug ||
          previous.branch !== next.branch
        )
      })
    }

    await clone.cloneAll({
      connection: { baseUrl: extra.baseUrl, tlsSkipVerify: extra.tlsSkipVerify },
      credential,
      repos: extra.repos,
      directory,
      refresh,
    })
  },

  async remove(info) {
    const directory = info.directory ?? workspaceDirectory(info.projectID, info.id)
    const { clone, AppRuntime, Auth } = await loadDeps()
    await clone.removeWorkspaceDirectory(directory)
    const extra = safeDecodeExtra(info.extra)
    if (extra?.credentialID) {
      await AppRuntime.runPromise(
        Auth.Service.use((svc) => svc.remove(BITBUCKET_AUTH_KEY_PREFIX + extra.credentialID)),
      ).catch(() => undefined)
    }
  },

  target(info) {
    const directory = info.directory ?? workspaceDirectory(info.projectID, info.id)
    return { type: "local", directory }
  },
}

function deriveName(extra: BitbucketExtra): string {
  try {
    const host = new URL(extra.baseUrl).host
    if (extra.repos.length === 1) return `${host}: ${extra.repos[0].project}/${extra.repos[0].slug}`
    if (extra.repos.length > 1) return `${host} (${extra.repos.length} repos)`
    return host
  } catch {
    return extra.baseUrl
  }
}

function safeDecodeExtra(input: unknown): BitbucketExtra | undefined {
  try {
    return decodeBitbucketExtra(input)
  } catch {
    return undefined
  }
}

const _Info = WorkspaceInfo
export type _Info = typeof _Info
