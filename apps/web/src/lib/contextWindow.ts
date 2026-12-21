import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2ProviderTurnTokenUsage,
  OrchestrationV2RunAttempt,
} from "@t3tools/contracts";

const formats = new Map<string, Intl.NumberFormat>();

function formatNumber(value: number, locale: string | undefined): string {
  const key = locale ?? "";
  let format = formats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false });
    formats.set(key, format);
  }
  return format.format(value);
}

// Callers pass `useFormattingLocale()` so the React Compiler re-formats on a language switch.
export function formatContextWindowTokens(
  value: number | null,
  locale: string | undefined,
): string {
  if (value === null || !Number.isFinite(value)) {
    return formatNumber(0, locale);
  }
  if (value < 1_000) {
    return formatNumber(Math.round(value), locale);
  }
  if (value < 10_000) {
    return `${formatNumber(Math.round(value / 100) / 10, locale)}k`;
  }
  if (value < 999_500) {
    return `${formatNumber(Math.round(value / 1_000), locale)}k`;
  }
  return `${formatNumber(Math.round(value / 100_000) / 10, locale)}m`;
}

/** How full the context was when a run ended. */
export interface RunContextUsage {
  readonly usedTokens: number;
  readonly maxTokens: number | null;
}

/**
 * For each run, the context usage its last finished provider turn reported:
 * what the agent knew at the end of that turn. Turns still under way are left
 * out, so the result holds still while a turn streams.
 */
export function contextUsageByRun(
  attempts: ReadonlyArray<Pick<OrchestrationV2RunAttempt, "id" | "runId">>,
  turns: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "runAttemptId" | "status" | "tokenUsage">>,
): ReadonlyMap<string, RunContextUsage> {
  const runOfAttempt = new Map(attempts.map((attempt) => [attempt.id as string, attempt.runId]));
  const newest = new Map<string, OrchestrationV2ProviderTurnTokenUsage>();
  for (const turn of turns) {
    if (turn.tokenUsage === undefined || turn.runAttemptId === null) continue;
    if (turn.status === "pending" || turn.status === "running") continue;
    const runId = runOfAttempt.get(turn.runAttemptId);
    if (runId === undefined) continue;
    const known = newest.get(runId);
    if (
      known === undefined ||
      Date.parse(turn.tokenUsage.updatedAt) >= Date.parse(known.updatedAt)
    ) {
      newest.set(runId, turn.tokenUsage);
    }
  }
  return new Map(
    [...newest].map(([runId, usage]) => [
      runId,
      { usedTokens: usage.usedTokens, maxTokens: usage.maxTokens ?? null },
    ]),
  );
}

/** "Context 412k of 1m (41%)", or without the share when the limit is unknown. */
export function formatRunContextUsage(usage: RunContextUsage, locale?: string): string {
  const used = formatContextWindowTokens(usage.usedTokens, locale);
  if (usage.maxTokens === null || usage.maxTokens <= 0) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- fork-only turn telemetry label
    return `Context ${used}`;
  }
  const share = Math.round((usage.usedTokens / usage.maxTokens) * 100);
  // oxlint-disable-next-line t3code/no-untranslated-copy -- fork-only turn telemetry label
  return `Context ${used} of ${formatContextWindowTokens(usage.maxTokens, locale)} (${share}%)`;
}
