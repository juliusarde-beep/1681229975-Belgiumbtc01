import { Button } from "@opencode-ai/ui/button"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Icon } from "@opencode-ai/ui/icon"
import { Tag } from "@opencode-ai/ui/tag"
import { showToast } from "@opencode-ai/ui/toast"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { For, Show, type Component, createMemo } from "solid-js"
import { useParams } from "@solidjs/router"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import {
  BitbucketApi,
  type BitbucketExtra,
  type ConnectionStatus,
  type WorkspaceInfo,
} from "@/utils/bitbucket-api"
import { DialogConnectRepo } from "./dialog-connect-repo"
import { DialogSwitchBranch } from "./dialog-switch-branch"
import { SettingsList } from "./settings-list"

const QUERY_KEY = ["bitbucket-workspaces"] as const
const STATUS_KEY = ["bitbucket-workspaces-status"] as const

export const SettingsRepositories: Component = () => {
  const dialog = useDialog()
  const language = useLanguage()
  const serverCtx = useServer()
  const queryClient = useQueryClient()
  const params = useParams<{ dir?: string; id?: string }>()
  const httpServer = () => serverCtx.current?.http
  const currentSessionID = () => params.id

  const workspaces = useQuery(() => ({
    queryKey: QUERY_KEY,
    enabled: !!httpServer(),
    queryFn: async () => {
      const server = httpServer()
      if (!server) return []
      const all = await BitbucketApi.listWorkspaces(server)
      return all.filter((w) => w.type === "bitbucket")
    },
  }))

  const status = useQuery(() => ({
    queryKey: STATUS_KEY,
    enabled: !!httpServer(),
    refetchInterval: 5_000,
    queryFn: async () => {
      const server = httpServer()
      if (!server) return [] as ConnectionStatus[]
      return BitbucketApi.status(server)
    },
  }))

  const statusFor = (id: string) =>
    (status.data ?? []).find((s) => s.workspaceID === id)?.status ?? "disconnected"

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: QUERY_KEY })
    queryClient.invalidateQueries({ queryKey: STATUS_KEY })
  }

  const removeMutation = useMutation(() => ({
    mutationFn: async (id: string) => {
      const server = httpServer()
      if (!server) throw new Error("No server")
      return BitbucketApi.removeWorkspace(server, id)
    },
    onSuccess: () => {
      invalidate()
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.repositories.disconnect.success"),
      })
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err)
      showToast({ title: language.t("common.requestFailed"), description: msg })
    },
  }))

  const attachMutation = useMutation(() => ({
    mutationFn: async (workspaceID: string) => {
      const server = httpServer()
      const sessionID = currentSessionID()
      if (!server) throw new Error("No server")
      if (!sessionID) throw new Error("No active session")
      await BitbucketApi.warpSession(server, sessionID, workspaceID)
    },
    onSuccess: () => {
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.repositories.attach.success"),
      })
      dialog.close()
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err)
      showToast({ title: language.t("common.requestFailed"), description: msg })
    },
  }))

  const connected = createMemo(() => workspaces.data ?? [])

  const openConnect = () => {
    dialog.show(() => <DialogConnectRepo invalidate={invalidate} />)
  }

  const openEdit = (workspace: WorkspaceInfo) => {
    dialog.show(() => <DialogConnectRepo workspace={workspace} invalidate={invalidate} />)
  }

  const baseUrlHost = (extra: BitbucketExtra | null) => {
    if (!extra) return ""
    try {
      return new URL(extra.baseUrl).host
    } catch {
      return extra.baseUrl
    }
  }

  return (
    <div class="flex flex-col h-full overflow-y-auto no-scrollbar px-4 pb-10 sm:px-10 sm:pb-10">
      <div class="sticky top-0 z-10 bg-[linear-gradient(to_bottom,var(--surface-stronger-non-alpha)_calc(100%_-_24px),transparent)]">
        <div class="flex flex-col gap-1 pt-6 pb-8 max-w-[720px]">
          <h2 class="text-16-medium text-text-strong">{language.t("settings.repositories.title")}</h2>
          <p class="text-12-regular text-text-weak">{language.t("settings.repositories.description")}</p>
        </div>
      </div>

      <div class="flex flex-col gap-8 max-w-[720px]">
        <div class="flex flex-col gap-1">
          <div class="flex items-center justify-between pb-2">
            <h3 class="text-14-medium text-text-strong">
              {language.t("settings.repositories.section.connected")}
            </h3>
            <Button size="normal" variant="secondary" icon="plus-small" onClick={openConnect}>
              {language.t("settings.repositories.add")}
            </Button>
          </div>
          <SettingsList>
            <Show
              when={connected().length > 0}
              fallback={
                <div class="py-4 text-14-regular text-text-weak">
                  {language.t("settings.repositories.empty")}
                </div>
              }
            >
              <For each={connected()}>
                {(workspace) => {
                  const extra = workspace.extra as BitbucketExtra | null
                  const repoCount = extra?.repos?.length ?? 0
                  return (
                    <div class="group flex flex-wrap items-center justify-between gap-4 min-h-16 py-3 border-b border-border-weak-base last:border-none">
                      <div class="flex items-center gap-3 min-w-0">
                        <Icon name="fork" class="size-5 shrink-0 icon-strong-base" />
                        <div class="flex flex-col min-w-0">
                          <span class="text-14-medium text-text-strong truncate">
                            {workspace.name || baseUrlHost(extra)}
                          </span>
                          <span class="text-12-regular text-text-weak truncate">
                            {baseUrlHost(extra)}
                            {extra?.repos?.length
                              ? " · " +
                                extra.repos
                                  .map((r) => `${r.project}/${r.slug}@${r.branch}`)
                                  .join(", ")
                              : ""}
                          </span>
                        </div>
                        <Tag>
                          {repoCount === 1
                            ? language.t("settings.repositories.repoCount.one")
                            : language.t("settings.repositories.repoCount.many", { count: repoCount })}
                        </Tag>
                        <StatusPill status={statusFor(workspace.id)} />
                        <Show when={extra?.ephemeral}>
                          <Tag>{language.t("settings.repositories.tag.ephemeral")}</Tag>
                        </Show>
                      </div>
                      <div class="flex items-center gap-2">
                        <Show when={currentSessionID()}>
                          <Button
                            size="normal"
                            variant="secondary"
                            onClick={() => attachMutation.mutate(workspace.id)}
                            disabled={attachMutation.isPending}
                          >
                            {language.t("settings.repositories.attach")}
                          </Button>
                        </Show>
                        <Button
                          size="normal"
                          variant="ghost"
                          onClick={() =>
                            dialog.show(() => (
                              <DialogSwitchBranch
                                workspace={workspace}
                                invalidate={() =>
                                  void queryClient.invalidateQueries({ queryKey: QUERY_KEY })
                                }
                              />
                            ))
                          }
                        >
                          {language.t("settings.repositories.action.switchBranch")}
                        </Button>
                        <Button
                          size="normal"
                          variant="ghost"
                          onClick={() =>
                            dialog.show(() => (
                              <DialogConnectRepo
                                appendTo={workspace}
                                invalidate={() =>
                                  void queryClient.invalidateQueries({ queryKey: QUERY_KEY })
                                }
                              />
                            ))
                          }
                        >
                          {language.t("settings.repositories.add")}
                        </Button>
                        <Button size="normal" variant="ghost" onClick={() => openEdit(workspace)}>
                          {language.t("common.edit")}
                        </Button>
                        <Button
                          size="normal"
                          variant="ghost"
                          onClick={() => removeMutation.mutate(workspace.id)}
                          disabled={removeMutation.isPending}
                        >
                          {language.t("common.disconnect")}
                        </Button>
                      </div>
                    </div>
                  )
                }}
              </For>
            </Show>
          </SettingsList>
        </div>
      </div>
    </div>
  )
}

const StatusPill: Component<{ status: ConnectionStatus["status"] }> = (props) => {
  const language = useLanguage()
  const text = () => {
    switch (props.status) {
      case "connected":
        return language.t("settings.repositories.status.connected")
      case "connecting":
        return language.t("settings.repositories.status.connecting")
      case "error":
        return language.t("settings.repositories.status.error")
      default:
        return language.t("settings.repositories.status.disconnected")
    }
  }
  return <Tag>{text()}</Tag>
}
