import { Hono } from "hono"
import { describeRoute, resolver, validator } from "hono-openapi"
import z from "zod"
import { Effect } from "effect"
import { listAdapters } from "@/control-plane/adapters"
import { Workspace } from "@/control-plane/workspace"
import { AppRuntime } from "@/effect/app-runtime"
import { WorkspaceAdapterEntry } from "@/control-plane/types"
import { zodObject } from "@/util/effect-zod"
import { Instance } from "@/project/instance"
import { errors } from "../../error"
import { lazy } from "@/util/lazy"
import { Auth } from "@/auth"
import { getDefaultBranch, listBranches, searchProjects, searchRepos, testConnection } from "@/control-plane/clone"
import { BITBUCKET_AUTH_KEY_PREFIX } from "@/control-plane/adapters/bitbucket"
import { randomUUID } from "crypto"

async function resolveBitbucketCredential(input: {
  token?: string
  credentialID?: string
}): Promise<{ token: string } | undefined> {
  if (input.token && input.token.length > 0) return { token: input.token }
  if (!input.credentialID) return undefined
  const stored = await AppRuntime.runPromise(
    Auth.Service.use((svc) => svc.get(BITBUCKET_AUTH_KEY_PREFIX + input.credentialID!)),
  ).catch(() => undefined)
  if (!stored || stored.type !== "api") return undefined
  return { token: stored.key }
}

