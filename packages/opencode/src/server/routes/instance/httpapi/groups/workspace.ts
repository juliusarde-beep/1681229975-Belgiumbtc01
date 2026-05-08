import { Workspace } from "@/control-plane/workspace"
import { WorkspaceAdapterEntry } from "@/control-plane/types"
import { Schema, Struct } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware } from "../middleware/workspace-routing"
import { described } from "./metadata"

const root = "/experimental/workspace"
export const CreatePayload = Schema.Struct(Struct.omit(Workspace.CreateInput.fields, ["projectID"]))
export const WarpPayload = Schema.Struct({
  id: Schema.NullOr(Workspace.Info.fields.id),
  sessionID: Workspace.SessionWarpInput.fields.sessionID,
})

const BitbucketCredentialRef = {
  baseUrl: Schema.String,
  token: Schema.optional(Schema.String),
  credentialID: Schema.optional(Schema.String),
  tlsSkipVerify: Schema.optional(Schema.Boolean),
}

export const BitbucketTestPayload = Schema.Struct({
  baseUrl: Schema.String,
  token: Schema.String,
  tlsSkipVerify: Schema.optional(Schema.Boolean),
})

export const BitbucketTestResult = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.optional(Schema.Number),
  version: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
})

export const BitbucketCredentialPayload = Schema.Struct({
  baseUrl: Schema.String,
  token: Schema.String,
  credentialID: Schema.optional(Schema.String),
})

export const BitbucketCredentialResult = Schema.Struct({
  credentialID: Schema.String,
})

export const WorkspaceExtraPayload = Schema.Struct({
  extra: Schema.Unknown,
})

export const BitbucketSearchProjectsPayload = Schema.Struct({
  ...BitbucketCredentialRef,
  query: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.Int),
})

export const BitbucketSearchProjectsResult = Schema.Struct({
  values: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      name: Schema.String,
    }),
  ),
})

export const BitbucketSearchReposPayload = Schema.Struct({
  ...BitbucketCredentialRef,
  projectKey: Schema.String,
  query: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.Int),
})

export const BitbucketSearchReposResult = Schema.Struct({
  values: Schema.Array(
    Schema.Struct({
      slug: Schema.String,
      name: Schema.String,
      defaultBranch: Schema.optional(Schema.String),
    }),
  ),
})

export const BitbucketDefaultBranchPayload = Schema.Struct({
  ...BitbucketCredentialRef,
  projectKey: Schema.String,
  repoSlug: Schema.String,
})

export const BitbucketDefaultBranchResult = Schema.Struct({
  branch: Schema.optional(Schema.String),
})

export const BitbucketListBranchesPayload = Schema.Struct({
  ...BitbucketCredentialRef,
  projectKey: Schema.String,
  repoSlug: Schema.String,
  query: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.Int),
})

export const BitbucketListBranchesResult = Schema.Struct({
  values: Schema.Array(
    Schema.Struct({
      displayId: Schema.String,
      isDefault: Schema.Boolean,
    }),
  ),
})

export const WorkspacePaths = {
  adapters: `${root}/adapter`,
  list: root,
  status: `${root}/status`,
  remove: `${root}/:id`,
  warp: `${root}/warp`,
  bitbucketTest: `${root}/bitbucket/test`,
  bitbucketCredential: `${root}/bitbucket/credential`,
  bitbucketProjects: `${root}/bitbucket/projects`,
  bitbucketRepos: `${root}/bitbucket/repos`,
  bitbucketDefaultBranch: `${root}/bitbucket/default-branch`,
  bitbucketBranches: `${root}/bitbucket/branches`,
  extra: `${root}/:id/extra`,
} as const

