import { Button } from "@opencode-ai/ui/button"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { TextField } from "@opencode-ai/ui/text-field"
import { Switch } from "@opencode-ai/ui/switch"
import { showToast } from "@opencode-ai/ui/toast"
import { useMutation } from "@tanstack/solid-query"
import { For, Show, createSignal, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import {
  BitbucketApi,
  type BitbucketExtra,
  type RepoSpec,
  type WorkspaceInfo,
} from "@/utils/bitbucket-api"

type FormRepo = { project: string; slug: string; branch: string; subdir: string }

const defaultRepo = (): FormRepo => ({ project: "", slug: "", branch: "main", subdir: "" })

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
  ephemeral?: boolean
  onConnected?: (workspace: WorkspaceInfo) => void
  invalidate?: () => void
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const serverCtx = useServer()
  const httpServer = () => serverCtx.current?.http

  const editing = !!props.workspace
  const initialExtra = (props.workspace?.extra as BitbucketExtra | null) ?? null

  const [store, setStore] = createStore({
    baseUrl: initialExtra?.baseUrl ?? "",
    token: "",
    tlsSkipVerify: initialExtra?.tlsSkipVerify ?? false,
    repos: (initialExtra?.repos ?? [defaultRepo()]).map((r) => ({ ...r })) as FormRepo[],
    ephemeral: props.ephemeral ?? initialExtra?.ephemeral ?? false,
  })

  const [testResult, setTestResult] = createSignal<
    { ok: boolean; message?: string; version?: string } | undefined
  >()

  const baseUrlValid = () => isValidUrl(store.baseUrl)

  const tokenRequired = () => !editing
  const canSubmit = () => {
    if (!baseUrlValid()) return false
    if (tokenRequired() && store.token.trim().length === 0) return false
    if (store.repos.length === 0) return false
    return store.repos.every((r) => r.project.trim() && r.slug.trim() && r.branch.trim())
  }

  const updateRepo = (index: number, key: keyof FormRepo, value: string) => {
    setStore("repos", index, key, value)
    if (key === "slug" && !store.repos[index].subdir) {
      setStore("repos", index, "subdir", value)
    }
  }

  const addRepo = () => setStore("repos", (rows) => [...rows, defaultRepo()])
  const removeRepo = (index: number) =>
    setStore("repos", (rows) => rows.filter((_, i) => i !== index))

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

      const repos: RepoSpec[] = store.repos.map((r) => ({
        project: r.project.trim(),
        slug: r.slug.trim(),
        branch: r.branch.trim(),
        subdir: (r.subdir.trim() || r.slug.trim()),
      }))

      const extra: BitbucketExtra = {
        kind: "bitbucket",
        baseUrl: store.baseUrl.replace(/\/+$/, ""),
        repos,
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
      showToast({
        variant: "success",
        icon: "circle-check",
        title: editing
          ? language.t("dialog.repository.toast.updated.title")
          : language.t("dialog.repository.toast.connected.title"),
      })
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
        {editing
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
            <TextField
              autofocus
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

            <div class="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="normal"
                onClick={() => testMutation.mutate()}
                disabled={!baseUrlValid() || store.token.trim().length === 0 || testMutation.isPending}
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
                      onChange={(v) => updateRepo(i(), "project", v)}
                    />
                    <TextField
                      label={i() === 0 ? language.t("dialog.repository.repo.slug") : undefined}
                      placeholder="my-app"
                      value={repo.slug}
                      onChange={(v) => updateRepo(i(), "slug", v)}
                    />
                    <TextField
                      label={i() === 0 ? language.t("dialog.repository.repo.branch") : undefined}
                      placeholder="main"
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
