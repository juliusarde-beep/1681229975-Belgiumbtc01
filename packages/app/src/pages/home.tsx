import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { Button } from "@opencode-ai/ui/button"
import { Checkbox } from "@opencode-ai/ui/checkbox"
import { Logo } from "@opencode-ai/ui/logo"
import { Icon } from "@opencode-ai/ui/icon"
import { Tag } from "@opencode-ai/ui/tag"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { useNavigate } from "@solidjs/router"
import { useQuery } from "@tanstack/solid-query"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { DateTime } from "luxon"
import { DialogConnectRepo } from "@/components/dialog-connect-repo"
import { DialogSelectDirectory } from "@/components/dialog-select-directory"
import { DialogSelectServer } from "@/components/dialog-select-server"
import { useGlobalSync } from "@/context/global-sync"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { usePlatform } from "@/context/platform"
import { useServer } from "@/context/server"
import {
  BitbucketApi,
  type BitbucketExtra,
  type ConnectionStatus,
  type WorkspaceInfo,
} from "@/utils/bitbucket-api"

type Selection =
  | { kind: "folder"; path: string }
  | { kind: "repo"; workspace: WorkspaceInfo }

const selectionKey = (s: Selection) => (s.kind === "folder" ? `folder:${s.path}` : `repo:${s.workspace.id}`)

const QUERY_KEY = ["bitbucket-workspaces"] as const
const STATUS_KEY = ["bitbucket-workspaces-status"] as const

