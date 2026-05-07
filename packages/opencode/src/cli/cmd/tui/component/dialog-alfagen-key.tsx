import { createSignal, Show } from "solid-js"
import { useSync } from "@tui/context/sync"
import { useDialog } from "@tui/ui/dialog"
import { useSDK } from "../context/sdk"
import { DialogPrompt } from "../ui/dialog-prompt"
import { useTheme } from "../context/theme"
import { ALFAGEN_PROVIDER_ID } from "@/provider/alfagen"

export function DialogAlfagenKey(props: { invalid?: boolean }) {
  const dialog = useDialog()
  const sdk = useSDK()
  const sync = useSync()
  const { theme } = useTheme()
  const [error, setError] = createSignal(props.invalid ?? false)

  return (
    <DialogPrompt
      title="AlfaGen API key"
      placeholder="API key"
      description={() => (
        <box gap={1}>
          <text fg={theme.textMuted}>
            Enter your AlfaGen API key to connect to {" "}
            <span style={{ fg: theme.primary }}>https://alfagen.moscow.alfaintra.net</span>.
          </text>
          <Show when={error()}>
            <text fg={theme.error}>API key was rejected. Try again.</text>
          </Show>
        </box>
      )}
      onConfirm={async (value) => {
        const key = value.trim()
        if (!key) {
          setError(true)
          return
        }
        setError(false)
        const result = await sdk.client.auth.set({
          providerID: ALFAGEN_PROVIDER_ID,
          auth: { type: "api", key },
        })
        if (result.error) {
          setError(true)
          return
        }
        await sdk.client.instance.dispose()
        await sync.bootstrap()
        dialog.clear()
      }}
    />
  )
}
