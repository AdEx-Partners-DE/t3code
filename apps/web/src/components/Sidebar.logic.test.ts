import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  isThreadWorking as isSidebarThreadWorking,
  sortInboxThreadsByReturn,
} from "@t3tools/client-runtime/state/thread-inbox";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { AsyncResult } from "effect/reactivity";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
  shouldRecedeThreadListRow,
  shouldRecedeThreadListRow as shouldRecedeSidebarThread,
} from "@t3tools/client-runtime/state/thread-status";
import { deriveActiveWorkStartedAt } from "../session-logic";
import { resolveSidebarRouteReveal } from "./sidebar/routeReveal";
import {
  orderItemsByPreferredIds,
  resolveWindowTitleThreadStatus,
  resolveWorkingStartedAt,
  shouldCreateNewThreadInCurrentProject,
  resolveScopedNewThreadProjectRef,
  deleteSelectedThreadEntries,
  getFallbackThreadIdAfterDelete,
  pinOrderKeyBetween,
  resolveSidebarSweepKeys,
  countWaitingThreads,
  filterOpenThreads,
  summariseOpenThreads,
  orderInboxThreads,
  threadsWaitingOnAnswer,
  resolveNextWaitingThread,
  resolveSidebarRowStatus,
  resolveSidebarThreadStatus,
  resolveThreadStatusPill,
  resolveSidebarDropTarget,
  sidebarMarkerId,
  planSidebarGroupMove,
  planSidebarThreadDrop,
  applySidebarThreadDrop,
  resolveSidebarReorderableThreadKeys,
  sortPinnedThreadsForSidebar,
  shouldNavigateAfterThreadPark,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
  resolveSidebarDropVerb,
  groupSidebarThreadsByProject,
  waitStripeTier,
  threadGroupDestinations,
  withoutRemovedCheckout,
} from "./Sidebar.logic";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  activeThreadSortKey,
  sortActiveThreadsByOrderKey,
  sortPinnedThreadsByOrderKey,
} from "@t3tools/client-runtime/state/thread-sort";
import {
  adjacentGroupMembers,
  placePinnedGroups,
} from "@t3tools/client-runtime/state/thread-groups";
import {
  EnvironmentId,
  OrchestrationV2RunStatus,
  ProjectId,
  ProviderInstanceId,
  type PullRequestState,
  RunId,
  ThreadId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";

import { DEFAULT_INTERACTION_MODE, DEFAULT_RUNTIME_MODE, type Thread } from "../types";
import { makeThreadFixture, type ThreadFixtureOverrides } from "../test-fixtures";

const localEnvironmentId = EnvironmentId.make("environment-local");

describe("deleteSelectedThreadEntries", () => {
  const entries = [{ threadKey: "one" }, { threadKey: "two" }, { threadKey: "three" }] as const;
  const success = AsyncResult.success(undefined);

  it("waits for each delete and excludes only earlier successes from worktree checks", async () => {
    let resolveDelete!: (result: typeof success) => void;
    const pendingDelete = new Promise<typeof success>((resolve) => {
      resolveDelete = resolve;
    });
    const worktreeChecks: { threadKey: string; deletedThreadKeys: string[] }[] = [];
    const deletion = deleteSelectedThreadEntries({
      entries,
      delete: async ({ threadKey }, deletedThreadKeys) => {
        worktreeChecks.push({ threadKey, deletedThreadKeys: [...deletedThreadKeys] });
        return threadKey === "one" ? pendingDelete : success;
      },
    });

    expect(worktreeChecks).toEqual([{ threadKey: "one", deletedThreadKeys: [] }]);
    resolveDelete(success);
    const outcome = await deletion;

    expect(worktreeChecks).toEqual([
      { threadKey: "one", deletedThreadKeys: [] },
      { threadKey: "two", deletedThreadKeys: ["one"] },
      { threadKey: "three", deletedThreadKeys: ["one", "two"] },
    ]);
    expect(outcome).toEqual({
      deletedThreadKeys: new Set(["one", "two", "three"]),
      firstFailure: null,
    });
  });
});

function makeLatestRun(overrides?: {
  completedAt?: string | null;
  startedAt?: string | null;
}): NonNullable<Thread["latestRun"]> {
  return {
    runId: "turn-1" as never,
    status: "completed",
    assistantMessageId: null,
    requestedAt: "2026-03-09T10:00:00.000Z",
    startedAt:
      overrides?.startedAt !== undefined ? overrides.startedAt : "2026-03-09T10:00:00.000Z",
    completedAt:
      overrides?.completedAt !== undefined ? overrides.completedAt : "2026-03-09T10:05:00.000Z",
  };
}

describe("withoutRemovedCheckout", () => {
  const worktree = { branch: "t3/task", worktreePath: "/worktrees/task" };
  const removed = { branch: null, worktreePath: null };

  it.each([
    { why: "a live checkout", thread: worktree, isRepo: true, project: null, to: worktree },
    { why: "a removed worktree", thread: worktree, isRepo: false, project: null, to: removed },
  ])("$why", ({ thread, isRepo, project, to }) => {
    expect(withoutRemovedCheckout(thread, { isRepo }, project)).toEqual(to);
  });
});

describe("orderItemsByPreferredIds", () => {
  it("resolves legacy preference aliases without materializing project state", () => {
    const ordered = orderItemsByPreferredIds({
      items: [
        { id: "physical-a", cwd: "/work/a" },
        { id: "physical-b", cwd: "/work/b" },
        { id: "physical-c", cwd: "/work/c" },
      ],
      preferredIds: ["legacy:/work/c", "legacy:/work/a"],
      getId: (project) => project.id,
      getPreferenceIds: (project) => [project.id, `legacy:${project.cwd}`],
    });

    expect(ordered.map((project) => project.id)).toEqual([
      "physical-c",
      "physical-a",
      "physical-b",
    ]);
  });
});

describe("orderInboxThreads", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };
  const thread = (
    id: string,
    projectId: string,
    overrides: {
      approvalSince?: string;
      questionSince?: string;
      working?: boolean;
      unread?: boolean;
    } = {},
  ) => ({
    id,
    environmentId: EnvironmentId.make("env"),
    projectId: ProjectId.make(projectId),
    hasPendingApprovals: overrides.approvalSince !== undefined,
    hasPendingUserInput: overrides.questionSince !== undefined,
    pendingRequestSince: overrides.approvalSince ?? overrides.questionSince ?? null,
    runtime: overrides.working ? runtime : null,
    latestRun: makeLatestRun(),
    // makeLatestRun completes at 10:05; a visit before that leaves it unread.
    lastVisitedAt: overrides.unread ? "2026-03-09T10:00:00.000Z" : "2026-03-09T11:00:00.000Z",
  });
  const threads = [
    thread("working-a", "alpha", { working: true }),
    thread("read-b", "beta"),
    thread("question-a", "alpha", { questionSince: "2026-03-09T10:30:00.000Z" }),
    thread("unread-a", "alpha", { unread: true }),
    thread("approval-b", "beta", { approvalSince: "2026-03-09T10:10:00.000Z" }),
  ];
  const link = (
    state: PullRequestState | null,
    source: ThreadPullRequestLink["source"] = "agent",
  ): ThreadPullRequestLink => ({
    host: "github.com",
    repository: "org/repo",
    number: 1,
    url: "https://github.com/org/repo/pull/1",
    source,
    linkedAt: runtime.updatedAt,
    stack: null,
    snapshot: state && {
      state,
      title: "Change",
      headBranch: "feature",
      baseBranch: "main",
      isDraft: false,
      syncedAt: runtime.updatedAt,
      updatedAt: null,
    },
  });
  const ids = (
    order: "manual" | "status" | "project",
    priorities: Record<string, "high" | "low"> = {},
  ) => orderInboxThreads(threads, order, priorities).map((entry) => entry.id);

  it("keeps the incoming order when manual", () => {
    expect(ids("manual")).toEqual(["working-a", "read-b", "question-a", "unread-a", "approval-b"]);
  });

  it("puts blocked threads first by how long they have waited, then unread, read, and running work", () => {
    expect(ids("status")).toEqual(["approval-b", "question-a", "unread-a", "read-b", "working-a"]);
  });

  it("lets a project's priority decide inside a tier, never across tiers", () => {
    expect(ids("status", { "env:alpha": "high" })).toEqual([
      "question-a",
      "approval-b",
      "unread-a",
      "read-b",
      "working-a",
    ]);
    expect(ids("status", { "env:beta": "low" })[0]).toBe("question-a");
  });

  it("puts an open pull request first inside a tier, then the longest wait", () => {
    const unread = (id: string, completedAt: string, openPullRequest = false) => ({
      ...thread(id, "alpha", { unread: true }),
      latestRun: makeLatestRun({ completedAt }),
      lastVisitedAt: "2026-03-09T09:00:00.000Z",
      ...(openPullRequest ? { pullRequests: [link("open")] } : {}),
    });
    const list = [
      unread("recent", "2026-03-09T10:40:00.000Z"),
      unread("oldest", "2026-03-09T10:05:00.000Z"),
      unread("with-pr", "2026-03-09T10:50:00.000Z", true),
    ];
    expect(orderInboxThreads(list, "status").map((entry) => entry.id)).toEqual([
      "with-pr",
      "oldest",
      "recent",
    ]);
  });

  it("picks the thread that waits longest, skips the open one, and stops at read work", () => {
    const next = (currentId: string | null, list = threads) =>
      resolveNextWaitingThread(list, {}, (entry) => entry.id === currentId)?.id ?? null;
    expect(next(null)).toBe("approval-b");
    expect(next("approval-b")).toBe("question-a");
    expect(next("question-a")).toBe("approval-b");
    expect(next(null, [threads[0]!, threads[1]!])).toBeNull();
    expect(next("unread-a", [threads[1]!, threads[3]!])).toBeNull();
  });

  it("counts what waits by reason and opens the first thread of one reason", () => {
    expect(countWaitingThreads(threads)).toEqual([
      { kind: "blocked", count: 2 },
      { kind: "unread", count: 1 },
    ]);
    expect(countWaitingThreads([threads[0]!, threads[1]!])).toEqual([]);
    const next = (kind: "blocked" | "failed" | "unread", currentId: string | null = null) =>
      resolveNextWaitingThread(threads, {}, (entry) => entry.id === currentId, kind)?.id ?? null;
    expect(next("unread")).toBe("unread-a");
    expect(next("blocked", "approval-b")).toBe("question-a");
    expect(next("failed")).toBeNull();
  });

  it("narrows the list to one cockpit group and keeps the order", () => {
    const only = (filter: "working" | "needYou" | "idle" | null) =>
      filterOpenThreads(threads, filter).map((entry) => entry.id);
    expect(only("working")).toEqual(["working-a"]);
    expect(only("needYou")).toEqual(["question-a", "unread-a", "approval-b"]);
    expect(only("idle")).toEqual(["read-b"]);
    expect(only(null)).toHaveLength(threads.length);
    // The three groups are the cockpit's counts.
    const summary = summariseOpenThreads(threads);
    expect([summary.working + summary.waiting, summary.needYou, summary.idle]).toEqual([1, 3, 1]);
  });

  it("keeps each project together, high-priority projects first", () => {
    expect(ids("project")).toEqual(["working-a", "question-a", "unread-a", "read-b", "approval-b"]);
    expect(ids("project", { "env:beta": "high" })).toEqual([
      "read-b",
      "approval-b",
      "working-a",
      "question-a",
      "unread-a",
    ]);
  });

  it("ranks only blocked threads and reads their sort keys at most once per match", () => {
    let statusReads = 0;
    let pullRequestReads = 0;
    const list = Array.from({ length: 64 }, (_, i) => ({
      ...thread(String(i), "alpha"),
      get hasPendingApprovals() {
        statusReads++;
        return i % 8 === 0;
      },
      get pullRequests() {
        pullRequestReads++;
        return [];
      },
    }));

    const pending = threadsWaitingOnAnswer(list, {});
    expect(statusReads).toBeLessThanOrEqual(list.length + pending.length);
    expect(pullRequestReads).toBeLessThanOrEqual(pending.length);
    expect(pending.map((t) => t.id)).toEqual(["0", "8", "16", "24", "32", "40", "48", "56"]);
  });

  it("matches the stable sort-then-filter order by reference across mixed inboxes", () => {
    type Entry = Parameters<typeof orderInboxThreads>[0][number];
    const priorities = { "env:alpha": "high", "env:beta": "low" } as const;
    const key = (t: Entry) => `${t.environmentId}:${t.projectId}`;
    const rank = (project: string) =>
      project === "env:alpha" ? 0 : project === "env:beta" ? 2 : 1;
    const tier = (t: Entry) => {
      const status = resolveSidebarThreadStatus(t);
      if (status === "ready") return hasUnseenCompletion(t) ? 3 : 4;
      return {
        approval: 0,
        input: 0,
        request: 0,
        failed: 1,
        limited: 2,
        waiting: 5,
        preparing: 6,
        working: 6,
        connecting: 7,
        reconnecting: 7,
        offline: 7,
      }[status];
    };
    const open = (t: Entry) =>
      Number(
        t.pullRequests?.some(
          (pr) => pr.source !== "stack-dismissed" && pr.snapshot?.state === "open",
        ) ?? false,
      );
    const since = (t: Entry) => {
      const level = tier(t);
      const date =
        level === 0 ? t.pendingRequestSince : level <= 3 ? t.latestRun?.completedAt : null;
      const ms = Date.parse(date ?? "");
      return Number.isNaN(ms) ? Number.MAX_SAFE_INTEGER : ms;
    };
    const compare = (a: Entry, b: Entry) =>
      tier(a) - tier(b) || rank(key(a)) - rank(key(b)) || open(b) - open(a) || since(a) - since(b);

    const variants: Partial<Entry>[] = [
      ...OrchestrationV2RunStatus.literals.map((status) => ({ runtime: { ...runtime, status } })),
      { runtime: { ...runtime, status: "idle" } },
      { runtime: { ...runtime, status: "failed", lastErrorClass: "usage_limit" } },
      { runtime: { ...runtime, status: "queued", activeRunId: RunId.make("active") } },
      { runtime, blockedOnThreadWait: true },
      { runtime, connectionPhase: "connecting" },
      { runtime, connectionPhase: "reconnecting" },
      { runtime, connectionPhase: "offline" },
      { remoteWorking: true },
      { hasPendingApprovals: true },
      { hasPendingUserInput: true },
      { pendingSubagentRequest: "approval" },
      { pendingSubagentRequest: "user_input" },
      { pendingGuestMessageCount: 1 },
      {},
    ];
    const clocks = [
      null,
      "",
      "invalid",
      "1969-12-31T23:59:59Z",
      "1970-01-01T00:00:00Z",
      runtime.updatedAt,
    ];
    const links = [
      [],
      [link(null)],
      [link("open")],
      [link("closed")],
      [link("merged", "created")],
      [link("open", "stack-dismissed")],
      [link("closed", "stack"), link("open", "manual")],
    ];
    let seed = 0x10f024;
    const pick = <T>(values: readonly T[]) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return values[Math.floor((seed / 2 ** 32) * values.length)]!;
    };
    for (let trial = 0; trial < 130; trial++) {
      const list = Object.freeze(
        Array.from({ length: trial % 48 }, (_, index): Entry => {
          const variant = pick(variants);
          return Object.freeze({
            ...thread(String(index), pick(["alpha", "beta", "gamma"])),
            ...variant,
            environmentId: EnvironmentId.make(pick(["env", "other"])),
            hasPendingApprovals: trial % 7 === 0 || variant.hasPendingApprovals === true,
            pendingRequestSince: pick(clocks),
            lastVisitedAt: pick(clocks),
            latestRun:
              index % 8 === 0
                ? null
                : {
                    ...makeLatestRun({ completedAt: pick(clocks) }),
                    status: pick(OrchestrationV2RunStatus.literals),
                  },
            pullRequests: pick(links),
          });
        }),
      );
      const sorted = [...list].sort(compare);
      const grouped = [...new Set(list.map(key))]
        .sort((a, b) => rank(a) - rank(b))
        .flatMap((project) => list.filter((t) => key(t) === project));
      const check = (actual: readonly Entry[], expected: readonly Entry[]) => {
        expect(actual, `trial ${trial}`).toHaveLength(expected.length);
        expected.forEach((entry, i) => expect(actual[i], `trial ${trial}, index ${i}`).toBe(entry));
      };
      expect(orderInboxThreads(list, "manual", priorities)).toBe(list);
      check(orderInboxThreads(list, "project", priorities), grouped);
      check(orderInboxThreads(list, "status", priorities), sorted);
      check(
        threadsWaitingOnAnswer(list, priorities),
        sorted.filter((t) => tier(t) === 0),
      );
    }
  });
});