export const WorkspaceRoutes = lazy(() =>
  new Hono()
    .get(
      "/adapter",
      describeRoute({
        summary: "List workspace adapters",
        description: "List all available workspace adapters for the current project.",
        operationId: "experimental.workspace.adapter.list",
        responses: {
          200: {
            description: "Workspace adapters",
            content: {
              "application/json": {
                schema: resolver(z.array(zodObject(WorkspaceAdapterEntry))),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json(await listAdapters(Instance.project.id))
      },
    )
    .post(
      "/",
      describeRoute({
        summary: "Create workspace",
        description: "Create a workspace for the current project.",
        operationId: "experimental.workspace.create",
        responses: {
          200: {
            description: "Workspace created",
            content: {
              "application/json": {
                schema: resolver(Workspace.Info.zod),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        Workspace.CreateInput.zodObject.omit({
          projectID: true,
        }),
      ),
      async (c) => {
        const body = c.req.valid("json") as Omit<Workspace.CreateInput, "projectID">
        const workspace = await AppRuntime.runPromise(
          Workspace.Service.use((svc) =>
            svc.create({
              projectID: Instance.project.id,
              ...body,
            }),
          ),
        )
        return c.json(workspace)
      },
    )
    .get(
      "/",
      describeRoute({
        summary: "List workspaces",
        description: "List all workspaces.",
        operationId: "experimental.workspace.list",
        responses: {
          200: {
            description: "Workspaces",
            content: {
              "application/json": {
                schema: resolver(z.array(Workspace.Info.zod)),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json(await AppRuntime.runPromise(Workspace.Service.use((svc) => svc.list(Instance.project))))
      },
    )
    .get(
      "/status",
      describeRoute({
        summary: "Workspace status",
        description: "Get connection status for workspaces in the current project.",
        operationId: "experimental.workspace.status",
        responses: {
          200: {
            description: "Workspace status",
            content: {
              "application/json": {
                schema: resolver(z.array(zodObject(Workspace.ConnectionStatus))),
              },
            },
          },
        },
      }),
      async (c) => {
        const result = await AppRuntime.runPromise(
          Workspace.Service.use((svc) => Effect.all([svc.list(Instance.project), svc.status()])),
        )
        const ids = new Set(result[0].map((item) => item.id))
        return c.json(result[1].filter((item) => ids.has(item.workspaceID)))
      },
    )
    .delete(
      "/:id",
      describeRoute({
        summary: "Remove workspace",
        description: "Remove an existing workspace.",
        operationId: "experimental.workspace.remove",
        responses: {
          200: {
            description: "Workspace removed",
            content: {
              "application/json": {
                schema: resolver(Workspace.Info.zod.optional()),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "param",
        z.object({
          id: zodObject(Workspace.Info).shape.id,
        }),
      ),
      async (c) => {
        const { id } = c.req.valid("param")
        return c.json(await AppRuntime.runPromise(Workspace.Service.use((svc) => svc.remove(id))))
      },
    )
    .post(
      "/bitbucket/test",
      describeRoute({
        summary: "Test Bitbucket connection",
        description: "Validate base URL + token by calling Bitbucket Server's application-properties endpoint.",
        operationId: "experimental.workspace.bitbucket.test",
        responses: {
          200: {
            description: "Connection result",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    ok: z.boolean(),
                    status: z.number().optional(),
                    version: z.string().optional(),
                    displayName: z.string().optional(),
                    message: z.string().optional(),
                  }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z.object({
          baseUrl: z.string().url(),
          token: z.string().min(1),
          tlsSkipVerify: z.boolean().optional(),
        }),
      ),
      async (c) => {
        const body = c.req.valid("json")
        const result = await testConnection(
          { baseUrl: body.baseUrl, tlsSkipVerify: body.tlsSkipVerify },
          { token: body.token },
        )
        return c.json(result)
      },
    )
    .post(
      "/bitbucket/projects",
      describeRoute({
        summary: "Search Bitbucket projects",
        description: "List projects on the Bitbucket Server installation, optionally filtered by name.",
        operationId: "experimental.workspace.bitbucket.projects.search",
        responses: {
          200: {
            description: "Project list",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    values: z.array(z.object({ key: z.string(), name: z.string() })),
                  }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z.object({
          baseUrl: z.string().url(),
          token: z.string().optional(),
          credentialID: z.string().optional(),
          tlsSkipVerify: z.boolean().optional(),
          query: z.string().optional(),
          limit: z.number().int().positive().max(200).optional(),
        }),
      ),
      async (c) => {
        const body = c.req.valid("json")
        const credential = await resolveBitbucketCredential(body)
        if (!credential) return c.json({ values: [] })
        const values = await searchProjects(
          { baseUrl: body.baseUrl, tlsSkipVerify: body.tlsSkipVerify },
          credential,
          body.query,
          body.limit ?? 25,
        )
        return c.json({ values })
      },
    )
    .post(
      "/bitbucket/repos",
      describeRoute({
        summary: "Search Bitbucket repositories",
        description: "List repositories within a Bitbucket Server project, optionally filtered by name.",
        operationId: "experimental.workspace.bitbucket.repos.search",
        responses: {
          200: {
            description: "Repository list",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    values: z.array(
                      z.object({
                        slug: z.string(),
                        name: z.string(),
                        defaultBranch: z.string().optional(),
                      }),
                    ),
                  }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z.object({
          baseUrl: z.string().url(),
          token: z.string().optional(),
          credentialID: z.string().optional(),
          tlsSkipVerify: z.boolean().optional(),
          projectKey: z.string().min(1),
          query: z.string().optional(),
          limit: z.number().int().positive().max(200).optional(),
        }),
      ),
      async (c) => {
        const body = c.req.valid("json")
        const credential = await resolveBitbucketCredential(body)
        if (!credential) return c.json({ values: [] })
        const values = await searchRepos(
          { baseUrl: body.baseUrl, tlsSkipVerify: body.tlsSkipVerify },
          credential,
          body.projectKey,
          body.query,
          body.limit ?? 25,
        )
        return c.json({ values })
      },
    )
    .post(
      "/bitbucket/branches",
      describeRoute({
        summary: "List Bitbucket branches",
        description: "List branches of a Bitbucket Server repository, optionally filtered by name.",
        operationId: "experimental.workspace.bitbucket.branches.list",
        responses: {
          200: {
            description: "Branch list",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    values: z.array(
                      z.object({
                        displayId: z.string(),
                        isDefault: z.boolean(),
                      }),
                    ),
                  }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z.object({
          baseUrl: z.string().url(),
          token: z.string().optional(),
          credentialID: z.string().optional(),
          tlsSkipVerify: z.boolean().optional(),
          projectKey: z.string().min(1),
          repoSlug: z.string().min(1),
          query: z.string().optional(),
          limit: z.number().int().positive().max(200).optional(),
        }),
      ),
      async (c) => {
        const body = c.req.valid("json")
        const credential = await resolveBitbucketCredential(body)
        if (!credential) return c.json({ values: [] })
        const values = await listBranches(
          { baseUrl: body.baseUrl, tlsSkipVerify: body.tlsSkipVerify },
          credential,
          { project: body.projectKey, slug: body.repoSlug },
          body.query,
          body.limit ?? 50,
        )
        return c.json({ values })
      },
    )
    .post(
      "/bitbucket/default-branch",
      describeRoute({
        summary: "Get repository default branch",
        description: "Resolve the default branch for a Bitbucket Server repository via REST.",
        operationId: "experimental.workspace.bitbucket.defaultBranch",
        responses: {
          200: {
            description: "Default branch (if any)",
            content: {
              "application/json": {
                schema: resolver(z.object({ branch: z.string().optional() })),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z.object({
          baseUrl: z.string().url(),
          token: z.string().optional(),
          credentialID: z.string().optional(),
          tlsSkipVerify: z.boolean().optional(),
          projectKey: z.string().min(1),
          repoSlug: z.string().min(1),
        }),
      ),
      async (c) => {
        const body = c.req.valid("json")
        const credential = await resolveBitbucketCredential(body)
        if (!credential) return c.json({})
        const branch = await getDefaultBranch(
          { baseUrl: body.baseUrl, tlsSkipVerify: body.tlsSkipVerify },
          credential,
          { project: body.projectKey, slug: body.repoSlug },
        )
        return c.json({ branch })
      },
    )
    .post(
      "/bitbucket/credential",
      describeRoute({
        summary: "Store Bitbucket credential",
        description: "Save a Bitbucket Personal Access Token under a generated credential ID.",
        operationId: "experimental.workspace.bitbucket.credential.create",
        responses: {
          200: {
            description: "Credential stored",
            content: {
              "application/json": {
                schema: resolver(z.object({ credentialID: z.string() })),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z.object({
          baseUrl: z.string().url(),
          token: z.string().min(1),
          credentialID: z.string().optional(),
        }),
      ),
      async (c) => {
        const body = c.req.valid("json")
        const credentialID = body.credentialID ?? randomUUID()
        await AppRuntime.runPromise(
          Auth.Service.use((svc) =>
            svc.set(BITBUCKET_AUTH_KEY_PREFIX + credentialID, {
              type: "api",
              key: body.token,
              metadata: { baseUrl: body.baseUrl, kind: "bitbucket" },
            }),
          ),
        )
        return c.json({ credentialID })
      },
    )
    .patch(
      "/:id/extra",
      describeRoute({
        summary: "Update workspace extra",
        description: "Replace the workspace.extra JSON. For bitbucket workspaces this re-runs cloneAll for new repos.",
        operationId: "experimental.workspace.extra.update",
        responses: {
          200: {
            description: "Workspace updated",
            content: {
              "application/json": {
                schema: resolver(Workspace.Info.zod.optional()),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "param",
        z.object({
          id: zodObject(Workspace.Info).shape.id,
        }),
      ),
      validator(
        "json",
        z.object({
          extra: z.unknown(),
        }),
      ),
      async (c) => {
        const { id } = c.req.valid("param")
        const body = c.req.valid("json")
        return c.json(
          await AppRuntime.runPromise(Workspace.Service.use((svc) => svc.updateExtra(id, body.extra))),
        )
      },
    )
    .post(
      "/warp",
      describeRoute({
        summary: "Warp session into workspace",
        description: "Move a session's sync history into the target workspace, or detach it to the local project.",
        operationId: "experimental.workspace.warp",
        responses: {
          204: {
            description: "Session warped",
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z.object({
          id: zodObject(Workspace.Info).shape.id.nullable(),
          sessionID: Workspace.SessionWarpInput.zodObject.shape.sessionID,
        }),
      ),
      async (c) => {
        const body = c.req.valid("json")
        await AppRuntime.runPromise(
          Workspace.Service.use((workspace) =>
            workspace.sessionWarp({
              workspaceID: body.id,
              sessionID: body.sessionID,
            }),
          ),
        )
        return c.body(null, 204)
      },
    ),
)
