import { Button } from "@opencode-ai/ui/button"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { TextField } from "@opencode-ai/ui/text-field"
import { showToast } from "@opencode-ai/ui/toast"
import { useMutation } from "@tanstack/solid-query"
import { For, Show, createMemo, createSignal, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import {
  BitbucketApi,
  type BitbucketExtra,
  type RepoSpec,
  type WorkspaceInfo,
} from "@/utils/bitbucket-api"
import { trackWorkspaceClone } from "@/utils/workspace-clone-toast"

export const DialogSwitchBranch: Component<{
  workspace: WorkspaceInfo
  onSaved?: (workspace: WorkspaceInfo) => void
  invalidate?: () => void
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const serverCtx = useServer()
  const httpServer = () => serverCtx.current?.http

  const initialExtra = createMemo(
    () => (props.workspace.extra as BitbucketExtra | null) ?? null,
  )

  const [store, setStore] = createStore({
    branches: (initialExtra()?.repos ?? []).map((r) => r.branch),
  })

  const [suggestions, setSuggestions] = createStore<Array<Array<{ displayId: string; isDefault: boolean }>>>(
    (initialExtra()?.repos ?? []).map(() => []),
  )

  const [debouncers] = createSignal(new Map<number, ReturnType<typeof setTimeout>>())

  const repos = createMemo<RepoSpec[]>(() => initialExtra()?.repos ?? [])

  const credentialPayload = () => {
    const extra = initialExtra()
    if (!extra) return undefined
    return {
      baseUrl: extra.baseUrl,
      credentialID: extra.credentialID,
      tlsSkipVerify: extra.tlsSkipVerify || undefined,
    }
  }

  const loadBranches = (index: number, query: string) => {
    const cred = credentialPayload()
    const server = httpServer()
    const repo = repos()[index]
    if (!cred || !server || !repo) return
    const map = debouncers()
    const existing = map.get(index)
    if (existing) clearTimeout(existing)
    map.set(
      index,
      setTimeout(async () => {
        map.delete(index)
        try {
          const result = await BitbucketApi.listBranches(server, {
            ...cred,
            projectKey: repo.project,
            repoSlug: repo.slug,
            query: query.trim() || undefined,
            limit: 50,
          })
          setSuggestions(index, result.values)
        } catch {
          /* best-effort */
        }
      }, 200),
    )
  }

  const listId = (index: number) => `bb-branches-${props.workspace.id}-${index}`

  const saveMutation = useMutation(() => ({
    mutationFn: async () => {
      const server = httpServer()
      const extra = initialExtra()
      if (!server || !extra) throw new Error("No server / extra")
      const nextRepos = repos().map((r, i) => ({ ...r, branch: store.branches[i] ?? r.branch }))
      const nextExtra: BitbucketExtra = { ...extra, repos: nextRepos }
      const updated = await BitbucketApi.updateExtra(server, props.workspace.id, nextExtra)
      return updated ?? props.workspace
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
          title: language.t("dialog.switchBranch.toast.saved"),
        })
      }
      props.invalidate?.()
      props.onSaved?.(workspace)
      dialog.close()
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err)
      showToast({ title: language.t("common.requestFailed"), description: msg })
    },
  }))

  const canSave = () => {
    const initial = initialExtra()
    if (!initial) return false
    return store.branches.some((value, index) => (initial.repos[index]?.branch ?? "") !== (value ?? ""))
  }

  const handleSubmit = (e: SubmitEvent) => {
    e.preventDefault()
    if (saveMutation.isPending) return
    if (!canSave()) {
      dialog.close()
      return
    }
    saveMutation.mutate()
  }

  return (
    <Dialog title={language.t("dialog.switchBranch.title")} class="w-full max-w-[560px] mx-auto">
      <form onSubmit={handleSubmit} class="flex flex-col gap-4 p-6 pt-0 min-w-[420px]">
        <Show
          when={repos().length > 0}
          fallback={
            <p class="text-14-regular text-text-weak">{language.t("dialog.switchBranch.empty")}</p>
          }
        >
          <For each={repos()}>
            {(repo, i) => (
              <>
                <datalist id={listId(i())}>
                  <For each={suggestions[i()] ?? []}>
                    {(item) => (
                      <option value={item.displayId}>
                        {item.displayId}
                        {item.isDefault ? " (default)" : ""}
                      </option>
                    )}
                  </For>
                </datalist>
                <TextField
                  label={`${repo.project}/${repo.slug}`}
                  value={store.branches[i()] ?? repo.branch}
                  onChange={(v) => {
                    setStore("branches", i(), v)
                    loadBranches(i(), v)
                  }}
                  onFocus={() => loadBranches(i(), store.branches[i()] ?? "")}
                  list={listId(i())}
                  placeholder="auto"
                />
              </>
            )}
          </For>
        </Show>
        <div class="flex justify-end items-center gap-2 pt-2">
          <Button type="button" variant="ghost" size="large" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="large"
            disabled={!canSave() || saveMutation.isPending}
          >
            {saveMutation.isPending ? language.t("common.saving") : language.t("common.save")}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