describe("resolveSidebarThreadStatus", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };

  const idle = { hasPendingApprovals: false, hasPendingUserInput: false, runtime: null };

  it("does not call a thread working whose queue only waits behind a hold or a pause", () => {
    const heldQueue = { ...runtime, status: "queued" as const, activeRunId: null };
    expect(resolveSidebarThreadStatus({ ...idle, runtime: heldQueue })).toBe("ready");
    // A queued message behind a run under way is still work in flight.
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        runtime: { ...heldQueue, activeRunId: RunId.make("run:active") },
      }),
    ).toBe("working");
  });

  it("prioritizes awaiting input over a running runtime, below approval", () => {
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        hasPendingUserInput: true,
        runtime,
        blockedOnThreadWait: true,
      }),
    ).toBe("input");
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        hasPendingApprovals: true,
        hasPendingUserInput: true,
        blockedOnThreadWait: true,
        runtime,
      }),
    ).toBe("approval");
  });

  it("shows a waiting guest message as a Request, below the agent's own requests", () => {
    expect(resolveSidebarThreadStatus({ ...idle, pendingGuestMessageCount: 1, runtime })).toBe(
      "request",
    );
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        hasPendingUserInput: true,
        pendingGuestMessageCount: 1,
      }),
    ).toBe("input");
  });

  it("keeps usage-limit stops Limited and visible until the thread recovers", () => {
    const limited = {
      ...runtime,
      status: "failed" as const,
      lastError: "Plan limit reached",
      lastErrorClass: "usage_limit" as const,
    };
    expect(resolveSidebarThreadStatus({ ...idle, runtime: limited })).toBe("limited");
    expect(
      resolveSidebarThreadStatus({ ...idle, runtime: { ...limited, status: "running" } }),
    ).toBe("working");
    expect(
      resolveSidebarThreadStatus({ ...idle, runtime: { ...limited, status: "completed" } }),
    ).toBe("ready");
    expect(
      shouldRecedeSidebarThread({
        status: "limited",
        isUnread: false,
        isWoke: false,
        isActive: false,
        isSelected: false,
      }),
    ).toBe(false);
  });

  it("reports worktree setup as preparing, and failed only while the latest run failed", () => {
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        runtime: { ...runtime, status: "preparing" as const },
      }),
    ).toBe("preparing");
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe("failed");
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        runtime: { ...runtime, status: "completed" as const, lastError: "persisted" },
      }),
    ).toBe("ready");
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        runtime: { ...runtime, status: "idle" as const, lastError: "persisted" },
      }),
    ).toBe("waiting");
  });

  it("titles the window with live work and requests only", () => {
    const cases = [
      [{ ...idle, hasPendingApprovals: true, runtime }, "Needs approval"],
      [{ ...idle, hasPendingUserInput: true }, "Needs your input"],
      [{ ...idle, runtime: { ...runtime, status: "preparing" as const } }, "Working"],
      [{ ...idle, runtime }, "Working"],
      [{ ...idle, runtime, pendingGuestMessageCount: 1 }, "Working"],
      [{ ...idle, runtime, blockedOnThreadWait: true }, "Working"],
      [{ ...idle, runtime: { ...runtime, status: "idle" as const } }, null],
      [{ ...idle, runtime: { ...runtime, status: "failed" as const } }, null],
      [{ ...idle, runtime: { ...runtime, status: "completed" as const } }, null],
      [idle, null],
    ] as const;
    for (const [thread, title] of cases) {
      expect(resolveWindowTitleThreadStatus(thread)).toBe(title);
    }
  });
});

