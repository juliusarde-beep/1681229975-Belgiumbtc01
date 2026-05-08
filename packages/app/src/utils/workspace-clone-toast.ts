import { showToast, toaster } from "@opencode-ai/ui/toast"
import type { ServerConnection } from "@/context/server"
import { BitbucketApi, type ConnectionStatus } from "@/utils/bitbucket-api"

export interface TrackOptions {
  server: ServerConnection.HttpBase
  workspaceID: string
  workspaceName: string
  language: { t: (key: string, params?: Record<string, string | number>) => string }
  onConnected?: () => void
}

const POLL_MS = 1500
const MAX_POLL_MS = 10 * 60 * 1000 // 10 minutes

/**
 * Show a persistent toast that polls workspace status until it flips out of
 * `connecting`. Replaces the toast with a success or error variant when done.
 * The user can dismiss the toast manually at any time.
 */
export function trackWorkspaceClone(opts: TrackOptions): { cancel: () => void } {
  const { server, workspaceID, workspaceName, language } = opts

  let cancelled = false
  let toastId = showToast({
    persistent: true,
    icon: "cloud-upload",
    variant: "loading",
    title: language.t("workspace.clone.toast.connecting.title", { name: workspaceName }),
    description: language.t("workspace.clone.toast.connecting.description"),
  })

  const start = Date.now()
  const tick = async () => {
    if (cancelled) return
    if (Date.now() - start > MAX_POLL_MS) {
      toaster.dismiss(toastId)
      toastId = showToast({
        variant: "error",
        icon: "circle-x",
        title: language.t("workspace.clone.toast.timeout.title", { name: workspaceName }),
        description: language.t("workspace.clone.toast.timeout.description"),
        duration: 10000,
      })
      return
    }

    let list: ConnectionStatus[] = []
    try {
      list = await BitbucketApi.status(server)
    } catch {
      // Server not reachable — keep polling.
      setTimeout(tick, POLL_MS)
      return
    }
    const entry = list.find((row) => row.workspaceID === workspaceID)
    const status = entry?.status

    if (status === "connected") {
      toaster.dismiss(toastId)
      toastId = showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("workspace.clone.toast.connected.title", { name: workspaceName }),
        description: language.t("workspace.clone.toast.connected.description"),
        duration: 5000,
      })
      opts.onConnected?.()
      return
    }
    if (status === "error") {
      toaster.dismiss(toastId)
      toastId = showToast({
        variant: "error",
        icon: "circle-x",
        title: language.t("workspace.clone.toast.error.title", { name: workspaceName }),
        description: language.t("workspace.clone.toast.error.description"),
        duration: 10000,
      })
      return
    }
    setTimeout(tick, POLL_MS)
  }

  void tick()

  return {
    cancel: () => {
      cancelled = true
      toaster.dismiss(toastId)
    },
  }
}
