import { useId, useRef, useState } from "react";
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
  isReasoningSelect,
  replaceDescriptorCurrentValue,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import {
  buildProviderOptionSelectionsFromDescriptors,
  getProviderOptionDescriptors,
  getProviderOptionCurrentValue,
  getProviderOptionCurrentLabel,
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
import { Boxes, Check, Search, Shield, Star, X, Zap } from "lucide-react";
import { cn } from "@t3tools/client-ui/cn";
import {
  AntigravityIcon,
  ClaudeAI,
  OpenAI,
  ProviderPackageIcon,
} from "@t3tools/client-ui/provider-icon";
import { getProviderClient } from "@t3tools/client-runtime/provider-clients";
import { providerInstanceInitials } from "@t3tools/client-runtime/state/provider-instance-display";
import { rankModelPickerSearch } from "@t3tools/client-runtime/model-search";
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
  const [showOptions, setShowOptions] = useState(false);
  const id = useId();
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
  const tier = descriptors.find((item) => item.id === "serviceTier" && item.type === "select");
  const tierChoices = tier?.type === "select" ? selectableProviderOptionChoices(tier) : [];
  const quickTier = tierChoices.length === 2 ? tier : undefined;
  const options = descriptors.filter((item) => item !== quickTier);
  const hasOptions = options.length > 0;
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
      panels
      className="h-[min(34rem,90dvh)] max-w-2xl max-md:h-[85dvh]"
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
      {hasOptions && (
        <div className="mx-4 mb-3 grid grid-cols-2 rounded-xl bg-grouped-card p-1 text-footnote md:hidden">
          {[false, true].map((optionsTab) => (
            <button
              type="button"
              key={String(optionsTab)}
              aria-pressed={showOptions === optionsTab}
              className="min-h-9 rounded-lg font-medium text-foreground-muted aria-pressed:bg-sheet-solid aria-pressed:text-foreground aria-pressed:shadow-sm"
              onClick={() => setShowOptions(optionsTab)}
            >
              {optionsTab ? <T>Options</T> : gt`Models`}
            </button>
          ))}
        </div>
      )}
      <div className="flex min-h-0 flex-1 border-y border-separator">
        <div className={cn("flex min-w-0 flex-1", hasOptions && showOptions && "max-md:hidden")}>
          <ModelList
            models={models}
            config={config}
            chosen={chosen}
            select={(model) => {
              if (chosen?.key !== model.key) setPending(model.selection);
            }}
          />
        </div>
        {hasOptions && (
          <section
            key={chosen?.key}
            className={cn(
              "w-full overflow-y-auto overscroll-contain px-4 pb-3 md:w-64 md:border-l md:border-separator",
              !showOptions && "max-md:hidden",
            )}
          >
            <h3 className="truncate border-b border-separator py-3 text-footnote font-medium">
              {chosen?.shortName || chosen?.label}
            </h3>
            {options.map((descriptor) => {
              const value = getProviderOptionCurrentValue(descriptor, pending);
              const locked =
                traits.ultrathinkPromptControlled &&
                descriptor.id === traits.primarySelectDescriptor?.id;
              if (descriptor.type === "boolean") {
                return (
                  <label
                    key={descriptor.id}
                    className="flex min-h-11 items-center justify-between gap-3 text-footnote"
                  >
                    {descriptor.label}
                    <input
                      type="checkbox"
                      role="switch"
                      checked={value === true}
                      onChange={(event) => changeOption(descriptor.id, event.target.checked)}
                      className="size-5 accent-primary"
                    />
                  </label>
                );
              }
              const items = selectableProviderOptionChoices(descriptor);
              return (
                <fieldset
                  key={descriptor.id}
                  disabled={locked}
                  className="mt-3 min-w-0 space-y-1 text-footnote"
                >
                  <legend className="mb-1 text-caption font-medium text-foreground-muted">
                    {descriptor.label}
                  </legend>
                  {isReasoningSelect(descriptor) && items.length > 0 && !locked ? (
                    items.map((item) => (
                      <label
                        key={item.id}
                        className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-2 hover:bg-row-hover has-checked:bg-primary/10 has-focus-visible:ring-2 has-focus-visible:ring-inset has-focus-visible:ring-focus md:min-h-8"
                      >
                        <input
                          type="radio"
                          className="sr-only"
                          name={id + descriptor.id}
                          checked={value === item.id}
                          onChange={() => changeOption(descriptor.id, item.id)}
                        />
                        <span className="min-w-0 flex-1 wrap-anywhere">{item.label}</span>
                        {value === item.id && (
                          <Check aria-hidden className="size-4 text-primary-text" />
                        )}
                      </label>
                    ))
                  ) : (
                    <Select
                      items={items.map((item) => ({ value: item.id, label: item.label }))}
                      value={String(value ?? "")}
                      disabled={locked}
                      onValueChange={(next) => {
                        if (next) changeOption(descriptor.id, next);
                      }}
                    >
                      <SelectTrigger size="lg" aria-label={descriptor.label}>
                        <SelectValue>{locked ? gt`Ultrathink` : undefined}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup alignItemWithTrigger={false}>
                        {items.map((item) => (
                          <SelectItem size="touch" key={item.id} value={item.id}>
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  )}
                </fieldset>
              );
            })}
          </section>
        )}
      </div>
      <footer className="flex shrink-0 items-center justify-between gap-1 px-3 pt-2 max-[360px]:px-1.5 pb-[max(8px,env(safe-area-inset-bottom))]">
        {quickTier && (
          <div
            role="group"
            aria-label={quickTier.label}
            className="flex min-w-0 rounded-xl bg-grouped-card p-1"
          >
            {tierChoices.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={getProviderOptionCurrentValue(quickTier, pending) === item.id}
                onClick={() => changeOption(quickTier.id, item.id)}
                className="flex min-h-9 min-w-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-footnote text-foreground-muted hover:text-foreground aria-pressed:bg-sheet-solid aria-pressed:text-foreground aria-pressed:shadow-sm md:min-h-7"
              >
                {item.label === "Fast" && (
                  <Zap aria-hidden className="size-3.5 max-[360px]:hidden" />
                )}
                <span className="truncate">{item.label}</span>
              </button>
            ))}
          </div>
        )}
        <div className="ml-auto min-w-0">
          <Select
            items={choices.map((choice) => ({ value: choice.mode, label: m(choice.label) }))}
            value={mode}
            onValueChange={(value) => {
              if (value) setPendingMode(value);
            }}
          >
            <SelectTrigger variant="ghost" size="lg" aria-label={gt`Runtime`}>
              <Shield aria-hidden className="max-[360px]:hidden" />
              <SelectValue />
            </SelectTrigger>
            <SelectPopup align="end" matchTriggerWidth={false} alignItemWithTrigger={false}>
              {choices.map((choice) => (
                <SelectItem
                  size="touch"
                  key={choice.mode}
                  value={choice.mode}
                  disabled={Boolean(choice.disabledReason)}
                >
                  <span className="block w-[min(16rem,65vw)]">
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
      </footer>
    </Dialog>
  );
}

export function ModelIcon({ driver }: { driver: string | undefined }) {
  const props = { className: "size-5 shrink-0", "aria-hidden": true };
  if (driver === "codex") return <OpenAI {...props} />;
  if (driver === "claudeAgent") return <ClaudeAI {...props} />;
  if (driver === "antigravity") return <AntigravityIcon {...props} />;
  const icon = getProviderClient(driver)?.icon;
  return icon ? <ProviderPackageIcon icon={icon} {...props} /> : <Boxes {...props} />;
}

export function modelSummary(model: ModelOption, prompt: string) {
  const descriptors = model.capabilities
    ? getProviderOptionDescriptors({
        caps: model.capabilities,
        selections: model.selection.options,
      })
    : [];
  const reasoning = descriptors.find(isReasoningSelect);
  const effort = getPromptControlledTraits(descriptors, prompt).ultrathinkPromptControlled
    ? "Ultrathink"
    : getProviderOptionCurrentLabel(reasoning, model.selection);
  return [model.shortName || model.label, effort].filter(Boolean).join(" ");
}

function ModelList({
  models,
  chosen,
  config,
  select,
}: {
  models: ReadonlyArray<ModelOption>;
  chosen: ModelOption | undefined;
  config: ServerConfig | null;
  select: (model: ModelOption) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<string | null>(chosen?.providerKey ?? null);
  const groups = groupByProvider(models);
  const favoriteKeys = new Set(
    config?.settings?.favorites?.map(({ provider, model }) => `${provider}:${model}`),
  );
  const favorites = models.filter((model) => favoriteKeys.has(model.key));
  const searching = query.trim().length > 0;
  const showFavorites = filter === null && favorites.length > 0;
  const active = showFavorites
    ? undefined
    : (groups.find((group) => group.providerKey === filter) ?? groups[0]);
  const visible = searching
    ? rankModelPickerSearch(models, query, (model) => ({
        driverKind: model.providerDriver,
        providerDisplayName: model.providerLabel,
        name: model.label,
        slug: model.slug,
        shortName: model.shortName ?? "",
        subProvider: model.subtitle,
        isFavorite: favoriteKeys.has(model.key),
      }))
    : (active?.models ?? favorites);
  function changeQuery(text: string) {
    setQuery(text);
    list.current?.scrollTo(0, 0);
  }
  function switchGroup(key: string | null) {
    setFilter(key);
    changeQuery("");
  }
  const groupClass =
    "relative flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-xl hover:bg-row-hover aria-pressed:bg-primary/10 aria-pressed:text-primary-text md:size-10";
  return (
    <>
      <div className="flex shrink-0 flex-col gap-1 overflow-y-auto overscroll-contain border-r border-separator bg-grouped-card/50 p-1.5">
        {favorites.length > 0 && (
          <button
            type="button"
            className={groupClass}
            aria-label={gt`Favorites`}
            aria-pressed={!searching && showFavorites}
            onClick={() => switchGroup(null)}
          >
            <Star aria-hidden className="size-5 fill-current" />
          </button>
        )}
        {groups.map((group) => (
          <button
            type="button"
            key={group.providerKey}
            className={groupClass}
            aria-label={group.providerLabel}
            aria-pressed={!searching && active === group}
            onClick={() => switchGroup(group.providerKey)}
          >
            <ModelIcon driver={group.models[0]?.providerDriver} />
            {group.models[0]?.providerBadge?.showBadge && (
              <span
                aria-hidden
                className="absolute right-0 bottom-0 rounded-md bg-foreground px-1 text-[10px] font-medium text-screen"
              >
                {providerInstanceInitials(group.providerLabel)}
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="flex min-w-0 flex-1 flex-col px-3">
        <div className="flex shrink-0 items-center border-b border-separator py-1.5 focus-within:border-primary">
          <Search aria-hidden className="ml-1 size-4 shrink-0 text-foreground-muted" />
          <Input
            ref={search}
            unstyled
            size="lg"
            type="search"
            aria-label={gt`Find a model`}
            placeholder={gt`Find a model`}
            value={query}
            onChange={(event) => changeQuery(event.target.value)}
          />
          {query && (
            <Button
              variant="ghost"
              size="icon-sm-pill"
              aria-label={gt`Clear search`}
              onClick={() => {
                changeQuery("");
                search.current?.focus();
              }}
            >
              <X />
            </Button>
          )}
        </div>
        <div
          ref={list}
          role="radiogroup"
          aria-label={gt`Models`}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-2"
        >
          {!searching && (
            <h3 className="mb-1 truncate px-2 text-caption font-medium text-foreground-muted">
              {active?.providerLabel ?? gt`Favorites`}
            </h3>
          )}
          {visible.map((model) => (
            <button
              type="button"
              role="radio"
              aria-checked={chosen?.key === model.key}
              key={model.key}
              disabled={model.isUnavailable}
              onClick={() => {
                if (searching) setFilter(model.providerKey);
                select(model);
              }}
              className="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-left text-footnote hover:bg-row-hover focus-visible:outline-offset-[-2px] disabled:opacity-45 aria-checked:bg-primary/10 md:min-h-9"
            >
              {(searching || !active) && <ModelIcon driver={model.providerDriver} />}
              <span className="min-w-0 flex-1">
                <span className="block truncate">{model.label}</span>
                {(model.subtitle || searching || !active) && (
                  <span className="block truncate text-caption text-foreground-muted">
                    {[searching || !active ? model.providerLabel : "", model.subtitle]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                )}
              </span>
              {favoriteKeys.has(model.key) && (
                <Star aria-hidden className="size-3.5 fill-current text-amber-500" />
              )}
              {chosen?.key === model.key && (
                <Check aria-hidden className="size-4 text-primary-text" />
              )}
            </button>
          ))}
          {visible.length === 0 && (
            <p className="px-4 py-6 text-footnote text-foreground-muted">
              <T>No matching models</T>
            </p>
          )}
        </div>
      </div>
    </>
  );
}
