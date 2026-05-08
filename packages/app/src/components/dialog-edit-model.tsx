import { Button } from "@opencode-ai/ui/button"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Switch } from "@opencode-ai/ui/switch"
import { TextField } from "@opencode-ai/ui/text-field"
import { showToast } from "@opencode-ai/ui/toast"
import { useMutation } from "@tanstack/solid-query"
import { createMemo, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useGlobalSync } from "@/context/global-sync"
import { useLanguage } from "@/context/language"

type InterleavedField = "" | "reasoning_content" | "reasoning_details"

type FormState = {
  name: string
  context: string
  output: string
  reasoning: boolean
  interleaved: InterleavedField
  err: { name?: string; context?: string; output?: string }
}

function asNumber(value: string): number | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const n = Number(trimmed)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

export function DialogEditModel(props: { providerID: string; modelID: string }) {
  const dialog = useDialog()
  const globalSync = useGlobalSync()
  const language = useLanguage()

  const provider = createMemo(() => globalSync.data.provider.all.find((p) => p.id === props.providerID))
  const model = createMemo(() => provider()?.models[props.modelID])
  const stored = createMemo(() => globalSync.data.config.provider?.[props.providerID]?.models?.[props.modelID])
  const isOverridden = createMemo(() => stored() !== undefined)

  const initialInterleaved = (): InterleavedField => {
    const m = model()
    if (!m) return ""
    const i = m.capabilities.interleaved
    if (typeof i === "object" && i !== null) return i.field
    return i ? "reasoning_content" : ""
  }

  const [form, setForm] = createStore<FormState>({
    name: model()?.name ?? "",
    context: model()?.limit?.context ? String(model()!.limit!.context) : "",
    output: model()?.limit?.output ? String(model()!.limit!.output) : "",
    reasoning: Boolean(model()?.capabilities.reasoning),
    interleaved: initialInterleaved(),
    err: {},
  })

  const validate = (): FormState["err"] | null => {
    const err: FormState["err"] = {}
    if (!form.name.trim()) err.name = language.t("dialog.editModel.error.name")
    if (asNumber(form.context) === undefined) err.context = language.t("dialog.editModel.error.context")
    if (asNumber(form.output) === undefined) err.output = language.t("dialog.editModel.error.output")
    setForm("err", err)
    return Object.keys(err).length > 0 ? err : null
  }

  const buildSavePatch = () => {
    const cfgProvider = (globalSync.data.config.provider ?? {}) as Record<string, Record<string, unknown>>
    const existing = cfgProvider[props.providerID] ?? {}
    const existingModels = (existing.models ?? {}) as Record<string, Record<string, unknown>>

    const next: Record<string, unknown> = {
      name: form.name.trim(),
      limit: { context: asNumber(form.context)!, output: asNumber(form.output)! },
    }
    if (form.reasoning) {
      next.reasoning = true
      if (form.interleaved) {
        next.interleaved = { field: form.interleaved }
      }
    }

    return {
      provider: {
        ...cfgProvider,
        [props.providerID]: {
          ...existing,
          models: { ...existingModels, [props.modelID]: next },
        },
      },
    }
  }

  const buildResetPatch = () => {
    const cfgProvider = (globalSync.data.config.provider ?? {}) as Record<string, Record<string, unknown>>
    const existing = cfgProvider[props.providerID] ?? {}
    const existingModels = (existing.models ?? {}) as Record<string, Record<string, unknown>>
    const nextModels = { ...existingModels }
    delete nextModels[props.modelID]

    return {
      provider: {
        ...cfgProvider,
        [props.providerID]: { ...existing, models: nextModels },
      },
    }
  }

  const saveMutation = useMutation(() => ({
    mutationFn: async (input: { kind: "save" | "reset" }) => {
      const patch = input.kind === "save" ? buildSavePatch() : buildResetPatch()
      await globalSync.updateConfig(patch as never)
      return input.kind
    },
    onSuccess: (kind) => {
      dialog.close()
      showToast({
        variant: "success",
        icon: "circle-check",
        title:
          kind === "reset"
            ? language.t("dialog.editModel.toast.reset.title")
            : language.t("dialog.editModel.toast.saved.title"),
      })
    },
    onError: (err) => {
      const message = err instanceof Error ? err.message : String(err)
      showToast({ title: language.t("common.requestFailed"), description: message })
    },
  }))

  const handleSubmit = (e: SubmitEvent) => {
    e.preventDefault()
    if (saveMutation.isPending) return
    if (validate()) return
    saveMutation.mutate({ kind: "save" })
  }

  const handleReset = () => {
    if (saveMutation.isPending) return
    saveMutation.mutate({ kind: "reset" })
  }

  return (
    <Dialog title={language.t("dialog.editModel.title")}>
      <Show when={model()} fallback={<div class="text-14-regular text-text-weak p-4">Model not found</div>}>
        <form onSubmit={handleSubmit} class="flex flex-col gap-4 p-4 min-w-[420px]">
          <TextField
            label={language.t("dialog.editModel.field.name")}
            value={form.name}
            onChange={(v) => setForm("name", v)}
            validationState={form.err.name ? "invalid" : undefined}
            error={form.err.name}
          />
          <TextField
            label={language.t("dialog.editModel.field.context")}
            value={form.context}
            onChange={(v) => setForm("context", v)}
            validationState={form.err.context ? "invalid" : undefined}
            error={form.err.context}
            inputmode="numeric"
          />
          <TextField
            label={language.t("dialog.editModel.field.output")}
            value={form.output}
            onChange={(v) => setForm("output", v)}
            validationState={form.err.output ? "invalid" : undefined}
            error={form.err.output}
            inputmode="numeric"
          />
          <div class="flex items-center justify-between gap-4">
            <span class="text-14-regular text-text-strong">{language.t("dialog.editModel.field.reasoning")}</span>
            <Switch checked={form.reasoning} onChange={(checked) => setForm("reasoning", checked)} hideLabel>
              {language.t("dialog.editModel.field.reasoning")}
            </Switch>
          </div>
          <Show when={form.reasoning}>
            <label class="flex flex-col gap-1">
              <span class="text-14-regular text-text-strong">
                {language.t("dialog.editModel.field.interleaved")}
              </span>
              <select
                class="bg-surface-base text-text-strong rounded-lg px-3 py-2 text-14-regular"
                value={form.interleaved}
                onChange={(e) => setForm("interleaved", (e.currentTarget.value as InterleavedField) ?? "")}
              >
                <option value="">{language.t("dialog.editModel.interleaved.none")}</option>
                <option value="reasoning_content">reasoning_content</option>
                <option value="reasoning_details">reasoning_details</option>
              </select>
            </label>
          </Show>
          <div class="flex items-center justify-between gap-2 pt-2">
            <Show when={isOverridden()}>
              <Button type="button" variant="ghost" onClick={handleReset} disabled={saveMutation.isPending}>
                {language.t("dialog.editModel.action.reset")}
              </Button>
            </Show>
            <div class="flex items-center gap-2 ml-auto">
              <Button type="button" variant="ghost" onClick={() => dialog.close()}>
                {language.t("common.cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={saveMutation.isPending}>
                {saveMutation.isPending ? language.t("common.saving") : language.t("common.save")}
              </Button>
            </div>
          </div>
        </form>
      </Show>
    </Dialog>
  )
}
