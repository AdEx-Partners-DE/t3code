import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { CalendarClockIcon, PencilIcon, PlayIcon, Settings2Icon } from "lucide-react";
import { useState } from "react";
import { textDirection } from "~/textDirection";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScheduledTask,
  type ThreadId,
  reportedScheduledRunStatus,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  formatAutomationsSummary,
  relatedThreadAutomations,
  summarizeAutomations,
  type ThreadAutomationReason,
} from "@t3tools/client-runtime/state/thread-automations";

import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { isTaskHeldByPause } from "@t3tools/contracts";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

import { readEnvironmentScope } from "../../state/session";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
} from "./threadDetailsPanelStyles";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const STATUS_DOT_CLASS: Record<ReturnType<typeof reportedScheduledRunStatus>, string> = {
  never: "bg-muted-foreground/40",
  running: "bg-sky-500",
  queued: "bg-amber-500",
  succeeded: "bg-emerald-500",
  failed: "bg-destructive",
};

/** Green says a task is alive, so one that will not start reads neutral. A failure still shows. */
function statusDotClass(task: ScheduledTask, held: boolean): string {
  const reported = reportedScheduledRunStatus(task);
  const asleep = (held || !task.enabled) && reported === "succeeded";
  return STATUS_DOT_CLASS[asleep ? "never" : reported];
}

function taskScheduleLine(
  task: ScheduledTask,
  timestampFormat: TimestampFormat,
  timeZone: string | undefined,
  held: boolean,
  nowMs: number,
  resolve: MessageResolver,
) {
  return (
    <>
      {scheduleLabel(task.schedule, timestampFormat, timeZone, task.nextRunAt, resolve)}
      {task.blockedByPolicy !== undefined ? (
        ` · ${task.blockedByPolicy}`
      ) : !task.enabled ? (
        <>
          {" · "}
          <T context="automation state">off</T>
        </>
      ) : held ? (
        task.nextRunAt !== null && Date.parse(task.nextRunAt) <= nowMs ? (
          <>
            {" · "}
            <T>
              paused with all tasks, due since <ScheduledRelativeLabel value={task.nextRunAt} />
            </T>
          </>
        ) : (
          <>
            {" · "}
            <T>paused with all tasks</T>
          </>
        )
      ) : task.nextRunAt !== null ? (
        <>
          {" · "}
          <T>
            next <ScheduledRelativeLabel value={task.nextRunAt} />
          </T>
        </>
      ) : (
        ""
      )}
    </>
  );
}

const RELATED_REASON_LABEL: Record<ThreadAutomationReason, string> = {
  "covers-open-threads": msg("Sends to all open threads"),
  "waits-for-thread": msg("Starts when this thread finishes"),
  running: msg("Running in its own thread"),
};

/**
 * Thread details section for the scheduled tasks bound to, sending to, or waiting on this thread,
 * plus any running elsewhere and a summary of how many are on and which starts next. Fed by the
 * live scheduled-task subscription. Renders nothing when no task is on and none concerns it.
 */