describe("resolveSidebarRowStatus", () => {
  const failedRuntime = {
    status: "failed" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: "Provider turn failed.",
    updatedAt: "2026-03-09T10:05:00.000Z",
  };
  const failed = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    runtime: failedRuntime,
    latestRun: { ...makeLatestRun(), status: "failed" as const },
  };

  it("settles a failure the user opened to ready, without showing Done", () => {
    expect(resolveSidebarRowStatus({ ...failed, lastVisitedAt: undefined })).toBe("failed");

    const opened = { ...failed, lastVisitedAt: "2026-03-09T10:06:00.000Z" };
    expect(resolveSidebarRowStatus(opened)).toBe("ready");
    expect(hasUnseenCompletion(opened)).toBe(false);
    // A runtime failure without a failed run has no date, so a visit cannot settle it.
    expect(resolveSidebarRowStatus({ ...opened, latestRun: null })).toBe("failed");
  });

  it("does not show a stopped run as an unseen completion", () => {
    for (const status of ["interrupted", "cancelled"] as const) {
      const stopped = {
        ...failed,
        runtime: { ...failedRuntime, status, lastError: null },
        latestRun: { ...makeLatestRun(), status },
        lastVisitedAt: "2026-03-09T10:01:00.000Z",
      };
      expect(hasUnseenCompletion(stopped)).toBe(false);
      expect(resolveThreadStatusPill({ thread: stopped })).toBeNull();
    }
  });
});

