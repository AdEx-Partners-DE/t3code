import { useAtomValue } from "@effect/atom-react";
import {
  deriveCockpitAlerts,
  formatTokens,
  formatWait,
  HEAVY_CONTEXT_TOKENS,
} from "@t3tools/client-runtime/state/cockpit-alerts";
import {
  formatAutomationsSummary,
  summarizeAutomations,
} from "@t3tools/client-runtime/state/thread-automations";
import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { part, plural, useGT } from "gt-react-native";
import { useMemo } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { openSettings } from "../settings/settings-navigation";

export function HomeCockpit({
  environmentId,
  nowMs,
}: {
  readonly environmentId: EnvironmentId;
  readonly nowMs: number;
}) {
  const input = useMemo(() => ({}), []);
  const result = useAtomValue(serverEnvironment.threadChecklists({ environmentId, input }));
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, "resume queues");
  const navigation = useNavigation();
  const gt = useGT();
  const tasks = useEnvironmentQuery(serverEnvironment.scheduledTasksLive({ environmentId, input }))
    .data?.tasks;
  const automations = formatAutomationsSummary(
    summarizeAutomations({
      tasks: tasks ?? [],
      paused: settings?.scheduledTasksPaused === true,
      exemptIds: settings?.scheduledTasksPauseExemptIds ?? [],
    }),
    nowMs,
  );
  const alerts = deriveCockpitAlerts(Option.getOrNull(AsyncResult.value(result)), nowMs);
  const { questions, quietRuns, heavyContexts, waitingQueues } = alerts;
  const queuesLine = (queues: NonNullable<typeof waitingQueues>) =>
    gt`${plural({ messages: queues.messages }, { one: part`${{ messages: queues.messages }} message waits`, other: part`${{ messages: queues.messages }} messages wait` })} in ${plural({ threads: queues.threadIds.size }, { one: part`${{ threads: queues.threadIds.size }} thread`, other: part`${{ threads: queues.threadIds.size }} threads` })}, oldest ${{ wait: formatWait(queues.oldestMs) }}`;
  const warnings = [
    alerts.updateHoldMs === null
      ? null
      : gt`An update is waiting to go in: tasks start again in ${{ wait: formatWait(alerts.updateHoldMs) }} at the latest`,
    questions === null
      ? null
      : gt`${plural({ count: questions.threadIds.size }, { one: part`${{ count: questions.threadIds.size }} thread waits`, other: part`${{ count: questions.threadIds.size }} threads wait` })} for your answer, the longest for ${{ wait: formatWait(questions.longestMs) }}`,
    quietRuns === null
      ? null
      : gt`${plural({ count: quietRuns.threadIds.size }, { one: part`${{ count: quietRuns.threadIds.size }} running turn`, other: part`${{ count: quietRuns.threadIds.size }} running turns` })} without a sign of life for ${{ wait: formatWait(quietRuns.longestMs) }}`,
    waitingQueues === null || !waitingQueues.stale ? null : queuesLine(waitingQueues),
  ].filter((line) => line !== null);
  const notes = [
    waitingQueues === null || waitingQueues.stale ? null : queuesLine(waitingQueues),
    heavyContexts === null
      ? null
      : gt`${plural({ count: heavyContexts.threadIds.size }, { one: part`${{ count: heavyContexts.threadIds.size }} thread carries`, other: part`${{ count: heavyContexts.threadIds.size }} threads carry` })} over ${{ limit: formatTokens(HEAVY_CONTEXT_TOKENS) }} context, the largest ${{ largest: formatTokens(heavyContexts.largestTokens) }}: compact or start a new thread`,
  ].filter((line) => line !== null);
  const queuesPaused = settings?.threadQueuesPaused === true;
  if (warnings.length === 0 && notes.length === 0 && !queuesPaused && automations === null) {
    return null;
  }
  return (
    <View className="mx-3 mb-2 gap-1 rounded-xl border border-border bg-screen p-3">
      {warnings.map((line) => (
        <Text key={line} className="text-sm font-medium text-warning-foreground">
          {line}
        </Text>
      ))}
      {notes.map((line) => (
        <Text key={line} className="text-sm text-foreground-muted">
          {line}
        </Text>
      ))}
      {automations === null ? null : (
        <Pressable
          accessibilityRole="button"
          onPress={() => openSettings(navigation, "SettingsScheduledTasks")}
          className="active:opacity-70"
        >
          <Text className="text-sm text-foreground-muted">{automations}</Text>
        </Pressable>
      )}
      {queuesPaused ? (
        <View className="flex-row items-center justify-between gap-2">
          <Text className="text-sm text-foreground-muted">{gt`Queues are paused`}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={() =>
              void updateSettings({
                environmentId,
                input: { patch: { threadQueuesPaused: false } },
              })
            }
            className="rounded-lg bg-subtle px-3 py-1.5 active:opacity-70"
          >
            <Text className="text-sm text-foreground">{gt`Resume queues`}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
