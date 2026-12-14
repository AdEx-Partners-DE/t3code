import { latestProviderTurnForAttempt, type OrchestrationV2Run } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type { ProjectionRuntimeRecoveryState } from "./ProjectionStore.ts";

// Kept apart from RestartContinuation.ts: the Orchestrator reads it, and that module imports ThreadManagementService.
export function restartContinuationBlockReason(
  projection: Pick<
    ProjectionRuntimeRecoveryState,
    "thread" | "runtimeRequests" | "providerTurns" | "turnItems"
  >,
  source: OrchestrationV2Run,
  now: DateTime.Utc,
  settled: boolean,
) {
  const { thread } = projection;
  // An elapsed snooze no longer holds the thread. The early wakes the settlement
  // service counts (a run that completed or failed after the snooze) cannot
  // apply here: the source is the latest run and it was cut, not finished.
  if (thread.archivedAt !== null) return "archived";
  if (thread.deletedAt !== null) return "deleted";
  if (thread.settledOverride === "settled") return "settled";
  if (thread.snoozedUntil != null && DateTime.isGreaterThan(thread.snoozedUntil, now))
    return "snoozed";
  const turn = latestProviderTurnForAttempt(projection.providerTurns, source.activeAttemptId);
  if (
    !settled &&
    turn !== undefined &&
    (turn.status === "completed" || turn.status === "failed" || turn.status === "interrupted")
  )
    return "provider-turn-ended";
  const waitingRequest = projection.runtimeRequests.some(
    (request) =>
      // Tool calls and auth refreshes do not wait on a person, and a
      // message-capable question stays answerable after the restart.
      request.kind !== "dynamic_tool_call" &&
      request.kind !== "auth_refresh" &&
      request.responseCapability.type !== "message" &&
      (request.status === "pending" ||
        // Recovery closes live callbacks; it does not answer their question.
        ((request.status === "expired" || request.status === "cancelled") &&
          request.responseCapability.type === "not_resumable" &&
          source.activeAttemptId !== null &&
          projection.providerTurns.some(
            (turn) =>
              turn.id === request.providerTurnId && turn.runAttemptId === source.activeAttemptId,
          ))),
  );
  if (waitingRequest) return "runtime-request";
  const waitingSecret = projection.turnItems.some(
    (item) =>
      item.type === "secret_request" &&
      item.runId === source.id &&
      (item.secretStatus === "pending" ||
        (item.secretStatus === "cancelled" &&
          item.completedAt !== null &&
          source.completedAt !== null &&
          DateTime.Order(item.completedAt, source.completedAt) === 0)),
  );
  if (waitingSecret) return "secret-request";
}

export function restartContinuationBlocked(
  ...args: Parameters<typeof restartContinuationBlockReason>
) {
  return restartContinuationBlockReason(...args) !== undefined;
}