describe("resolveWorkingStartedAt", () => {
  const runtime = {
    status: "running" as const,
    providerName: "Codex",
    providerInstanceId: ProviderInstanceId.make("codex"),
    activeRunId: RunId.make("turn-1"),
    lastError: null,
    updatedAt: "2026-03-09T10:02:00.000Z",
  };

  it("does not invent a start from activity updates when the newest run completed", () => {
    expect(
      resolveWorkingStartedAt({
        latestRun: makeLatestRun(),
        runtime,
      }),
    ).toBeNull();
  });

  it.each(["queued", "cancelled"] as const)(
    "shares the detail timer when a newer run is %s",
    (status) => {
      const activityStartedAt = "2026-03-09T10:00:00.000Z";
      const latestRun = {
        ...makeLatestRun(),
        runId: RunId.make("newer-run"),
        status,
        startedAt: null,
        completedAt: status === "queued" ? null : "2026-03-09T10:05:00.000Z",
      };
      for (const updatedAt of ["2026-03-09T10:30:00.000Z", "2026-03-09T10:50:00.000Z"]) {
        const activeRuntime = { ...runtime, updatedAt, activityStartedAt };
        expect(resolveWorkingStartedAt({ latestRun, runtime: activeRuntime })).toBe(
          activityStartedAt,
        );
        expect(deriveActiveWorkStartedAt(latestRun, activeRuntime, updatedAt)).toBe(
          activityStartedAt,
        );
      }
      expect(
        deriveActiveWorkStartedAt(
          latestRun,
          { ...runtime, activityStartedAt: null },
          "2026-03-09T10:50:00.000Z",
        ),
      ).toBeNull();
    },
  );
});

describe("resolveThreadStatusPill", () => {
  const baseThread = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "plan" as const,
    latestRun: null,
    lastVisitedAt: undefined,
    runtime: {
      status: "running" as const,
      providerName: "Codex",
      providerInstanceId: ProviderInstanceId.make("codex"),
      activeRunId: "turn-1" as never,
      lastError: null,
      updatedAt: "2026-03-09T10:00:00.000Z",
    },
  };

  it.each([
    ["connecting", "connecting", "Connecting"],
    ["reconnecting", "reconnecting", "Reconnecting"],
    ["offline", "offline", "Offline"],
    ["connected", "working", "Working"],
  ] as const)(
    "presents cached running work with connection phase %s",
    (connectionPhase, status, label) => {
      const thread = { ...baseThread, connectionPhase };
      expect(resolveThreadListStatus(thread)).toBe(status);
      expect(resolveThreadStatusPill({ thread })).toMatchObject({
        label,
        pulse: status === "working",
      });
      expect(thread.runtime.status).toBe("running");
    },
  );

  it("keeps cached requests and terminal outcomes when the connection is lost", () => {
    const thread = { ...baseThread, connectionPhase: "reconnecting" as const };
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingApprovals: true } })?.label,
    ).toBe("Pending Approval");
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingUserInput: true } })?.label,
    ).toBe("Awaiting Input");
    for (const status of ["failed", "completed", "cancelled", "interrupted", "idle"] as const) {
      const online = {
        ...baseThread,
        runtime: { ...baseThread.runtime, status, activeRunId: null },
      };
      const disconnected = { ...online, connectionPhase: "reconnecting" as const };
      expect(resolveThreadListStatus(disconnected)).toBe(resolveThreadListStatus(online));
      expect(resolveThreadStatusPill({ thread: disconnected })).toEqual(
        resolveThreadStatusPill({ thread: online }),
      );
    }
  });

  it("shows an active thread wait without a pulse and resumes Working when it ends", () => {
    const blocked = { ...baseThread, blockedOnThreadWait: true };
    expect(resolveSidebarThreadStatus(blocked)).toBe("waiting");
    expect(resolveThreadStatusPill({ thread: blocked })).toMatchObject({
      label: "Waiting",
      pulse: false,
    });

    const resumed = { ...blocked, blockedOnThreadWait: false };
    expect(resolveSidebarThreadStatus(resumed)).toBe("working");
    expect(resolveThreadStatusPill({ thread: resumed })).toMatchObject({
      label: "Working",
      pulse: true,
    });
  });

  it("shows waiting for an idle thread with pending background tasks", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          pendingBackgroundTasks: [
            { taskId: "bg-1", description: "Watch build", kind: "monitor", awaited: true },
          ],
          runtime: {
            ...baseThread.runtime,
            status: "idle",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({
      label: "Waiting",
      colorClass: "text-sky-700 dark:text-sky-300/60",
      dotClass: "bg-sky-500/60 dark:bg-sky-300/50",
      pulse: false,
    });
  });

  it("shows plan ready when a settled plan turn has a proposed plan ready for follow-up", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          hasActionableProposedPlan: true,
          latestRun: makeLatestRun(),
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Plan Ready", pulse: false });
  });

  it("shows completed when there is an unseen completion and no active blocker", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          interactionMode: "default",
          latestRun: makeLatestRun(),
          lastVisitedAt: "2026-03-09T10:04:00.000Z",
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Completed", pulse: false });
  });

  it("shows failed, not completed, when the unseen run failed", () => {
    const failed = {
      ...baseThread,
      interactionMode: "default" as const,
      latestRun: { ...makeLatestRun(), status: "failed" as const },
      lastVisitedAt: "2026-03-09T10:04:00.000Z",
      runtime: {
        ...baseThread.runtime,
        status: "failed" as const,
        activeRunId: null,
        lastError: "Provider turn failed.",
      },
    };
    expect(resolveThreadStatusPill({ thread: failed })).toMatchObject({
      label: "Failed",
      pulse: false,
    });
    // The failure sends the thread to the inbox, so its pill must not say it is still waiting.
    const watching = {
      ...failed,
      pendingBackgroundTasks: [
        {
          taskId: "pr-watch",
          description: "Watching pull request #7",
          kind: "monitor" as const,
          awaited: true as const,
        },
      ],
    };
    expect(isSidebarThreadWorking(watching)).toBe(false);
    expect(resolveThreadStatusPill({ thread: watching })).toMatchObject({ label: "Failed" });
    // A run blocked on another thread is still waiting, as its sidebar row says.
    const blocked = {
      ...watching,
      runtime: { ...failed.runtime, status: "running" as const },
      blockedOnThreadWait: true,
    };
    expect(resolveThreadListStatus(blocked)).toBe("waiting");
    expect(resolveThreadStatusPill({ thread: blocked })).toMatchObject({ label: "Waiting" });
  });
});

function makeThread(overrides: ThreadFixtureOverrides = {}): Thread {
  return makeThreadFixture({
    id: ThreadId.make("thread-1"),
    environmentId: localEnvironmentId,
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      ...overrides?.modelSelection,
    },
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: DEFAULT_INTERACTION_MODE,
    runtime: null,
    messages: [],
    proposedPlans: [],
    createdAt: "2026-03-09T10:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
    latestRun: null,
    branch: null,
    worktreePath: null,
    ...overrides,
  });
}