export function ThreadAutomationsPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const canOperate = useAtomValue(
    serverEnvironment.runScheduledTaskNow.permissionAtom(props.environmentId),
  );
  const tasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId: props.environmentId, input: {} }),
    useMessages(),
  );
  const setTaskEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "thread automation toggle",
  });
  const runTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "thread automation run now",
  });
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const navigate = useNavigate();
  const gt = useGT();
  const m = useMessages();
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  // The environment-wide pause holds every task, whatever its own switch says.
  const allTasksPaused = useEnvironmentSettings(
    props.environmentId,
    (settings) => settings.scheduledTasksPaused,
  );
  const pauseExemptIds = useEnvironmentSettings(
    props.environmentId,
    (settings) => settings.scheduledTasksPauseExemptIds,
  );
  const isHeld = (task: ScheduledTask) =>
    task.enabled && isTaskHeldByPause(task.id, allTasksPaused, pauseExemptIds);

  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  const thread = useThreadShell(threadRef);
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);

  const tasks = tasksQuery.data?.tasks ?? [];
  const boundTasks = tasks.filter(
    (task) => task.threadId === props.threadId && task.archivedAt === undefined,
  );
  const relatedTasks = relatedThreadAutomations({ tasks, threadId: props.threadId, thread });
  const summary = formatAutomationsSummary(
    summarizeAutomations({ tasks, paused: allTasksPaused, exemptIds: pauseExemptIds }),
    nowMs,
  );
  // A load error must not look like "no automations" — this thread may have
  // tasks whose controls would silently vanish. Only hide the section when we
  // positively know nothing is on and nothing concerns this thread.
  if (
    tasksQuery.error === null &&
    boundTasks.length === 0 &&
    relatedTasks.length === 0 &&
    summary === null
  ) {
    return null;
  }

  const openTask = (task: ScheduledTask) => {
    if (task.threadId === null) {
      void navigate({
        to: "/settings/scheduled-tasks",
        search: { environmentId: props.environmentId, taskId: task.id },
      });
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(props.environmentId, task.threadId)),
    });
  };

  const reportFailure = (title: string, error: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: thrownErrorMessage(error, m) ?? String(error),
      }),
    );
  };

  const toggleEnabled = async (task: ScheduledTask, enabled: boolean) => {
    if (
      busyTaskId !== null ||
      !readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    setBusyTaskId(task.id);
    const result = await setTaskEnabled({
      environmentId: props.environmentId,
      input: { id: task.id, enabled },
    });
    setBusyTaskId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(gt`Could not update automation`, squashAtomCommandFailure(result));
    }
  };

  const runNow = async (task: ScheduledTask) => {
    if (
      busyTaskId !== null ||
      !readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    setBusyTaskId(task.id);
    const result = await runTaskNow({
      environmentId: props.environmentId,
      input: { id: task.id },
    });
    setBusyTaskId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(gt`Could not run automation`, squashAtomCommandFailure(result));
    }
  };

  return (
    <ThreadDetailsSection
      headingId="thread-details-automations-heading"
      title={gt`Automations`}
      data-thread-automations-panel
      actions={
        <SharedTooltipTrigger
          render={
            <ThreadDetailsControl
              size="icon-xs"
              variant="ghost"
              part="icon"
              aria-label={gt`Manage scheduled tasks`}
              onClick={() =>
                void navigate({
                  to: "/settings/scheduled-tasks",
                  search: { environmentId: props.environmentId },
                })
              }
            >
              <Settings2Icon className="size-3.5" />
            </ThreadDetailsControl>
          }
          label={
            <>
              <T>Manage scheduled tasks</T>
            </>
          }
        />
      }
    >
      {boundTasks.some(isHeld) ? (
        <div
          className={cn(
            "flex items-center justify-between gap-2 py-1 text-2xs text-warning-foreground",
            THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
          )}
          data-testid="thread-automations-paused"
        >
          <span>
            <T>Paused by "Pause all tasks". Switch a task on to resume just that one.</T>
          </span>
        </div>
      ) : null}

      <ul className="m-0 max-h-[13.5rem] list-none overflow-y-auto p-0">
        {boundTasks.map((task) => (
          <li
            key={task.id}
            className={cn(
              "group flex items-center rounded-lg py-1.5",
              THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
            )}
          >
            <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
              <CalendarClockIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
              <span
                className={cn(
                  "absolute -right-1 -top-1 size-1.5 rounded-full",
                  statusDotClass(task, isHeld(task)),
                )}
                aria-hidden
              />
            </span>
            <SharedTooltipTrigger
              render={<div className="min-w-0 flex-1" />}
              label={
                <>
                  <p className="font-medium" dir={textDirection(task.title)}>
                    {task.title}
                  </p>
                  <p className="text-muted-foreground">
                    {taskScheduleLine(
                      task,
                      timestampFormat,
                      tasksQuery.data?.timeZone,
                      isHeld(task),
                      nowMs,
                      m,
                    )}
                  </p>
                </>
              }
              side="left"
            >
              <span
                className="block truncate text-sm font-medium text-foreground/80"
                dir={textDirection(task.title)}
              >
                {task.title}
              </span>
              <p className="truncate text-2xs text-muted-foreground">
                {taskScheduleLine(
                  task,
                  timestampFormat,
                  tasksQuery.data?.timeZone,
                  isHeld(task),
                  nowMs,
                  m,
                )}
              </p>
            </SharedTooltipTrigger>
            <SharedTooltipTrigger
              render={
                <ThreadDetailsControl
                  size="icon-xs"
                  variant="ghost"
                  part="icon"
                  aria-label={gt`Edit ${{ title: task.title }}`}
                  onClick={() =>
                    void navigate({
                      to: "/settings/scheduled-tasks",
                      search: { environmentId: props.environmentId, taskId: task.id },
                    })
                  }
                >
                  <PencilIcon className="size-3.5" />
                </ThreadDetailsControl>
              }
              label={
                <>
                  <T>Edit automation</T>
                </>
              }
            />
            {/* Webhook tasks need a request from their URL. */}
            {task.schedule.type === "webhook" ? null : (
              <SharedTooltipTrigger
                render={
                  <ThreadDetailsControl
                    size="icon-xs"
                    variant="ghost"
                    part="icon"
                    aria-label={gt`Run ${{ title: task.title }} now`}
                    disabled={
                      !canOperate || busyTaskId !== null || task.lastRunStatus === "running"
                    }
                    onClick={() => void runNow(task)}
                  >
                    <PlayIcon className="size-3.5" />
                  </ThreadDetailsControl>
                }
                label={
                  <>
                    <T>Run now</T>
                  </>
                }
              />
            )}
            <Switch
              // The switch shows what the scheduler does: a task held by
              // "Pause all tasks" reads off, and switching it on resumes it.
              checked={task.enabled && !isHeld(task)}
              disabled={!canOperate || busyTaskId !== null}
              aria-label={
                task.enabled && !isHeld(task)
                  ? gt`Turn off ${{ title: task.title }}`
                  : gt`Turn on ${{ title: task.title }}`
              }
              onCheckedChange={(enabled) => void toggleEnabled(task, enabled)}
            />
          </li>
        ))}
        {relatedTasks.map(({ task, reason }) => (
          <li key={task.id}>
            <button
              type="button"
              data-testid="thread-automations-related"
              onClick={() => openTask(task)}
              className={cn(
                "flex w-full cursor-pointer items-center rounded-lg py-1.5 text-left hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
                THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
              )}
            >
              <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
                <CalendarClockIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span
                  className={cn(
                    "absolute -right-1 -top-1 size-1.5 rounded-full",
                    statusDotClass(task, isHeld(task)),
                  )}
                  aria-hidden
                />
              </span>
              <div className="min-w-0 flex-1">
                <span className="block truncate text-sm text-foreground/80">{task.title}</span>
                <p className="truncate text-2xs text-muted-foreground">
                  {m(RELATED_REASON_LABEL[reason])}
                  {reason !== "running" && task.lastRunStatus === "running"
                    ? ` · ${gt`running now`}`
                    : ""}
                  {reason !== "running" && isHeld(task) ? ` · ${gt`paused with all tasks`}` : ""}
                </p>
              </div>
            </button>
          </li>
        ))}
      </ul>

      {summary !== null ? (
        <button
          type="button"
          data-testid="thread-automations-summary"
          onClick={() =>
            void navigate({
              to: "/settings/scheduled-tasks",
              search: { environmentId: props.environmentId },
            })
          }
          className={cn(
            "block w-full cursor-pointer truncate py-1 text-left text-2xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
            THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
          )}
        >
          {summary}
        </button>
      ) : null}

      {/* Kept last: the details card treats a section whose last child is empty as empty. */}
      {tasksQuery.error !== null ? (
        <p className="px-2.5 py-1.5 text-2xs text-destructive">
          <T>
            Could not load automations: <Var>{tasksQuery.error}</Var>
          </T>
        </p>
      ) : null}
    </ThreadDetailsSection>
  );
}
