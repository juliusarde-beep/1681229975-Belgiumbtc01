import type { ServerConnection } from "@/context/server"
import { authTokenFromCredentials } from "@/utils/server"

export type RepoSpec = {
  project: string
  slug: string
  branch: string
  subdir: string
}

export type BitbucketExtra = {
  kind: "bitbucket"
  baseUrl: string
  repos: RepoSpec[]
  credentialID: string
  ephemeral: boolean
  tlsSkipVerify?: boolean
}

export type WorkspaceInfo = {
  id: string
  type: string
  name: string
  branch: string | null
  directory: string | null
  extra: unknown
  projectID: string
}

export type ConnectionStatus = {
  workspaceID: string
  status: "connected" | "connecting" | "disconnected" | "error"
}

export type TestConnectionResult = {
  ok: boolean
  status?: number
  version?: string
  displayName?: string
  message?: string
}

function authHeader(server: ServerConnection.HttpBase): Record<string, string> {
  if (!server.password) return {}
  return {
    Authorization: `Basic ${authTokenFromCredentials({ username: server.username, password: server.password })}`,
  }
}

async function request<T>(
  server: ServerConnection.HttpBase,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const url = server.url.replace(/\/+$/, "") + path
  const init: RequestInit = {
    method,
    headers: {
      ...authHeader(server),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }
  const res = await fetch(url, init)
  if (!res.ok) {
    const text = await res.text().catch(() => "")
    throw new Error(`HTTP ${res.status} ${res.statusText}${text ? ": " + text : ""}`)
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

export const BitbucketApi = {
  testConnection(server: ServerConnection.HttpBase, baseUrl: string, token: string, tlsSkipVerify = false) {
    return request<TestConnectionResult>(server, "POST", "/experimental/workspace/bitbucket/test", {
      baseUrl,
      token,
      tlsSkipVerify,
    })
  },

  storeCredential(server: ServerConnection.HttpBase, baseUrl: string, token: string, credentialID?: string) {
    return request<{ credentialID: string }>(server, "POST", "/experimental/workspace/bitbucket/credential", {
      baseUrl,
      token,
      credentialID,
    })
  },

  listWorkspaces(server: ServerConnection.HttpBase) {
    return request<WorkspaceInfo[]>(server, "GET", "/experimental/workspace")
  },

  status(server: ServerConnection.HttpBase) {
    return request<ConnectionStatus[]>(server, "GET", "/experimental/workspace/status")
  },

  createWorkspace(
    server: ServerConnection.HttpBase,
    input: { type: string; branch: string | null; extra: unknown },
  ) {
    return request<WorkspaceInfo>(server, "POST", "/experimental/workspace", input)
  },

  removeWorkspace(server: ServerConnection.HttpBase, id: string) {
    return request<WorkspaceInfo | undefined>(server, "DELETE", `/experimental/workspace/${id}`)
  },

  updateExtra(server: ServerConnection.HttpBase, id: string, extra: unknown) {
    return request<WorkspaceInfo | undefined>(server, "PATCH", `/experimental/workspace/${id}/extra`, { extra })
  },

  warpSession(server: ServerConnection.HttpBase, sessionID: string, workspaceID: string | null) {
    return request<void>(server, "POST", "/experimental/workspace/warp", { id: workspaceID, sessionID })
  },

  searchProjects(
    server: ServerConnection.HttpBase,
    input: { baseUrl: string; token?: string; credentialID?: string; tlsSkipVerify?: boolean; query?: string; limit?: number },
  ) {
    return request<{ values: Array<{ key: string; name: string }> }>(
      server,
      "POST",
      "/experimental/workspace/bitbucket/projects",
      input,
    )
  },

  searchRepos(
    server: ServerConnection.HttpBase,
    input: {
      baseUrl: string
      token?: string
      credentialID?: string
      tlsSkipVerify?: boolean
      projectKey: string
      query?: string
      limit?: number
    },
  ) {
    return request<{ values: Array<{ slug: string; name: string; defaultBranch?: string }> }>(
      server,
      "POST",
      "/experimental/workspace/bitbucket/repos",
      input,
    )
  },

  defaultBranch(
    server: ServerConnection.HttpBase,
    input: {
      baseUrl: string
      token?: string
      credentialID?: string
      tlsSkipVerify?: boolean
      projectKey: string
      repoSlug: string
    },
  ) {
    return request<{ branch?: string }>(server, "POST", "/experimental/workspace/bitbucket/default-branch", input)
  },

  listBranches(
    server: ServerConnection.HttpBase,
    input: {
      baseUrl: string
      token?: string
      credentialID?: string
      tlsSkipVerify?: boolean
      projectKey: string
      repoSlug: string
      query?: string
      limit?: number
    },
  ) {
    return request<{ values: Array<{ displayId: string; isDefault: boolean }> }>(
      server,
      "POST",
      "/experimental/workspace/bitbucket/branches",
      input,
    )
  },
}

export type ParsedBitbucketUrl = {
  baseUrl: string
  project: string
  slug: string
  branch?: string
}

const BROWSE_RE = /^\/projects\/([^/]+)\/repos\/([^/]+?)(?:\/browse|\/?)?$/i
const SCM_RE = /^\/scm\/([^/]+)\/(.+?)(?:\.git)?\/?$/i

export function parseBitbucketUrl(input: string): ParsedBitbucketUrl | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null

  const baseUrl = `${url.protocol}//${url.host}`

  // /projects/<KEY>/repos/<slug>[/browse]
  const browse = BROWSE_RE.exec(url.pathname)
  if (browse) {
    const project = decodeURIComponent(browse[1])
    const slug = decodeURIComponent(browse[2])
    let branch: string | undefined
    const at = url.searchParams.get("at")
    if (at && at.startsWith("refs/heads/")) {
      branch = at.slice("refs/heads/".length)
    }
    return { baseUrl, project, slug, branch }
  }

  // /scm/<KEY>/<slug>.git
  const scm = SCM_RE.exec(url.pathname)
  if (scm) {
    return {
      baseUrl,
      project: decodeURIComponent(scm[1]),
      slug: decodeURIComponent(scm[2]),
    }
  }

  return null
}