describe("getFallbackThreadIdAfterDelete", () => {
  it("skips other threads being deleted in the same action", () => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-active"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:05:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-newest"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:10:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-next"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:07:00.000Z",
          messages: [],
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      deletedThreadIds: new Set([ThreadId.make("thread-active"), ThreadId.make("thread-newest")]),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set(),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-next"));
  });

  it.each([
    ["settled", { settledOverride: "settled", settledAt: "2026-03-09T10:06:00.000Z" }],
    [
      "subagent",
      {
        lineage: {
          rootThreadId: ThreadId.make("thread-visible"),
          parentThreadId: ThreadId.make("thread-visible"),
          relationshipToParent: "subagent",
        },
      },
    ],
  ] as const)("skips a %s thread the sidebar does not list", (_state, parked) => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-visible"),
          createdAt: "2026-03-09T10:01:00.000Z",
          updatedAt: "2026-03-09T10:01:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("thread-parked"),
          createdAt: "2026-03-09T10:02:00.000Z",
          updatedAt: "2026-03-09T10:06:00.000Z",
          ...parked,
        }),
        makeThread({
          id: ThreadId.make("thread-active"),
          createdAt: "2026-03-09T10:03:00.000Z",
          updatedAt: "2026-03-09T10:03:00.000Z",
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set([
        threadKey({
          environmentId: localEnvironmentId,
          threadId: ThreadId.make("thread-delegated"),
        }),
      ]),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-visible"));
  });
});

describe("pinOrderKeyBetween", () => {
  it("stays strictly ordered under repeated top insertion", () => {
    let head: string | null = null;
    const keys: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(null, head)!;
      expect(key).not.toBeNull();
      if (head !== null) expect(key < head).toBe(true);
      keys.push(key);
      head = key;
    }
    expect(new Set(keys).size).toBe(100);
  });

  it("stays strictly ordered under repeated middle insertion", () => {
    let low = pinOrderKeyBetween(null, null)!;
    let high = pinOrderKeyBetween(low, null)!;
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(low, high)!;
      expect(low < key && key < high).toBe(true);
      if (i % 2 === 0) low = key;
      else high = key;
    }
  });
});

describe("sortPinnedThreadsForSidebar", () => {
  const pinnable = (input: { id: string; createdAt: string; pinOrderKey?: string | null }) => ({
    id: input.id,
    createdAt: input.createdAt,
    pinOrderKey: input.pinOrderKey ?? null,
  });

  it("sorts keyed threads by key ahead of keyless threads in creation order", () => {
    const sorted = sortPinnedThreadsForSidebar([
      pinnable({ id: "keyless-old", createdAt: "2026-03-09T08:00:00.000Z" }),
      pinnable({ id: "second", createdAt: "2026-03-09T09:00:00.000Z", pinOrderKey: "t" }),
      pinnable({ id: "keyless-new", createdAt: "2026-03-09T12:00:00.000Z" }),
      pinnable({ id: "first", createdAt: "2026-03-09T07:00:00.000Z", pinOrderKey: "g" }),
    ]);

    expect(sorted.map((thread) => thread.id)).toEqual([
      "first",
      "second",
      "keyless-new",
      "keyless-old",
    ]);
  });
});

describe("resolveSidebarSweepKeys", () => {
  const ordered = ["a", "b", "c", "d", "blocked"];
  const canSettle = (key: string) => key !== "blocked";

  it("leaves out rows that cannot settle and rows that left the list", () => {
    expect(resolveSidebarSweepKeys(ordered, "c", "blocked", canSettle)).toEqual(["c", "d"]);
    expect(resolveSidebarSweepKeys(ordered, "gone", "a", canSettle)).toEqual([]);
  });
});

describe("navigation after parking a thread", () => {
  it.each([
    ["settle", "settled", null, "thread", true],
    ["settle", "settled", null, "other-thread", false],
    ["snooze", null, "2099-01-01T00:00:00.000Z", "thread", true],
  ] as const)(
    "%s with state %s / %s on %s navigates: %s",
    (
      action,
      settledOverride,
      snoozedUntil,
      currentThreadKey,
      expected,
      hasPendingApprovals: boolean = false,
    ) => {
      expect(
        shouldNavigateAfterThreadPark({
          threadKey: "thread",
          currentThreadKey,
          action,
          now: "2026-09-12T10:00:00.000Z",
          thread: {
            settledOverride,
            snoozedUntil,
            snoozedAt: null,
            session: null,
            latestTurn: null,
            hasPendingApprovals,
            hasPendingUserInput: false,
          },
        }),
      ).toBe(expected);
    },
  );
});

describe("unseen completion with background work", () => {
  it.each([
    {
      roster: "dev server",
      task: { kind: "command" },
      status: "ready",
      receded: false,
      pill: "Completed",
    },
    {
      roster: "awaited command",
      task: { kind: "command", awaited: true },
      status: "waiting",
      receded: true,
      pill: "Waiting",
    },
  ] as const)("presents a completed thread with a $roster roster", (expected) => {
    const thread = presentThreadShell(localEnvironmentId, {
      ...makeThreadFixture().source,
      latestRunId: RunId.make("run-background-completion"),
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-06-20T00:59:00.000Z"),
      pendingBackgroundTasks: [{ taskId: "background-work", ...expected.task }],
    });
    const status = resolveThreadListStatus(thread);
    const isUnread = hasUnseenCompletion(thread);

    expect(isUnread).toBe(true);
    expect(status).toBe(expected.status);
    expect(
      shouldRecedeThreadListRow({
        status,
        isUnread,
        isWoke: false,
        isActive: false,
        isSelected: false,
      }),
    ).toBe(expected.receded);
    expect(isSidebarThreadWorking(thread)).toBe(expected.receded);
    expect(resolveThreadStatusPill({ thread })).toMatchObject({ label: expected.pill });
  });
});