export const WorkspaceApi = HttpApi.make("workspace")
  .add(
    HttpApiGroup.make("workspace")
      .add(
        HttpApiEndpoint.get("adapters", WorkspacePaths.adapters, {
          success: described(Schema.Array(WorkspaceAdapterEntry), "Workspace adapters"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.workspace.adapter.list",
            summary: "List workspace adapters",
            description: "List all available workspace adapters for the current project.",
          }),
        ),
        HttpApiEndpoint.get("list", WorkspacePaths.list, {
          success: described(Schema.Array(Workspace.Info), "Workspaces"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.workspace.list",
            summary: "List workspaces",
            description: "List all workspaces.",
          }),
        ),
        HttpApiEndpoint.post("create", WorkspacePaths.list, {
          payload: CreatePayload,
          success: described(Workspace.Info, "Workspace created"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.workspace.create",
            summary: "Create workspace",
            description: "Create a workspace for the current project.",
          }),
        ),
        HttpApiEndpoint.get("status", WorkspacePaths.status, {
          success: described(Schema.Array(Workspace.ConnectionStatus), "Workspace status"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.workspace.status",
            summary: "Workspace status",
            description: "Get connection status for workspaces in the current project.",
          }),
        ),
        HttpApiEndpoint.delete("remove", WorkspacePaths.remove, {
          params: { id: Workspace.Info.fields.id },
          success: described(Schema.UndefinedOr(Workspace.Info), "Workspace removed"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.workspace.remove",
            summary: "Remove workspace",
            description: "Remove an existing workspace.",
          }),
        ),
        HttpApiEndpoint.post("warp", WorkspacePaths.warp, {
          payload: WarpPayload,
          success: described(HttpApiSchema.NoContent, "Session warped"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.workspace.warp",
            summary: "Warp session into workspace",
            description: "Move a session's sync history into the target workspace, or detach it to the local project.",
          }),
        ),
        HttpApiEndpoint.post("bitbucketTest", WorkspacePaths.bitbucketTest, {
          payload: BitbucketTestPayload,
          success: described(BitbucketTestResult, "Connection result"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.workspace.bitbucket.test",
            summary: "Test Bitbucket connection",
            description:
              "Validate base URL + token by calling Bitbucket Server's application-properties endpoint.",
          }),
        ),
        HttpApiEndpoint.post("bitbucketCredential", WorkspacePaths.bitbucketCredential, {
          payload: BitbucketCredentialPayload,
          success: described(BitbucketCredentialResult, "Credential stored"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.workspace.bitbucket.credential.create",
            summary: "Store Bitbucket credential",
            description: "Save a Bitbucket Personal Access Token under a generated credential ID.",
          }),
        ),
        HttpApiEndpoint.post("bitbucketProjects", WorkspacePaths.bitbucketProjects, {
          payload: BitbucketSearchProjectsPayload,
          success: described(BitbucketSearchProjectsResult, "Project list"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.workspace.bitbucket.projects.search",
            summary: "Search Bitbucket projects",
            description: "List projects on the Bitbucket Server installation, optionally filtered by name.",
          }),
        ),
        HttpApiEndpoint.post("bitbucketRepos", WorkspacePaths.bitbucketRepos, {
          payload: BitbucketSearchReposPayload,
          success: described(BitbucketSearchReposResult, "Repository list"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.workspace.bitbucket.repos.search",
            summary: "Search Bitbucket repositories",
            description: "List repositories within a Bitbucket Server project, optionally filtered by name.",
          }),
        ),
        HttpApiEndpoint.post("bitbucketDefaultBranch", WorkspacePaths.bitbucketDefaultBranch, {
          payload: BitbucketDefaultBranchPayload,
          success: described(BitbucketDefaultBranchResult, "Default branch (if any)"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.workspace.bitbucket.defaultBranch",
            summary: "Get repository default branch",
            description: "Resolve the default branch for a Bitbucket Server repository via REST.",
          }),
        ),
        HttpApiEndpoint.post("bitbucketBranches", WorkspacePaths.bitbucketBranches, {
          payload: BitbucketListBranchesPayload,
          success: described(BitbucketListBranchesResult, "Branch list"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.workspace.bitbucket.branches.list",
            summary: "List Bitbucket branches",
            description: "List branches of a Bitbucket Server repository, optionally filtered by name.",
          }),
        ),
        HttpApiEndpoint.patch("extra", WorkspacePaths.extra, {
          params: { id: Workspace.Info.fields.id },
          payload: WorkspaceExtraPayload,
          success: described(Schema.UndefinedOr(Workspace.Info), "Workspace updated"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.workspace.extra.update",
            summary: "Update workspace extra",
            description:
              "Replace the workspace.extra JSON. For bitbucket workspaces this re-runs cloneAll for new repos.",
          }),
        ),
      )
      .annotateMerge(OpenApi.annotations({ title: "workspace", description: "Experimental HttpApi workspace routes." }))
      .middleware(InstanceContextMiddleware)
      .middleware(WorkspaceRoutingMiddleware)
      .middleware(Authorization),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "opencode experimental HttpApi",
      version: "0.0.1",
      description: "Experimental HttpApi surface for selected instance routes.",
    }),
  )
