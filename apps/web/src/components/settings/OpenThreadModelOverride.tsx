import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  type EnvironmentId,
  type ModelOverrideScope,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { msg, part, plural, select, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { randomUUID } from "~/lib/utils";
import { useComposerDraftStore } from "../../composerDraftStore";
import { ensureLocalApi } from "../../localApi";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { useSettingsScope } from "./SettingsScopeContext";

const KEEP = "";
const MAX_LISTED_MODELS = 60;

const SCOPES: ReadonlyArray<{ readonly id: ModelOverrideScope; readonly label: string }> = [
  { id: "all", label: msg("All open threads") },
  { id: "tasks", label: msg("Only scheduled task threads") },
  { id: "adhoc", label: msg("Only threads without a task") },
];
interface ModelChoice {
  readonly key: string;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly label: string;
  /** Thinking levels this model offers, as id and label. */
  readonly efforts: ReadonlyArray<{ readonly id: string; readonly label: string }>;
}

/**
 * Sets a model, a thinking level, or both on every open thread of one
 * environment, and restores what was there before. Lives in settings because
 * it acts on all threads, not on the one in view.
 */
export function OpenThreadModelOverride() {
  const { connectedEnvironments } = useSettingsScope();
  const environment = connectedEnvironments[0] ?? null;
  if (environment === null) return null;
  return (
    <OpenThreadModelOverrideControls
      environmentId={environment.environmentId}
      environmentLabel={environment.label}
    />
  );
}

function OpenThreadModelOverrideControls({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const allowed = useAtomValue(
    serverEnvironment.overrideOpenThreadModels.permissionAtom(environmentId),
  );
  const gt = useGT();
  const m = useMessages();
  const apply = useAtomCommand(serverEnvironment.overrideOpenThreadModels);
  const restore = useAtomCommand(serverEnvironment.overrideOpenThreadModels);
  const [modelKey, setModelKey] = useState(KEEP);
  const [effort, setEffort] = useState(KEEP);
  const [keepOwnAccount, setKeepOwnAccount] = useState(false);
  const [filter, setFilter] = useState("");
  const [scope, setScope] = useState<ModelOverrideScope>("all");
  const [pending, setPending] = useState(false);
  // What the server holds in force for task threads and for the others. It
  // also reaches threads that open later, so the page says so instead of
  // looking as if nothing were set.
  const [standing, setStanding] = useState<
    Extract<Awaited<ReturnType<typeof apply>>, { _tag: "Success" }>["value"]["standing"]
  >({ tasks: null, adhoc: null });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server has no push for the override; a call without a model reads it once the permission is known
  useEffect(() => {
    if (!allowed) return;
    let current = true;
    void apply({ environmentId, input: { commandId: CommandId.make(randomUUID()) } }).then(
      (result) => {
        if (current && result._tag === "Success") setStanding(result.value.standing);
      },
    );
    return () => {
      current = false;
    };
  }, [allowed, apply, environmentId]);

  const choices: ReadonlyArray<ModelChoice> = deriveProviderInstanceEntries(providers)
    .filter((entry) => entry.enabled && entry.isAvailable && entry.status === "ready")
    .flatMap((entry) =>
      entry.models
        .filter((model) => model.isLegacy !== true)
        .map((model) => ({
          key: `${entry.instanceId}\n${model.slug}`,
          instanceId: entry.instanceId,
          model: model.slug,
          label: `${entry.displayName} · ${model.name}`,
          efforts: (model.capabilities?.optionDescriptors ?? []).flatMap((descriptor) =>
            descriptor.type === "select" && /effort/i.test(descriptor.id)
              ? descriptor.options.map((option) => ({ id: option.id, label: option.label }))
              : [],
          ),
        })),
    );
  const chosen = choices.find((choice) => choice.key === modelKey) ?? null;
  // Some providers list hundreds of models; the list shows what the filter
  // leaves, and never more than fits a menu.
  const needle = filter.trim().toLowerCase();
  const listed = choices
    .filter((choice) => needle === "" || choice.label.toLowerCase().includes(needle))
    .slice(0, MAX_LISTED_MODELS);
  // With a model chosen, its own levels; otherwise every level some model offers.
  const effortLabels = new Map<string, string>();
  for (const choice of chosen === null ? choices : [chosen]) {
    for (const level of choice.efforts) {
      if (!effortLabels.has(level.id)) effortLabels.set(level.id, level.label);
    }
  }
  const efforts = [...effortLabels].map(([id, label]) => ({ id, label }));
  const effortValue = efforts.some((level) => level.id === effort) ? effort : KEEP;

  const report = (
    result: Awaited<ReturnType<typeof apply>> | Awaited<ReturnType<typeof restore>>,
    done: (threads: number) => string,
    failed: string,
  ) => {
    if (result._tag === "Success") {
      setStanding(result.value.standing);
      // A composer keeps its own saved pick per thread, which would hide the
      // change; move every changed thread's composer along.
      const drafts = useComposerDraftStore.getState();
      for (const entry of result.value.changed) {
        drafts.setModelSelection(
          scopeThreadRef(environmentId, entry.threadId),
          entry.modelSelection,
          { explicit: true, replaceOptions: true },
        );
      }
      toastManager.add({ type: "success", title: done(result.value.threads) });
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: failed,
        description: String(squashAtomCommandFailure(result)),
      });
    }
  };
  const run = async (action: "apply" | "restore") => {
    const what = [
      chosen?.label,
      effortValue === KEEP ? null : gt`thinking ${{ effort: effortValue }}`,
    ]
      .filter((part) => part !== null && part !== undefined)
      .join(", ");
    const confirmed = await ensureLocalApi().dialogs.confirm(
      action === "apply"
        ? gt`Set ${{ what }} on every ${select({ scope }, { all: "open thread", tasks: "scheduled task thread", adhoc: "open thread without a task" })} on ${{ label: environmentLabel }}? Each thread uses it from its next message; a run under way is not touched. A thread that moves to another model or account loses its prompt cache: its next message pays its whole context again at the cache-write price.`
        : gt`Put back the models every ${select({ scope }, { all: "open thread", tasks: "scheduled task thread", adhoc: "open thread without a task" })} on ${{ label: environmentLabel }} had before? Threads you have changed since keep your choice.`,
    );
    if (!confirmed) return;
    setPending(true);
    // The commands settle into results instead of throwing, so no `try` is needed.
    const commandId = CommandId.make(randomUUID());
    if (action === "apply") {
      report(
        await apply({
          environmentId,
          input: {
            commandId,
            ...(chosen === null
              ? {}
              : { model: { instanceId: chosen.instanceId, model: chosen.model } }),
            ...(effortValue === KEEP ? {} : { effort: effortValue }),
            ...(keepOwnAccount && chosen !== null ? { keepOwnAccount: true } : {}),
            scope,
          },
        }),
        (threads) =>
          threads === 0
            ? gt`Every ${select({ scope }, { all: "open thread", tasks: "scheduled task thread", adhoc: "open thread without a task" })} already had this`
            : gt`${plural({ threads }, { one: part`Set on ${{ threads }} ${select({ scope }, { all: "open thread", tasks: "scheduled task thread", adhoc: "open thread without a task" })}`, other: part`Set on ${{ threads }} ${select({ scope }, { all: "open threads", tasks: "scheduled task threads", adhoc: "open threads without a task" })}` })}`,
        gt`Could not set the model on the open threads`,
      );
    } else {
      report(
        await restore({ environmentId, input: { commandId, restore: true, scope } }),
        (threads) =>
          threads === 0
            ? gt`Nothing to put back`
            : gt`Put back on ${plural({ threads }, { one: part`${{ threads }} thread`, other: part`${{ threads }} threads` })}`,
        gt`Could not restore the models`,
      );
    }
    setPending(false);
  };

  const describe = (override: (typeof standing)["tasks"]) => {
    if (override === null) return null;
    const model =
      override.model === undefined
        ? null
        : (choices.find(
            (choice) =>
              choice.instanceId === override.model?.instanceId &&
              choice.model === override.model?.model,
          )?.label ?? `${override.model.instanceId} · ${override.model.model}`);
    return [
      model,
      override.effort === undefined ? null : gt`thinking ${{ effort: override.effort }}`,
      override.keepOwnAccount === true ? gt`each thread stays on its own account` : null,
    ]
      .filter((part) => part !== null)
      .join(", ");
  };
  const tasksText = describe(standing.tasks);
  const adhocText = describe(standing.adhoc);
  // One line when both parts follow the same override, one per part otherwise.
  const standingLines =
    tasksText !== null && tasksText === adhocText
      ? [gt`In force for all open threads: ${{ rule: tasksText }}.`]
      : [
          tasksText === null
            ? null
            : gt`In force for scheduled task threads: ${{ rule: tasksText }}.`,
          adhocText === null
            ? null
            : gt`In force for threads without a task: ${{ rule: adhocText }}.`,
        ].filter((line) => line !== null);

  return (
    <div className="flex flex-wrap items-center gap-2 pt-3">
      {standingLines.length === 0 ? null : (
        <div className="w-full text-xs text-muted-foreground" data-testid="standing-model-override">
          {standingLines.map((line) => (
            <p key={line}>{line}</p>
          ))}
          <p>{gt`Until you put it back, a thread that opens later is set to it when a task, an agent or the server writes to it. A thread you have written in since keeps the model you picked in the composer.`}</p>
        </div>
      )}
      <Select
        value={scope}
        onValueChange={(value) => setScope((value as ModelOverrideScope | null) ?? "all")}
      >
        <SelectTrigger size="sm" aria-label={gt`Which threads`} className="w-56">
          <SelectValue>{m(SCOPES.find((entry) => entry.id === scope)?.label)}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {SCOPES.map((entry) => (
            <SelectItem key={entry.id} value={entry.id}>
              {m(entry.label)}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <Input
        nativeInput
        aria-label={gt`Filter the model list`}
        placeholder={gt`${plural({ count: choices.length }, { one: part`Filter ${{ count: choices.length }} models`, other: part`Filter ${{ count: choices.length }} models` })}`}
        className="w-40"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
      <Select value={modelKey} onValueChange={(value) => setModelKey(value ?? KEEP)}>
        <SelectTrigger size="sm" aria-label={gt`Model for all open threads`} className="w-56">
          <SelectValue>{chosen?.label ?? gt`Keep each thread's model`}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          <SelectItem value={KEEP}>{gt`Keep each thread's model`}</SelectItem>
          {listed.map((choice) => (
            <SelectItem key={choice.key} value={choice.key}>
              {choice.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <Select value={effortValue} onValueChange={(value) => setEffort(value ?? KEEP)}>
        <SelectTrigger
          size="sm"
          aria-label={gt`Thinking level for all open threads`}
          className="w-40"
        >
          <SelectValue>
            {efforts.find((level) => level.id === effortValue)?.label ?? gt`Keep thinking level`}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup>
          <SelectItem value={KEEP}>{gt`Keep thinking level`}</SelectItem>
          {efforts.map((level) => (
            <SelectItem key={level.id} value={level.id}>
              {level.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {/* The list names an account with each model, and choosing one moves the threads to
          that account. This keeps them where they are and changes only the model. */}
      <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Switch
          checked={keepOwnAccount}
          disabled={chosen === null}
          onCheckedChange={(checked) => setKeepOwnAccount(checked === true)}
          aria-label={gt`Keep each thread on its own account`}
        />
        {gt`Keep each thread on its own account`}
      </label>
      <Button
        size="xs"
        disabled={pending || !allowed || (chosen === null && effortValue === KEEP)}
        onClick={() => void run("apply")}
      >
        {gt`Set on ${select({ scope }, { all: "all open threads", tasks: "scheduled task threads", adhoc: "open threads without a task" })}`}
      </Button>
      <Button
        size="xs"
        variant="outline"
        disabled={pending || !allowed}
        onClick={() => void run("restore")}
      >
        {gt`Put back`}
      </Button>
    </div>
  );
}
