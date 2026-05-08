import { Button } from "@opencode-ai/ui/button"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { TextField } from "@opencode-ai/ui/text-field"
import { Switch } from "@opencode-ai/ui/switch"
import { showToast } from "@opencode-ai/ui/toast"
import { useMutation } from "@tanstack/solid-query"
import { useQuery } from "@tanstack/solid-query"
import { For, Show, createMemo, createSignal, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import {
  BitbucketApi,
  parseBitbucketUrl,
  type BitbucketExtra,
  type RepoSpec,
  type WorkspaceInfo,
} from "@/utils/bitbucket-api"
import { trackWorkspaceClone } from "@/utils/workspace-clone-toast"

type FormRepo = { project: string; slug: string; branch: string; subdir: string }
type ProjectSuggestion = { key: string; name: string }
type RepoSuggestion = { slug: string; name: string; defaultBranch?: string }

const defaultRepo = (): FormRepo => ({ project: "", slug: "", branch: "", subdir: "" })

function isValidUrl(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === "http:" || url.protocol === "https:"
  } catch {
    return false
  }
}

export const DialogConnectRepo: Component<{
  workspace?: WorkspaceInfo
  /**
   * Append-mode: target an existing workspace and add a new repo entry to
   * its `extra.repos[]` instead of creating a new workspace. The dialog
   * hides the baseUrl/token/ephemeral controls and submits a single repo
   * row through `BitbucketApi.updateExtra`.
   */
  appendTo?: WorkspaceInfo
  ephemeral?: boolean
  onConnected?: (workspace: WorkspaceInfo) => void
  invalidate?: () => void
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const serverCtx = useServer()
  const httpServer = () => serverCtx.current?.http

  const editing = !!props.workspace
  const appending = !!props.appendTo
  const appendExtra = (props.appendTo?.extra as BitbucketExtra | null) ?? null
  const initialExtra = (props.workspace?.extra as BitbucketExtra | null) ?? appendExtra ?? null

  // Existing bitbucket workspaces — used to offer "use existing credentials"
  // without making the user re-enter the token + baseUrl every time.
  const existingWorkspacesQuery = useQuery(() => ({
    queryKey: ["bitbucket-workspaces", "for-quick-connect"],
    enabled: !!httpServer() && !editing && !appending,
    queryFn: async () => {
      const server = httpServer()
      if (!server) return [] as WorkspaceInfo[]
      const all = await BitbucketApi.listWorkspaces(server)
      return all.filter((w) => w.type === "bitbucket")
    },
    staleTime: 30_000,
  }))
  // Workspace.id of the chosen existing connection. When set, the dialog
  // hides the credential entry fields and reuses the workspace's stored
  // baseUrl + credentialID for a NEW workspace clone (not append).
  const [reuseFromID, setReuseFromID] = createSignal<string | undefined>(undefined)
  const reuseFrom = createMemo<WorkspaceInfo | undefined>(() => {
    const id = reuseFromID()
    if (!id) return undefined
    return (existingWorkspacesQuery.data ?? []).find((w) => w.id === id)
  })
  const reuseExtra = createMemo<BitbucketExtra | null>(() => {
    const ws = reuseFrom()
    return (ws?.extra as BitbucketExtra | null) ?? null
  })

  // In append-mode: start with a single empty repo row instead of pre-filling
  // with the existing workspace's repos (those are not edited here).
  const initialRepos = appending ? [defaultRepo()] : (initialExtra?.repos ?? [defaultRepo()]).map((r) => ({ ...r }))

  const [store, setStore] = createStore({
    baseUrl: initialExtra?.baseUrl ?? "",
    token: "",
    pasteUrl: "",
    tlsSkipVerify: initialExtra?.tlsSkipVerify ?? false,
    repos: initialRepos as FormRepo[],
    ephemeral: props.ephemeral ?? initialExtra?.ephemeral ?? false,
  })

  const [testResult, setTestResult] = createSignal<
    { ok: boolean; message?: string; version?: string } | undefined
  >()

  const baseUrlValid = () => isValidUrl(store.baseUrl)

  // append-mode reuses the parent workspace's stored credential — no token
  // input; editing-mode keeps the existing credential by default; reuse-mode
  // pulls baseUrl + credentialID from another already-connected workspace.
  const tokenRequired = () => !editing && !appending && !reuseFrom()
  const canSubmit = () => {
    if (!appending && !reuseFrom() && !baseUrlValid()) return false
    if (tokenRequired() && store.token.trim().length === 0) return false
    if (store.repos.length === 0) return false
    // Branch is optional now — server resolves the default if empty.
    return store.repos.every((r) => r.project.trim() && r.slug.trim())
  }

  const applyPastedUrl = (raw: string) => {
    const parsed = parseBitbucketUrl(raw)
    if (!parsed) return false
    if (!appending && !store.baseUrl) setStore("baseUrl", parsed.baseUrl)
    const head = store.repos[0] ?? defaultRepo()
    const next: FormRepo = {
      project: head.project || parsed.project,
      slug: head.slug || parsed.slug,
      branch: head.branch || (parsed.branch ?? ""),
      subdir: head.subdir || parsed.slug,
    }
    setStore("repos", 0, next)
    return true
  }

  const updateRepo = (index: number, key: keyof FormRepo, value: string) => {
    setStore("repos", index, key, value)
    if (key === "slug" && !store.repos[index].subdir) {
      setStore("repos", index, "subdir", value)
    }
    if (key === "project") {
      // Switching project invalidates the cached repo list for that row.
      setRepoSuggestions(index, [])
    }
    if (key === "slug" && value.trim().length > 0) {
      const project = store.repos[index].project.trim()
      if (project) void resolveDefaultBranch(index, project, value.trim())
    }
  }

  const addRepo = () => {
    setStore("repos", (rows) => [...rows, defaultRepo()])
    setRepoSuggestions((rows) => [...rows, []])
  }
  const removeRepo = (index: number) => {
    setStore("repos", (rows) => rows.filter((_, i) => i !== index))
    setRepoSuggestions((rows) => rows.filter((_, i) => i !== index))
  }

  const credentialAvailable = () =>
    store.token.trim().length > 0 || (initialExtra?.credentialID ?? "").length > 0

  const credentialPayload = () => ({
    baseUrl: store.baseUrl.replace(/\/+$/, ""),
    token: store.token.trim().length > 0 ? store.token.trim() : undefined,
    credentialID: initialExtra?.credentialID,
    tlsSkipVerify: store.tlsSkipVerify || undefined,
  })

  const [projectSuggestions, setProjectSuggestions] = createSignal<ProjectSuggestion[]>([])
  const [repoSuggestions, setRepoSuggestions] = createStore<RepoSuggestion[][]>(
    store.repos.map(() => []),
  )
  const debouncers = new Map<string, ReturnType<typeof setTimeout>>()
  const debounce = (key: string, ms: number, fn: () => void) => {
    const existing = debouncers.get(key)
    if (existing) clearTimeout(existing)
    debouncers.set(
      key,
      setTimeout(() => {
        debouncers.delete(key)
        fn()
      }, ms),
    )
  }

  const loadProjects = (query: string) => {
    debounce("projects", 250, async () => {
      const server = httpServer()
      if (!server || !baseUrlValid() || !credentialAvailable()) return
      try {
        const result = await BitbucketApi.searchProjects(server, {
          ...credentialPayload(),
          query: query.trim() || undefined,
          limit: 25,
        })
        setProjectSuggestions(result.values)
      } catch {
        // Silent: suggestions are best-effort.
      }
    })
  }

  const loadRepos = (index: number, project: string, query: string) => {
    if (!project) return
    debounce(`repos:${index}`, 250, async () => {
      const server = httpServer()
      if (!server || !baseUrlValid() || !credentialAvailable()) return
      try {
        const result = await BitbucketApi.searchRepos(server, {
          ...credentialPayload(),
          projectKey: project,
          query: query.trim() || undefined,
          limit: 25,
        })
        setRepoSuggestions(index, result.values)
      } catch {
        // Silent.
      }
    })
  }

  const resolveDefaultBranch = async (index: number, project: string, slug: string) => {
    if (store.repos[index].branch.trim().length > 0) return
    const server = httpServer()
    if (!server || !baseUrlValid() || !credentialAvailable()) return
    try {
      const result = await BitbucketApi.defaultBranch(server, {
        ...credentialPayload(),
        projectKey: project,
        repoSlug: slug,
      })
      if (result.branch && store.repos[index].branch.trim().length === 0) {
        setStore("repos", index, "branch", result.branch)
      }
    } catch {
      // Best-effort.
    }
  }

  const projectListId = createMemo(() => `bb-projects-${Math.random().toString(36).slice(2, 8)}`)
  const repoListId = (index: number) => `bb-repos-${index}-${projectListId()}`

  const testMutation = useMutation(() => ({
    mutationFn: async () => {
      const server = httpServer()
      if (!server) throw new Error("No server")
      return BitbucketApi.testConnection(server, store.baseUrl, store.token, store.tlsSkipVerify)
    },
    onSuccess: (data) => {
      setTestResult({ ok: data.ok, message: data.message, version: data.version })
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err)
      setTestResult({ ok: false, message: msg })
    },
  }))

  const submitMutation = useMutation(() => ({
    mutationFn: async () => {
      const server = httpServer()
      if (!server) throw new Error("No server")

      const inputRepos: RepoSpec[] = store.repos.map((r) => ({
        project: r.project.trim(),
        slug: r.slug.trim(),
        branch: r.branch.trim(),
        subdir: (r.subdir.trim() || r.slug.trim()),
      }))

      // Append-mode: keep existing workspace's credentials/baseUrl, push new
      // repos onto its extra.repos[], and PATCH /extra.
      if (appending && props.appendTo && appendExtra) {
        const merged: BitbucketExtra = {
          ...appendExtra,
          repos: [...appendExtra.repos, ...inputRepos],
        }
        const updated = await BitbucketApi.updateExtra(server, props.appendTo.id, merged)
        return updated ?? props.appendTo
      }

      // Reuse-mode: spin up a NEW workspace using credentials/baseUrl already
      // stored under another bitbucket workspace. No token entry needed.
      const reuse = reuseExtra()
      if (reuse) {
        const extra: BitbucketExtra = {
          kind: "bitbucket",
          baseUrl: reuse.baseUrl,
          repos: inputRepos,
          credentialID: reuse.credentialID,
          ephemeral: store.ephemeral,
          tlsSkipVerify: reuse.tlsSkipVerify,
        }
        return BitbucketApi.createWorkspace(server, { type: "bitbucket", branch: null, extra })
      }

      let credentialID = initialExtra?.credentialID
      if (store.token.trim().length > 0) {
        const stored = await BitbucketApi.storeCredential(
          server,
          store.baseUrl,
          store.token.trim(),
          credentialID,
        )
        credentialID = stored.credentialID
      }
      if (!credentialID) throw new Error(language.t("dialog.repository.error.tokenRequired"))

      const extra: BitbucketExtra = {
        kind: "bitbucket",
        baseUrl: store.baseUrl.replace(/\/+$/, ""),
        repos: inputRepos,
        credentialID,
        ephemeral: store.ephemeral,
        tlsSkipVerify: store.tlsSkipVerify || undefined,
      }

      if (editing && props.workspace) {
        const updated = await BitbucketApi.updateExtra(server, props.workspace.id, extra)
        return updated ?? props.workspace
      }
      return BitbucketApi.createWorkspace(server, { type: "bitbucket", branch: null, extra })
    },
    onSuccess: (workspace) => {
      const server = httpServer()
      if (server) {
        trackWorkspaceClone({
          server,
          workspaceID: workspace.id,
          workspaceName: workspace.name || workspace.id,
          language,
        })
      } else {
        showToast({
          variant: "success",
          icon: "circle-check",
          title: appending
            ? language.t("dialog.repository.toast.appended.title")
            : editing
              ? language.t("dialog.repository.toast.updated.title")
              : language.t("dialog.repository.toast.connected.title"),
        })
      }
      props.invalidate?.()
      props.onConnected?.(workspace)
      dialog.close()
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err)
      showToast({ title: language.t("dialog.repository.error.connectFailed"), description: msg })
    },
  }))

  const titleNode = (
    <div class="flex items-center gap-2 -ml-2">
      <IconButton
        icon="arrow-left"
        variant="ghost"
        onClick={() => dialog.close()}
        aria-label={language.t("common.goBack")}
      />
      <span>
        {appending
          ? language.t("dialog.repository.append.title")
          : editing
            ? language.t("dialog.repository.edit.title")
            : language.t("dialog.repository.connect.title")}
      </span>
    </div>
  )

  return (
    <Dialog title={titleNode} size="large">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!canSubmit() || submitMutation.isPending) return
          submitMutation.mutate()
        }}
        class="flex flex-col h-full min-h-0"
      >
        <div class="flex-1 min-h-0 overflow-y-auto no-scrollbar px-6 pt-2 pb-6 flex flex-col gap-6">
          <div class="flex flex-col gap-4">
            <Show when={!appending && !editing && (existingWorkspacesQuery.data?.length ?? 0) > 0}>
              <div class="flex flex-col gap-2">
                <label class="text-12-medium text-text-strong">
                  {language.t("dialog.repository.useExisting")}
                </label>
                <div class="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="small"
                    variant={reuseFromID() === undefined ? "primary" : "ghost"}
                    onClick={() => setReuseFromID(undefined)}
                  >
                    {language.t("dialog.repository.useExisting.new")}
                  </Button>
                  <For each={existingWorkspacesQuery.data ?? []}>
                    {(item) => {
                      const ext = item.extra as BitbucketExtra | null
                      const host = (() => {
                        try {
                          return new URL(ext?.baseUrl ?? "").host
                        } catch {
                          return ext?.baseUrl ?? "unknown"
                        }
                      })()
                      return (
                        <Button
                          type="button"
                          size="small"
                          variant={reuseFromID() === item.id ? "primary" : "ghost"}
                          onClick={() => setReuseFromID(item.id)}
                          title={item.name}
                        >
                          {item.name || host}
                        </Button>
                      )
                    }}
                  </For>
                </div>
                <p class="text-12-regular text-text-weak">
                  {language.t("dialog.repository.useExisting.description")}
                </p>
              </div>
            </Show>

            <TextField
              autofocus
              type="text"
              label={language.t("dialog.repository.pasteLink")}
              description={language.t("dialog.repository.pasteLink.description")}
              placeholder="https://bitbucket.example.com/projects/PROJ/repos/repo/browse"
              value={store.pasteUrl}
              onChange={(v) => {
                setStore("pasteUrl", v)
                applyPastedUrl(v)
              }}
            />

            <Show when={!appending && !reuseFrom()}>
              <TextField
                type="url"
                label={language.t("dialog.repository.baseUrl")}
                description={language.t("dialog.repository.baseUrl.description")}
                placeholder="https://bitbucket.example.com"
                value={store.baseUrl}
                onChange={(v) => setStore("baseUrl", v)}
                disabled={editing}
              />

              <TextField
                type="password"
                label={language.t("dialog.repository.token")}
                description={
                  editing
                    ? language.t("dialog.repository.token.description.edit")
                    : language.t("dialog.repository.token.description")
                }
                placeholder={language.t("dialog.repository.token.placeholder")}
                value={store.token}
                onChange={(v) => setStore("token", v)}
              />

              <div class="flex items-center justify-between gap-3">
                <div class="flex flex-col">
                  <span class="text-12-medium text-text-strong">
                    {language.t("dialog.repository.tlsSkipVerify")}
                  </span>
                  <span class="text-12-regular text-text-weak">
                    {language.t("dialog.repository.tlsSkipVerify.description")}
                  </span>
                </div>
                <Switch checked={store.tlsSkipVerify} onChange={(v) => setStore("tlsSkipVerify", v)} />
              </div>

              <div class="flex items-center justify-between gap-3">
                <div class="flex flex-col">
                  <span class="text-12-medium text-text-strong">
                    {language.t("dialog.repository.ephemeral.label")}
                  </span>
                  <span class="text-12-regular text-text-weak">
                    {language.t("dialog.repository.ephemeral.description")}
                  </span>
                </div>
                <Switch checked={store.ephemeral} onChange={(v) => setStore("ephemeral", v)} />
              </div>
            </Show>

            <div class="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="normal"
                onClick={() => testMutation.mutate()}
                disabled={appending || !baseUrlValid() || store.token.trim().length === 0 || testMutation.isPending}
              >
                {testMutation.isPending
                  ? language.t("dialog.repository.testing")
                  : language.t("dialog.repository.testConnection")}
              </Button>
              <Show when={testResult()}>
                {(result) => (
                  <span
                    classList={{
                      "text-12-medium": true,
                      "text-text-success": result().ok,
                      "text-text-error": !result().ok,
                    }}
                  >
                    {result().ok
                      ? language.t("dialog.repository.test.success", {
                          version: result().version ?? "?",
                        })
                      : (result().message ?? language.t("dialog.repository.test.failed"))}
                  </span>
                )}
              </Show>
            </div>
          </div>

          <datalist id={projectListId()}>
            <For each={projectSuggestions()}>{(item) => <option value={item.key}>{item.name}</option>}</For>
          </datalist>
          <For each={store.repos}>
            {(_, i) => (
              <datalist id={repoListId(i())}>
                <For each={repoSuggestions[i()] ?? []}>
                  {(item) => <option value={item.slug}>{item.name}</option>}
                </For>
              </datalist>
            )}
          </For>

          <div class="flex flex-col gap-2">
            <div class="flex items-center justify-between">
              <label class="text-12-medium text-text-strong">
                {language.t("dialog.repository.repos.title")}
              </label>
              <Button type="button" variant="ghost" size="small" icon="plus-small" onClick={addRepo}>
                {language.t("dialog.repository.repos.add")}
              </Button>
            </div>
            <div class="flex flex-col gap-3">
              <For each={store.repos}>
                {(repo, i) => (
                  <div class="grid grid-cols-[1fr_1fr_120px_120px_28px] gap-2 items-end">
                    <TextField
                      label={i() === 0 ? language.t("dialog.repository.repo.project") : undefined}
                      placeholder="PROJ"
                      value={repo.project}
                      onChange={(v) => {
                        updateRepo(i(), "project", v)
                        loadProjects(v)
                      }}
                      onFocus={() => loadProjects(repo.project)}
                      list={projectListId()}
                    />
                    <TextField
                      label={i() === 0 ? language.t("dialog.repository.repo.slug") : undefined}
                      placeholder="my-app"
                      value={repo.slug}
                      onChange={(v) => {
                        updateRepo(i(), "slug", v)
                        loadRepos(i(), repo.project.trim(), v)
                      }}
                      onFocus={() => loadRepos(i(), repo.project.trim(), repo.slug)}
                      list={repoListId(i())}
                    />
                    <TextField
                      label={i() === 0 ? language.t("dialog.repository.repo.branch") : undefined}
                      placeholder="auto"
                      value={repo.branch}
                      onChange={(v) => updateRepo(i(), "branch", v)}
                    />
                    <TextField
                      label={i() === 0 ? language.t("dialog.repository.repo.subdir") : undefined}
                      placeholder={repo.slug || "subdir"}
                      value={repo.subdir}
                      onChange={(v) => updateRepo(i(), "subdir", v)}
                    />
                    <Show when={store.repos.length > 1}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="small"
                        icon="trash"
                        onClick={() => removeRepo(i())}
                        aria-label={language.t("common.remove")}
                      />
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </div>
        </div>

        <div class="flex flex-shrink-0 justify-between items-center gap-3 px-6 py-3 border-t border-border-weak-base bg-surface-raised-stronger-non-alpha">
          <span class="text-12-regular text-text-weak">
            <Show when={store.ephemeral}>{language.t("dialog.repository.ephemeral.note")}</Show>
          </span>
          <div class="flex gap-2">
            <Button type="button" variant="ghost" size="large" onClick={() => dialog.close()}>
              {language.t("common.cancel")}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="large"
              disabled={!canSubmit() || submitMutation.isPending}
            >
              {submitMutation.isPending
                ? language.t("common.saving")
                : editing
                  ? language.t("common.save")
                  : language.t("common.connect")}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  )
}
