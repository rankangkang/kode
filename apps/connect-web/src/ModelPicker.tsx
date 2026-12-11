import { useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import type { EnvironmentId, ModelSelection, RuntimeMode, ServerConfig } from "@t3tools/contracts";
import { groupByProvider, type ModelOption } from "@t3tools/client-runtime/model-options";
import {
  compatibleRuntimeModeForChoices,
  runtimeModeChoicesForSupportedModes,
  withManagedRuntimeModeLimits,
  withProviderRuntimeModeLimits,
} from "@t3tools/client-runtime/runtime-mode-choices";
import {
  getPromptControlledTraits,
  getTraitSelectChange,
  replaceDescriptorCurrentValue,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import {
  buildProviderOptionSelectionsFromDescriptors,
  getProviderOptionDescriptors,
  getProviderOptionCurrentValue,
} from "@t3tools/shared/model";
import { Button } from "@t3tools/client-ui/button";
import { Input } from "@t3tools/client-ui/input";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectPopup,
  SelectItem,
} from "@t3tools/client-ui/select";
import { Check } from "lucide-react";
import { Dialog } from "./Dialog";
import { server } from "./runtime";

export function ModelPicker({
  models,
  selection,
  runtimeMode,
  prompt,
  environmentId,
  cwd,
  config,
  close,
  apply,
}: {
  models: ReadonlyArray<ModelOption>;
  selection: ModelSelection;
  runtimeMode: RuntimeMode;
  prompt: string;
  environmentId: EnvironmentId;
  cwd: string;
  config: ServerConfig | null;
  close: () => void;
  apply: (selection: ModelSelection, runtimeMode: RuntimeMode, prompt: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(selection);
  const [pendingMode, setPendingMode] = useState(runtimeMode);
  const [pendingPrompt, setPendingPrompt] = useState(prompt);
  const chosen = models.find(
    (model) =>
      model.selection.instanceId === pending.instanceId &&
      (model.selection.model === pending.model || model.slug === pending.model),
  );
  const result = useAtomValue(
    server.providerRuntimeModeLimits(
      { environmentId, input: { instanceId: pending.instanceId, cwd } },
      "picker",
    ),
  );
  const limits = AsyncResult.getOrElse(result, () => null);
  const choices = withProviderRuntimeModeLimits(
    withManagedRuntimeModeLimits(
      runtimeModeChoicesForSupportedModes(chosen?.supportedRuntimeModes),
      [config?.managedPolicy],
      m,
    ),
    limits?.limits,
    m,
  );
  const mode = compatibleRuntimeModeForChoices(
    pendingMode,
    choices.filter((choice) => !choice.disabledReason),
  );
  const descriptors = chosen?.capabilities
    ? getProviderOptionDescriptors({ caps: chosen.capabilities, selections: pending.options })
    : [];
  const traits = getPromptControlledTraits(descriptors, pendingPrompt);
  const groups = groupByProvider(
    models.filter((model) =>
      `${model.label} ${model.providerLabel}`
        .toLocaleLowerCase()
        .includes(query.toLocaleLowerCase()),
    ),
  );
  function changeOption(id: string, value: string | boolean) {
    const descriptor = descriptors.find((item) => item.id === id);
    if (!descriptor) return;
    const change =
      descriptor.type === "select" && typeof value === "string"
        ? getTraitSelectChange({ ...traits, descriptors }, descriptor, pendingPrompt, value)
        : null;
    if (descriptor.type === "select" && !change) return;
    if (change) setPendingPrompt(change.prompt);
    const options =
      change?.modelOptions ??
      buildProviderOptionSelectionsFromDescriptors(
        replaceDescriptorCurrentValue(descriptors, id, value),
      );
    setPending({
      instanceId: pending.instanceId,
      model: pending.model,
      ...(options ? { options } : {}),
    });
  }
  return (
    <Dialog
      label={gt`Thread settings`}
      close={close}
      actions={
        <Button
          size="icon-xl"
          aria-label={gt`Done`}
          disabled={
            !chosen ||
            chosen.isUnavailable ||
            !choices.some((choice) => choice.mode === mode && !choice.disabledReason)
          }
          onClick={() => apply(pending, mode, pendingPrompt)}
        >
          <Check />
        </Button>
      }
    >
      <div className="min-h-0">
        {groups.map((group) => (
          <section className="mb-4" key={group.providerKey}>
            <h3 className="mb-2 px-2 text-footnote font-medium text-foreground-muted">
              {group.providerLabel}
            </h3>
            <div className="overflow-hidden rounded-2xl bg-grouped-card">
              {group.models.map((model) => (
                <button
                  type="button"
                  role="radio"
                  aria-checked={chosen?.key === model.key}
                  key={model.key}
                  disabled={model.isUnavailable}
                  onClick={() => setPending(model.selection)}
                  className="flex min-h-12 w-full cursor-pointer items-center gap-3 px-4 py-3 text-left hover:bg-row-hover disabled:opacity-45"
                >
                  <span className="min-w-0 flex-1 truncate">{model.label}</span>
                  {chosen?.key === model.key && (
                    <Check aria-hidden className="size-4 text-primary-text" />
                  )}
                </button>
              ))}
            </div>
          </section>
        ))}
        {groups.length === 0 && (
          <p className="px-4 py-6 text-footnote text-foreground-muted">
            <T>No matching models</T>
          </p>
        )}
      </div>
      <h3 className="my-3 px-2 text-footnote font-medium text-foreground-muted">
        <T>Options</T>
      </h3>
      <div className="space-y-3 rounded-2xl bg-grouped-card p-4">
        {descriptors.map((descriptor) =>
          descriptor.type === "select" ? (
            <div key={descriptor.id} className="space-y-2">
              <p className="text-footnote">{descriptor.label}</p>
              <Select
                items={selectableProviderOptionChoices(descriptor).map((option) => ({
                  value: option.id,
                  label: option.label,
                }))}
                value={String(getProviderOptionCurrentValue(descriptor, pending) ?? "")}
                disabled={
                  traits.ultrathinkPromptControlled &&
                  descriptor.id === traits.primarySelectDescriptor?.id
                }
                onValueChange={(value) => {
                  if (value) changeOption(descriptor.id, value);
                }}
              >
                <SelectTrigger size="touch" aria-label={descriptor.label}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {selectableProviderOptionChoices(descriptor).map((option) => (
                    <SelectItem size="touch" key={option.id} value={option.id}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : (
            <label
              key={descriptor.id}
              className="flex min-h-11 items-center justify-between gap-3 text-footnote"
            >
              {descriptor.label}
              <input
                type="checkbox"
                role="switch"
                checked={getProviderOptionCurrentValue(descriptor, pending) === true}
                onChange={(event) => changeOption(descriptor.id, event.target.checked)}
                className="size-5 accent-primary"
              />
            </label>
          ),
        )}
        <div className="space-y-2">
          <p className="text-footnote">
            <T>Runtime</T>
          </p>
          <Select
            items={choices.map((choice) => ({ value: choice.mode, label: m(choice.label) }))}
            value={mode}
            onValueChange={(value) => {
              if (value) setPendingMode(value);
            }}
          >
            <SelectTrigger size="touch" aria-label={gt`Runtime`}>
              <SelectValue />
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {choices.map((choice) => (
                <SelectItem
                  size="touch"
                  key={choice.mode}
                  value={choice.mode}
                  disabled={Boolean(choice.disabledReason)}
                >
                  <span>
                    {m(choice.label)}
                    <span className="block text-caption text-foreground-muted">
                      {choice.disabledReason ?? m(choice.description)}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>
      <div className="sticky bottom-0 z-10 mt-4 bg-sheet-solid py-3">
        <Input
          type="search"
          aria-label={gt`Find a model`}
          placeholder={gt`Find a model`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
    </Dialog>
  );
}
