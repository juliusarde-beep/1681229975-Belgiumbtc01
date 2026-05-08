import { Button } from "@opencode-ai/ui/button"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Icon } from "@opencode-ai/ui/icon"
import { type Component } from "solid-js"
import { useLanguage } from "@/context/language"

export type PickKindResult = "folder" | "repository"

/**
 * Two-button modal asking the user whether they want to open a local
 * folder or connect a Bitbucket repository. Surfaces (sidebar `+`,
 * home page, in-session add) wire `onPick` to either the existing
 * folder picker or `DialogConnectRepo`.
 */
export const DialogPickKind: Component<{
  onPick: (kind: PickKindResult) => void
  description?: string
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()

  const choose = (kind: PickKindResult) => {
    dialog.close()
    queueMicrotask(() => props.onPick(kind))
  }

  return (
    <Dialog title={language.t("dialog.pickKind.title")} class="w-full max-w-[520px] mx-auto">
      <div class="flex flex-col gap-4 p-6 pt-0">
        <p class="text-12-regular text-text-weak">
          {props.description ?? language.t("dialog.pickKind.description")}
        </p>
        <div class="grid grid-cols-2 gap-3">
          <button
            type="button"
            class="flex flex-col items-center justify-center gap-2 p-6 rounded-lg border border-border-weak-base hover:bg-surface-raised-base-hover transition-colors"
            onClick={() => choose("folder")}
          >
            <Icon name="folder-add-left" class="size-8 text-icon-strong-base" />
            <span class="text-14-medium text-text-strong">
              {language.t("dialog.pickKind.folder.title")}
            </span>
            <span class="text-12-regular text-text-weak text-center">
              {language.t("dialog.pickKind.folder.description")}
            </span>
          </button>
          <button
            type="button"
            class="flex flex-col items-center justify-center gap-2 p-6 rounded-lg border border-border-weak-base hover:bg-surface-raised-base-hover transition-colors"
            onClick={() => choose("repository")}
          >
            <Icon name="branch" class="size-8 text-icon-strong-base" />
            <span class="text-14-medium text-text-strong">
              {language.t("dialog.pickKind.repository.title")}
            </span>
            <span class="text-12-regular text-text-weak text-center">
              {language.t("dialog.pickKind.repository.description")}
            </span>
          </button>
        </div>
        <div class="flex justify-end pt-2">
          <Button type="button" variant="ghost" size="normal" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