export default function Home() {
  const sync = useGlobalSync()
  const layout = useLayout()
  const platform = usePlatform()
  const dialog = useDialog()
  const navigate = useNavigate()
  const server = useServer()
  const language = useLanguage()
  const httpServer = () => server.current?.http
  const homedir = createMemo(() => sync.data.path.home)

  const recent = createMemo(() => {
    return sync.data.project
      .slice()
      .sort((a, b) => (b.time.updated ?? b.time.created) - (a.time.updated ?? a.time.created))
      .slice(0, 5)
  })

  const workspacesQuery = useQuery(() => ({
    queryKey: QUERY_KEY,
    enabled: !!httpServer(),
    queryFn: async () => {
      const s = httpServer()
      if (!s) return [] as WorkspaceInfo[]
      const all = await BitbucketApi.listWorkspaces(s)
      return all.filter((w) => w.type === "bitbucket")
    },
  }))

  const statusQuery = useQuery(() => ({
    queryKey: STATUS_KEY,
    enabled: !!httpServer(),
    refetchInterval: 5_000,
    queryFn: async () => {
      const s = httpServer()
      if (!s) return [] as ConnectionStatus[]
      return BitbucketApi.status(s)
    },
  }))

  const repos = createMemo(() => workspacesQuery.data ?? [])
  const statusFor = (id: string) =>
    (statusQuery.data ?? []).find((s) => s.workspaceID === id)?.status ?? "disconnected"

  const [selected, setSelected] = createSignal<Map<string, Selection>>(new Map())

  const isSelected = (s: Selection) => selected().has(selectionKey(s))
  const toggleSelected = (s: Selection) => {
    const key = selectionKey(s)
    setSelected((prev) => {
      const next = new Map(prev)
      if (next.has(key)) next.delete(key)
      else next.set(key, s)
      return next
    })
  }
  const clearSelected = () => setSelected(new Map())

  const serverDotClass = createMemo(() => {
    const healthy = server.healthy()
    if (healthy === true) return "bg-icon-success-base"
    if (healthy === false) return "bg-icon-critical-base"
    return "bg-border-weak-base"
  })

  function openProject(directory: string) {
    layout.projects.open(directory)
    server.projects.touch(directory)
    return `/${base64Encode(directory)}`
  }

  function openFolders(paths: string[]) {
    if (paths.length === 0) return
    const hrefs = paths.map(openProject)
    navigate(hrefs[hrefs.length - 1])
  }

  function openWorkspaces(workspaces: WorkspaceInfo[]) {
    const directories = workspaces.flatMap((w) => (w.directory ? [w.directory] : []))
    if (directories.length > 0) openFolders(directories)
  }

  function openSelection(items: Selection[]) {
    const folders = items.flatMap((s) => (s.kind === "folder" ? [s.path] : []))
    const workspaces = items.flatMap((s) => (s.kind === "repo" ? [s.workspace] : []))
    const directories = [...folders, ...workspaces.flatMap((w) => (w.directory ? [w.directory] : []))]
    if (directories.length === 0) return
    openFolders(directories)
    clearSelected()
  }

  async function chooseFolder() {
    function resolve(result: string | string[] | null) {
      if (Array.isArray(result)) {
        openFolders(result)
        return
      }
      if (result) openFolders([result])
    }

    if (platform.openDirectoryPickerDialog && server.isLocal()) {
      const result = await platform.openDirectoryPickerDialog?.({
        title: language.t("command.project.open"),
        multiple: true,
      })
      resolve(result)
    } else {
      dialog.show(
        () => <DialogSelectDirectory multiple={true} onSelect={resolve} />,
        () => resolve(null),
      )
    }
  }

  function connectRepository() {
    dialog.show(() => (
      <DialogConnectRepo
        invalidate={() => workspacesQuery.refetch()}
        onConnected={(workspace) => openWorkspaces([workspace])}
      />
    ))
  }

  const baseUrlHost = (extra: BitbucketExtra | null) => {
    if (!extra) return ""
    try {
      return new URL(extra.baseUrl).host
    } catch {
      return extra.baseUrl
    }
  }

  const reposSubtitle = (extra: BitbucketExtra | null) => {
    if (!extra?.repos?.length) return ""
    return extra.repos.map((r) => `${r.project}/${r.slug}@${r.branch}`).join(", ")
  }

  const hasContent = () => recent().length > 0 || repos().length > 0
  const selectedCount = () => selected().size

  return (
    <div class="mx-auto mt-30 w-full md:max-w-2xl px-4 pb-20">
      <Logo class="md:w-xl opacity-12 mx-auto" />
      <Button
        size="large"
        variant="ghost"
        class="mt-4 mx-auto text-14-regular text-text-weak"
        onClick={() => dialog.show(() => <DialogSelectServer />)}
      >
        <div
          classList={{
            "size-2 rounded-full": true,
            [serverDotClass()]: true,
          }}
        />
        {server.name}
      </Button>

      <Switch>
        <Match when={hasContent()}>
          <div class="mt-12 w-full flex flex-col gap-8">
            <Show when={selectedCount() > 0}>
              <div class="sticky top-0 z-10 flex items-center justify-between gap-3 px-3 py-2 rounded-md bg-surface-raised-base border border-border-weak-base shadow-sm">
                <div class="text-14-medium text-text-strong">
                  {language.t("home.selected", { count: selectedCount() })}
                </div>
                <div class="flex items-center gap-2">
                  <Button size="normal" variant="ghost" onClick={clearSelected}>
                    {language.t("common.clear")}
                  </Button>
                  <Button
                    size="normal"
                    variant="primary"
                    icon="arrow-right"
                    onClick={() => openSelection([...selected().values()])}
                  >
                    {language.t("home.openSelected")}
                  </Button>
                </div>
              </div>
            </Show>

            <section class="flex flex-col gap-4">
              <div class="flex gap-2 items-center justify-between pl-3">
                <div class="flex items-center gap-2">
                  <Icon name="fork" class="size-4 text-icon-strong-base" />
                  <div class="text-14-medium text-text-strong">
                    {language.t("home.section.repositories")}
                  </div>
                </div>
                <Button icon="plus-small" size="normal" class="pl-2 pr-3" onClick={connectRepository}>
                  {language.t("home.connectRepository")}
                </Button>
              </div>
              <Show
                when={repos().length > 0}
                fallback={
                  <div class="px-3 py-2 text-12-regular text-text-weak">
                    {language.t("home.repositories.empty")}
                  </div>
                }
              >
                <ul class="flex flex-col gap-1">
                  <For each={repos()}>
                    {(workspace) => {
                      const extra = workspace.extra as BitbucketExtra | null
                      const sel: Selection = { kind: "repo", workspace }
                      const repoCount = extra?.repos?.length ?? 0
                      const status = () => statusFor(workspace.id)
                      const busy = () => status() === "connecting"
                      return (
                        <li class="group flex items-center gap-2 rounded-md hover:bg-surface-raised-base-hover px-3 py-2">
                          <Checkbox
                            checked={isSelected(sel)}
                            onChange={() => toggleSelected(sel)}
                            aria-label={language.t("home.select")}
                            disabled={busy()}
                          />
                          <button
                            type="button"
                            class="flex-1 flex items-center justify-between text-left min-w-0 disabled:opacity-60 disabled:cursor-not-allowed"
                            onClick={() => openWorkspaces([workspace])}
                            disabled={!workspace.directory || busy()}
                          >
                            <div class="flex flex-col min-w-0">
                              <span class="text-14-medium text-text-strong truncate">
                                {workspace.name || baseUrlHost(extra)}
                              </span>
                              <span class="text-12-regular text-text-weak truncate">
                                {[baseUrlHost(extra), reposSubtitle(extra)].filter(Boolean).join(" · ")}
                              </span>
                            </div>
                            <div class="flex items-center gap-2 ml-3 shrink-0">
                              <Tag>
                                {repoCount === 1
                                  ? language.t("settings.repositories.repoCount.one")
                                  : language.t("settings.repositories.repoCount.many", { count: repoCount })}
                              </Tag>
                              <StatusPill status={status()} />
                            </div>
                          </button>
                        </li>
                      )
                    }}
                  </For>
                </ul>
              </Show>
            </section>

            <section class="flex flex-col gap-4">
              <div class="flex gap-2 items-center justify-between pl-3">
                <div class="flex items-center gap-2">
                  <Icon name="folder-add-left" class="size-4 text-icon-strong-base" />
                  <div class="text-14-medium text-text-strong">
                    {language.t("home.section.folders")}
                  </div>
                </div>
                <Button icon="folder-add-left" size="normal" class="pl-2 pr-3" onClick={chooseFolder}>
                  {language.t("command.project.open")}
                </Button>
              </div>
              <Show
                when={recent().length > 0}
                fallback={
                  <div class="px-3 py-2 text-12-regular text-text-weak">
                    {language.t("home.folders.empty")}
                  </div>
                }
              >
                <ul class="flex flex-col gap-1">
                  <For each={recent()}>
                    {(project) => {
                      const sel: Selection = { kind: "folder", path: project.worktree }
                      return (
                        <li class="group flex items-center gap-2 rounded-md hover:bg-surface-raised-base-hover px-3 py-2">
                          <Checkbox
                            checked={isSelected(sel)}
                            onChange={() => toggleSelected(sel)}
                            aria-label={language.t("home.select")}
                          />
                          <button
                            type="button"
                            class="flex-1 flex items-center justify-between text-left min-w-0 text-14-mono"
                            onClick={() => openFolders([project.worktree])}
                          >
                            <span class="truncate">{project.worktree.replace(homedir(), "~")}</span>
                            <span class="text-14-regular text-text-weak ml-3 shrink-0">
                              {DateTime.fromMillis(project.time.updated ?? project.time.created).toRelative()}
                            </span>
                          </button>
                        </li>
                      )
                    }}
                  </For>
                </ul>
              </Show>
            </section>
          </div>
        </Match>
        <Match when={!sync.ready}>
          <div class="mt-30 mx-auto flex flex-col items-center gap-3">
            <div class="text-12-regular text-text-weak">{language.t("common.loading")}</div>
          </div>
        </Match>
        <Match when={true}>
          <div class="mt-20 mx-auto flex flex-col items-center gap-4 max-w-md text-center">
            <Icon name="fork" size="large" />
            <div class="flex flex-col gap-1 items-center justify-center">
              <div class="text-14-medium text-text-strong">{language.t("home.empty.title")}</div>
              <div class="text-12-regular text-text-weak">{language.t("home.empty.description")}</div>
            </div>
            <div class="flex gap-2 mt-2">
              <Button variant="primary" size="large" icon="plus-small" onClick={connectRepository}>
                {language.t("home.connectRepository")}
              </Button>
              <Button variant="secondary" size="large" icon="folder-add-left" onClick={chooseFolder}>
                {language.t("command.project.open")}
              </Button>
            </div>
          </div>
        </Match>
      </Switch>
    </div>
  )
}

function StatusPill(props: { status: ConnectionStatus["status"] }) {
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