describe("Working shelf (beta)", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };
  const backgroundTask = {
    taskId: "bg-1",
    description: "Watch build",
    kind: "monitor" as const,
    awaited: true as const,
  };
  const idle = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    latestRun: makeLatestRun(),
    runtime: null,
  };
  const waiting = {
    ...idle,
    runtime: { ...runtime, status: "idle" as const },
    pendingBackgroundTasks: [backgroundTask],
  };

  it("folds away running threads and threads waiting on background work only", () => {
    expect(isSidebarThreadWorking({ ...idle, runtime })).toBe(true);
    expect(isSidebarThreadWorking(waiting)).toBe(true);
    expect(isSidebarThreadWorking(idle)).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingApprovals: true })).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingUserInput: true })).toBe(false);
    expect(
      isSidebarThreadWorking({
        ...waiting,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe(false);
  });

  describe("sortInboxThreadsByReturn", () => {
    const thread = (
      id: string,
      input: { createdAt: string; completedAt?: string | null; unsettledAt?: string },
    ) => ({
      id: ThreadId.make(id),
      environmentId: localEnvironmentId,
      createdAt: input.createdAt,
      unsettledAt: input.unsettledAt ?? null,
      latestRun:
        input.completedAt === undefined
          ? null
          : { ...makeLatestRun({ completedAt: input.completedAt }), requestedAt: input.createdAt },
    });

    it("puts the thread that finished last on top, whatever its age", () => {
      const sorted = sortInboxThreadsByReturn([
        thread("new", { createdAt: "2026-03-09T11:00:00.000Z" }),
        thread("old-finished-now", {
          createdAt: "2026-03-01T09:00:00.000Z",
          completedAt: "2026-03-09T12:00:00.000Z",
        }),
        thread("reopened", {
          createdAt: "2026-03-02T09:00:00.000Z",
          unsettledAt: "2026-03-09T11:30:00.000Z",
        }),
      ]);
      expect(sorted.map((entry) => entry.id)).toEqual(["old-finished-now", "reopened", "new"]);
    });
  });

  describe("dragging", () => {
    const marker = (name: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: name });
    const row = (key: string, section: SidebarSection): SidebarListItem => ({
      kind: "thread",
      key,
      section,
    });
    const items: readonly SidebarListItem[] = [
      marker("pinned-header"),
      row("p1", "pinned"),
      marker("pinned-divider"),
      row("a1", "active"),
      row("a2", "active"),
      marker("working-header"),
      row("w1", "working"),
      marker("settled-header"),
      row("s1", "settled"),
    ];

    it("never drops into the Working shelf, and keeps it out of the inbox order", () => {
      expect(resolveSidebarDropTarget(items, "a1", "w1")).toBeNull();
      expect(resolveSidebarDropTarget(items, "p1", "a2")).toMatchObject({
        section: "active",
        pinnedOrder: [],
        activeOrder: ["a1", "a2", "p1"],
      });
      expect(resolveSidebarDropVerb("active", "working")).toBeNull();
    });

    describe("thread groups", () => {
      const member = (key: string, group: string, hidden = false): SidebarListItem => ({
        kind: "thread",
        key,
        section: "active",
        group,
        ...(hidden ? { hidden: true } : {}),
      });
      const heading = (group: string, collapsed = false): SidebarListItem => ({
        kind: "group",
        key: `heading:${group}`,
        section: "active",
        group,
        ...(collapsed ? { collapsed: true } : {}),
      });
      // G is open. H is collapsed, so its member draws no row.
      const grouped: readonly SidebarListItem[] = [
        marker("pinned-header"),
        marker("pinned-divider"),
        heading("G"),
        member("g1", "G"),
        member("g2", "G"),
        heading("H", true),
        member("h1", "H", true),
        row("a", "active"),
        row("b", "active"),
        row("c", "active"),
        marker("settled-header"),
        row("s1", "settled"),
      ];
      // Groups sit at their first member, so the row order does not follow the keys.
      const keysById = new Map([
        ["a", "b"],
        ["g1", "d"],
        ["g2", "p"],
        ["b", "h"],
        ["h1", "m"],
        ["c", "t"],
      ]);
      const writable = new Set(keysById.keys());

      it.each([
        { name: "under a heading", drag: "a", over: "g1", group: "G", order: "a g1 g2" },
        { name: "between members", drag: "a", over: "g2", group: "G", order: "g1 a g2" },
        { name: "out of its group", drag: "g2", over: "b", group: null, order: "b g2 c" },
        { name: "last in its own group", drag: "g1", over: "g2", group: "G", order: "g2 g1 h1" },
        { name: "on a collapsed heading", drag: "c", over: "heading:H", group: "H", order: "c h1" },
      ])("a thread dropped $name ends in group $group", ({ drag, over, group, order }) => {
        const target = resolveSidebarDropTarget(grouped, drag, over)!;
        expect(target.group).toBe(group);
        expect(target.activeOrder.join(" ")).toContain(order);
        const plan = planSidebarThreadDrop({
          activeKey: drag,
          activeSection: "active",
          target,
          pinnedOrder: [],
          activeOrder: ["a", "g1", "g2", "b", "h1", "c"],
          pinnedKeysById: new Map(),
          activeKeysById: keysById,
          reorderableKeys: writable,
        });
        // The neighbor rows can hold keys out of order. Only the thread is written, plus the
        // member that takes over as first in the group it led.
        const assignments = plan.kind === "move-active" ? plan.assignments : [];
        expect(assignments.map(({ id }) => id)).toEqual(drag === "g1" ? ["g1", "g2"] : [drag]);
        const keys = new Map([...keysById, ...assignments.map((a) => [a.id, a.orderKey] as const)]);
        const groups = new Map([
          ["g1", "G"],
          ["g2", "G"],
          ["h1", "H"],
        ]);
        if (group === null) groups.delete(drag);
        else groups.set(drag, group);
        const sorted = [...keys.keys()].sort((x, y) => (keys.get(x)! < keys.get(y)! ? -1 : 1));
        const listed = adjacentGroupMembers(
          sorted.map((key) => {
            const id = groups.get(key);
            return { key, group: id === undefined ? null : { id, name: id } };
          }),
          true,
        );
        expect(listed.map(({ key }) => key)).toEqual(target.activeOrder);
      });

      it("drops at the visible edges of a collapsed group that shows only the open thread", () => {
        const collapsed = (open: string): readonly SidebarListItem[] => [
          marker("pinned-divider"),
          row("above", "active"),
          heading("A", true),
          ...["one", "two", "three"].map((key) => member(key, "A", key !== open)),
          row("below", "active"),
        ];
        // Below the visible row, the drop lands past the hidden rows that follow it.
        expect(resolveSidebarDropTarget(collapsed("two"), "above", "two")).toMatchObject({
          group: null,
          activeOrder: ["one", "two", "three", "above", "below"],
        });
        // Up onto a collapsed heading, the drop joins the group even with the open thread visible.
        expect(resolveSidebarDropTarget(collapsed("three"), "below", "heading:A")).toMatchObject({
          group: "A",
          activeOrder: ["above", "below", "one", "two", "three"],
        });
      });

      it("offers a new thread only where one can start, and names machines when they differ", () => {
        const local = EnvironmentId.make("local");
        const remote = EnvironmentId.make("remote");
        const offline = EnvironmentId.make("offline");
        const web = ProjectId.make("web");
        const destinations = (members: ReadonlyArray<readonly [EnvironmentId, string]>) =>
          threadGroupDestinations({
            members: members.map(([environmentId, projectId]) => ({
              environmentId,
              projectId: ProjectId.make(projectId),
            })),
            // The offline machine and the archived project take no new thread.
            projectLabel: ({ environmentId, projectId }) =>
              environmentId === offline || projectId === "archived" ? null : `Project ${projectId}`,
            environmentLabel: (environmentId) => `Machine ${environmentId}`,
          });

        // One place to start: the menu item opens its draft with no submenu.
        expect(
          destinations([
            [local, "web"],
            [local, "web"],
            [offline, "web"],
            [local, "archived"],
          ]),
        ).toEqual([
          {
            projectRef: { environmentId: local, projectId: web },
            projectLabel: "Project web",
            environmentLabel: null,
          },
        ]);
        expect(
          destinations([
            [local, "web"],
            [remote, "web"],
          ]).map((destination) => `${destination.projectLabel} on ${destination.environmentLabel}`),
        ).toEqual(["Project web on Machine local", "Project web on Machine remote"]);
      });

      it("moves a group as one block, past another group and never into it", () => {
        expect(resolveSidebarDropTarget(grouped, "heading:G", "s1")).toBeNull();
        expect(resolveSidebarDropTarget(grouped, "heading:G", "b")).toBeNull();
        expect(resolveSidebarDropTarget(grouped, "g1", "heading:G")).toBeNull();
        const open = grouped.map((item, index) =>
          index === 5 ? heading("H") : index === 6 ? member("h1", "H") : item,
        );
        expect(resolveSidebarDropTarget(open, "h1", "heading:H")).toMatchObject({ group: null });
        const target = resolveSidebarDropTarget(grouped, "heading:G", "heading:H")!;
        expect(target.activeOrder).toEqual(["h1", "g1", "g2", "a", "b", "c"]);
        const assignments = planSidebarGroupMove({
          members: ["g1", "g2"],
          target,
          keysById,
          reorderableKeys: writable,
        })!;
        const [first, second] = assignments.map(({ orderKey }) => orderKey);
        expect("m" < first! && first! < second!).toBe(true);
        expect(
          planSidebarGroupMove({
            members: ["g1", "g2"],
            target,
            keysById,
            reorderableKeys: new Set(["g1"]),
          }),
        ).toBeNull();
      });

      // regression: a pinned group also lists its unpinned members, which hold no pin key. A drop
      // beside one did nothing, and a drop of one on its own row pinned it and the members above.
      it("moves threads in a pinned group that has unpinned members", () => {
        const thread = (id: string, hour: number, pinOrderKey: string | null, group?: string) => ({
          id,
          createdAt: `2026-03-09T0${hour}:00:00.000Z`,
          pinnedAt: pinOrderKey === null ? null : "2026-03-10T00:00:00.000Z",
          pinOrderKey,
          group: group === undefined ? null : { id: group, name: group },
        });
        const threads = [
          thread("p1", 1, "f"),
          thread("g1", 2, "h", "G"),
          thread("g2", 4, "p", "G"),
          thread("u1", 0, null, "G"),
          thread("u2", 6, null, "G"),
          // Another machine gave this pin the key of g1. Equal keys order by id: g1, g1b, g2.
          thread("g1b", 7, "h"),
        ];
        const listPinned = (rows: typeof threads) => {
          const pinned = rows.filter((entry) => entry.pinnedAt !== null);
          placePinnedGroups(
            pinned,
            rows.filter((entry) => entry.pinnedAt === null),
          );
          return adjacentGroupMembers(sortPinnedThreadsByOrderKey(pinned)).map((entry) => entry.id);
        };
        const listed = listPinned(threads);
        expect(listed).toEqual(["p1", "g1", "g2", "u1", "u2", "g1b"]);
        const member = (key: string) =>
          ({ kind: "thread", key, section: "pinned", group: "G" }) as const;
        const list = [
          marker("pinned-header"),
          row("p1", "pinned"),
          { kind: "group", key: "heading", section: "pinned", group: "G" } as const,
          ...listed.slice(1, -1).map(member),
          row("g1b", "pinned"),
          marker("pinned-divider"),
        ];
        /** Drops `drag` on `over`, and checks that the sort lists the order the drop shows. */
        const drop = (drag: string, over: string) => {
          const target = resolveSidebarDropTarget(list, drag, over)!;
          const plan = planSidebarThreadDrop({
            activeKey: drag,
            activeSection: drag.startsWith("u") ? "active" : "pinned",
            target,
            pinnedOrder: listed,
            activeOrder: [],
            pinnedKeysById: new Map(threads.map((entry) => [entry.id, entry.pinOrderKey])),
            activeKeysById: new Map(),
            reorderableKeys: new Set(listed),
          });
          const keys = new Map(
            (plan.kind === "reorder-pinned"
              ? plan.assignments
              : plan.kind === "pin" && plan.orderKey !== undefined
                ? [{ id: drag, orderKey: plan.orderKey }, ...plan.extraAssignments]
                : []
            ).map(({ id, orderKey }) => [id, orderKey]),
          );
          // The sidebar pins an unpinned thread that takes a key.
          const dropped = threads.map((entry) => {
            const pinOrderKey = keys.get(entry.id);
            return pinOrderKey === undefined
              ? entry
              : { ...entry, pinnedAt: "2026-03-11T00:00:00.000Z", pinOrderKey };
          });
          expect(listPinned(dropped)).toEqual(target.pinnedOrder);
          return { order: target.pinnedOrder.join(" "), wrote: [...keys.keys()].sort() };
        };
        expect(drop("u1", "u2")).toEqual({ order: "p1 g1 g2 u2 u1 g1b", wrote: ["u1", "u2"] });
        // The first member leaves its place: the next member takes a key that holds it, above g1b.
        expect(drop("g1", "u1")).toEqual({
          order: "p1 g2 u1 g1 u2 g1b",
          wrote: ["g1", "g2", "u1"],
        });
        // A drop on its own row moves nothing, so it pins nothing.
        expect(drop("u2", "u2")).toEqual({ order: "p1 g1 g2 u1 u2 g1b", wrote: [] });
      });

      // regression: the list holds a hidden placeholder before the first Active row. A drop on it
      // lost the row below as a bound, so the keys sorted the group below every other thread.
      it("keeps the first row as a bound when a drop lands on the marker above it", () => {
        const listed = [...grouped.slice(0, 2), marker("active-placeholder"), ...grouped.slice(2)];
        const top = sidebarMarkerId("active-placeholder");
        const target = resolveSidebarDropTarget(listed, "heading:H", top)!;
        expect(target.activeOrder).toEqual(["h1", "g1", "g2", "a", "b", "c"]);
        expect(target.bounds).toEqual({ before: null, after: "g1" });
        const [first] = planSidebarGroupMove({
          members: ["h1"],
          target,
          keysById,
          reorderableKeys: writable,
        })!.map(({ orderKey }) => orderKey);
        expect(first! < keysById.get("g1")!).toBe(true);
        // An ungrouped thread stays below every group.
        expect(resolveSidebarDropTarget(listed, "c", top)).toBeNull();
      });
    });

    describe("reordering with cached offline configuration", () => {
      const onlineEnvironmentId = EnvironmentId.make("online");
      const offlineEnvironmentId = EnvironmentId.make("offline");
      const serverConfigs = new Set([onlineEnvironmentId, offlineEnvironmentId]);
      const thread = (
        id: string,
        environmentId = onlineEnvironmentId,
        key: string | null = null,
      ) => ({
        id: ThreadId.make(id),
        environmentId,
        createdAt: `2026-03-09T${id === "offline" ? "12" : id === "online" ? "11" : "10"}:00:00.000Z`,
        activeOrderKey: key,
        pinOrderKey: key,
      });
      const keyOf = (entry: ReturnType<typeof thread>) =>
        scopedThreadKey(scopeThreadRef(entry.environmentId, entry.id));
      const planDrop = (input: {
        section: "active" | "pinned";
        rows: ReturnType<typeof thread>[];
        moved: ReturnType<typeof thread>;
        order: ReturnType<typeof thread>[];
        from?: "active" | "pinned";
        connectedEnvironmentIds?: EnvironmentId[];
      }) => {
        const writable = resolveSidebarReorderableThreadKeys({
          threads: input.rows,
          serverConfigs,
          connectedEnvironmentIds: input.connectedEnvironmentIds ?? [onlineEnvironmentId],
        });
        const sort = (rows: typeof input.rows) =>
          input.section === "active"
            ? sortActiveThreadsByOrderKey(rows)
            : sortPinnedThreadsByOrderKey(rows);
        const originalOrder = sort(input.rows).map(keyOf);
        const targetOrder = input.order.map(keyOf);
        const keysById = new Map(
          input.rows.map((entry) => [
            keyOf(entry),
            input.section === "active" ? activeThreadSortKey(entry) : entry.pinOrderKey,
          ]),
        );
        const plan = planSidebarThreadDrop({
          activeKey: keyOf(input.moved),
          activeSection: input.from ?? input.section,
          target: { section: input.section, pinnedOrder: targetOrder, activeOrder: targetOrder },
          pinnedOrder: originalOrder,
          activeOrder: originalOrder,
          pinnedKeysById: keysById,
          activeKeysById: keysById,
          reorderableKeys: writable,
        });
        const assignments =
          plan.kind === "move-active" || plan.kind === "reorder-pinned"
            ? plan.assignments
            : plan.kind === "pin"
              ? [
                  ...plan.extraAssignments,
                  ...(plan.orderKey === undefined
                    ? []
                    : [{ id: keyOf(input.moved), orderKey: plan.orderKey }]),
                ]
              : [];
        const assignedKeys = new Map(assignments.map(({ id, orderKey }) => [id, orderKey]));
        const actualOrder = sort(
          input.rows.map((entry) => ({
            ...entry,
            activeOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.activeOrderKey,
            pinOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.pinOrderKey,
          })),
        ).map(keyOf);

        return { plan, assignments, actualOrder, targetOrder };
      };

      it.each(["active", "pinned"] as const)("preserves a keyed offline bound in %s", (section) => {
        const bound = thread("offline", offlineEnvironmentId, "m");
        const moved = thread("online", onlineEnvironmentId, "t");
        const result = planDrop({ section, rows: [bound, moved], moved, order: [moved, bound] });

        expect(result.plan.kind).toBe(section === "active" ? "move-active" : "reorder-pinned");
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });

      it("splits matching pin keys without writing to the offline environment", () => {
        const offline = thread("a", offlineEnvironmentId, "m");
        const online = thread("b", onlineEnvironmentId, "m");
        const moved = thread("c", onlineEnvironmentId, "z");
        const result = planDrop({
          section: "pinned",
          rows: [offline, online, moved],
          moved,
          order: [offline, moved, online],
        });
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved), keyOf(online)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });
    });
  });
});

describe("waitStripeTier", () => {
  it("marks a wait faintly, then stronger after 5 and after 30 minutes", () => {
    expect(waitStripeTier(0)).toBe("fresh");
    expect(waitStripeTier(5 * 60_000 - 1)).toBe("fresh");
    expect(waitStripeTier(5 * 60_000)).toBe("waiting");
    expect(waitStripeTier(30 * 60_000 - 1)).toBe("waiting");
    expect(waitStripeTier(30 * 60_000)).toBe("long");
  });
});

describe("resolveSidebarRouteReveal", () => {
  const scopedProjectKeys = new Set(["environment-test:project-scoped"]);
  const hidden = makeThreadFixture({ projectId: ProjectId.make("project-other") });
  const hiddenKey = "environment-test:thread-test";
  const findThread = (key: string) => (key === hiddenKey ? hidden : undefined);

  it("widens the scope for a newly opened thread the scope hides", () => {
    expect(
      resolveSidebarRouteReveal({
        reveal: { observedKey: "environment-test:other", pendingKey: null },
        routeKey: hiddenKey,
        routeKeyInPlace: false,
        isSearching: false,
        scopedProjectKeys,
        delegatedUnderParent: new Set(),
        findThread,
      }),
    ).toEqual({ pendingKey: hiddenKey, widensScope: true });
  });
});

describe("groupSidebarThreadsByProject", () => {
  it("puts each thread in its project's folder and drops empty projects unless kept", () => {
    const remoteEnvironmentId = EnvironmentId.make("environment-remote");
    const t3code = ProjectId.make("t3code");
    const t3codeRemote = ProjectId.make("t3code-remote");
    const fleet = ProjectId.make("fleet");
    const thread = (id: string, environmentId: EnvironmentId, projectId: ProjectId) => ({
      id,
      environmentId,
      projectId,
    });
    const groups = [
      {
        projectKey: "t3code",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: t3code },
          { environmentId: remoteEnvironmentId, projectId: t3codeRemote },
        ],
      },
      {
        projectKey: "fleet",
        memberProjectRefs: [{ environmentId: localEnvironmentId, projectId: fleet }],
      },
      {
        projectKey: "notes",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: ProjectId.make("notes") },
        ],
      },
    ];

    const threads = [
      thread("a", localEnvironmentId, t3code),
      thread("orphan", localEnvironmentId, ProjectId.make("deleted")),
      thread("b", remoteEnvironmentId, t3codeRemote),
    ];
    const summarize = (keepEmpty: (group: (typeof groups)[number]) => boolean) =>
      groupSidebarThreadsByProject(groups, threads, keepEmpty).map((folder) => ({
        projectKey: folder.group.projectKey,
        threads: folder.threads.map((entry) => entry.id),
      }));

    expect(summarize(() => true)).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
      { projectKey: "notes", threads: [] },
    ]);
    expect(summarize(() => false)).toEqual([{ projectKey: "t3code", threads: ["a", "b"] }]);
    // A pinned project keeps its empty folder while other empty projects drop out.
    expect(summarize((group) => group.projectKey === "fleet")).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
    ]);
  });
});

describe("shouldCreateNewThreadInCurrentProject", () => {
  it("opens the picker when several projects are open, or only archived ones exist", () => {
    expect(shouldCreateNewThreadInCurrentProject(false, 2, 3)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 2)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 1, 3)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 0)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(true, 0, 0)).toBe(false);
  });
});

describe("resolveScopedNewThreadProjectRef", () => {
  const local = { environmentId: "env-local", projectId: "api" };
  const remote = { environmentId: "env-remote", projectId: "api-remote" };
  const api = { environmentId: "env-local", id: "api", memberProjectRefs: [local, remote] };
  const viewedWeb = { environmentId: "env-local", projectId: "web" };

  it("starts in the one scoped project even while another project's thread is open", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: viewedWeb,
      }),
    ).toBe(local);
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: null,
      }),
    ).toBe(local);
  });

  it("keeps the viewed thread's environment when that thread is in the scoped project", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: { environmentId: "env-remote", projectId: "api-remote" },
      }),
    ).toBe(remote);
  });
});

describe("applySidebarThreadDrop", () => {
  it("settling a group origin dragged below another group keeps the group below it", () => {
    const groupA = { id: "a", name: "A" };
    const groupB = { id: "b", name: "B" };
    const lifecycle = {
      pinnedAt: null,
      pinOrderKey: null,
      activeOrderKey: null,
      snoozedAt: null,
      snoozedUntil: null,
      settledAt: null,
      settledOverride: null,
      unsettledAt: null,
    };
    const b1 = { ...lifecycle, id: "b1", createdAt: "2026-06-02T09:00:00.000Z", group: groupB };
    // Reopened after B formed, then its heading was dragged below B.
    const a1 = {
      ...lifecycle,
      id: "a1",
      createdAt: "2026-06-01T09:00:00.000Z",
      settledOverride: "active" as const,
      unsettledAt: "2026-06-03T09:00:00.000Z",
      activeOrderKey: pinOrderKeyBetween(activeThreadSortKey(b1), null)!,
      activeOrderAt: "2026-06-04T09:00:00.000Z",
      group: groupA,
    };
    const a2 = { ...lifecycle, id: "a2", createdAt: "2026-06-05T09:00:00.000Z", group: groupA };
    expect(sortActiveThreadsByOrderKey([a1, b1, a2]).map((thread) => thread.id)).toEqual([
      "b1",
      "a1",
      "a2",
    ]);

    const settled = applySidebarThreadDrop(a1, "settled", "2026-06-06T09:00:00.000Z");
    expect(
      sortActiveThreadsByOrderKey([b1, a2], undefined, [settled, b1, a2]).map(
        (thread) => thread.id,
      ),
    ).toEqual(["b1", "a2"]);
  });
});
