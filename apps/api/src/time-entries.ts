import {
  suggestClientBillingPeriods,
  suggestOverflowSelection,
  summarizeUnbilledAcrossClientPeriods,
  type CreateManualEntryInput,
  type SplitTimeEntryInput,
  type StartTimerInput,
  type StopTimerInput,
  type UpdateTimeEntryInput,
} from "@hourden/domain";
import { Hono } from "hono";
import type { Pool } from "pg";
import { listClients } from "./db/clients.js";
import { listInvoicesForMonthReadiness } from "./db/invoices.js";
import {
  createManualEntry,
  deleteTimeEntry,
  getRunningTimer,
  listDescriptionSuggestions,
  listMonthReadinessEntriesForRange,
  listTimeEntriesByIds,
  listTrackerTimeEntries,
  listTimeEntriesForDate,
  remergeSplitHalves,
  splitTimeEntry,
  startTimer,
  stopTimer,
  updateTimeEntry,
} from "./db/time-entries.js";
import {
  moveEntriesBack,
  restoreEntryDates,
} from "./db/time-entry-moves.js";
import { getWorkspaceCalendarTimezone } from "./db/workspaces.js";
import {
  notifyRunningTimerChanged,
  notifyTimerMutation,
  notifyTrackerEntriesChanged,
} from "./events/notify-tracker.js";
import {
  buildMoveToNextPeriodPlan,
  executeMoveToNextPeriod,
} from "./move-to-next-period.js";
import { getCurrentWorkspaceId } from "./workspace.js";

function movePlanErrorResponse(
  c: { json: (data: unknown, status?: number) => Response },
  error: string,
) {
  if (error === "empty") {
    return c.json({ error: "entryIds is required" }, 400);
  }
  if (error === "not_found") {
    return c.json({ error: "Time Entry not found" }, 404);
  }
  if (error === "running") {
    return c.json({ error: "Running Timer cannot be moved" }, 409);
  }
  if (error === "invoiced") {
    return c.json({ error: "Invoiced Time Entry cannot be moved" }, 409);
  }
  if (error === "target_period_invoiced") {
    return c.json(
      { error: "Target Billing Period was invoiced; refresh and try again" },
      409,
    );
  }
  return c.json({ error: "Cannot move Time Entry" }, 400);
}

async function readJsonBody<T>(
  c: { req: { json: () => Promise<T> }; json: (data: unknown, status?: number) => Response },
): Promise<T | Response> {
  try {
    return await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
}

export function createTimeEntriesRouter(pool: Pool) {
  const router = new Hono();

  router.get("/running", async (c) => {
    const entry = await getRunningTimer(pool, getCurrentWorkspaceId());
    return c.json({ entry });
  });

  router.get("/suggestions", async (c) => {
    const query = c.req.query("q") ?? "";
    const suggestions = await listDescriptionSuggestions(
      pool,
      getCurrentWorkspaceId(),
      query,
    );
    return c.json({ suggestions });
  });

  router.get("/unbilled-this-month", async (c) => {
    const workspaceId = getCurrentWorkspaceId();
    const timeZone = await getWorkspaceCalendarTimezone(pool, workspaceId);
    const [clients, invoices] = await Promise.all([
      listClients(pool, workspaceId),
      listInvoicesForMonthReadiness(pool, workspaceId),
    ]);

    const periods = suggestClientBillingPeriods(
      clients.map((client) => ({
        id: client.id,
        billingCycle: client.billingCycle,
      })),
      invoices.map((invoice) => ({
        clientId: invoice.clientId,
        periodStart: invoice.periodStart,
        periodEnd: invoice.periodEnd,
        status: invoice.status,
      })),
      timeZone,
    );

    if (periods.length === 0) {
      return c.json({ totalAmount: 0, incompleteCount: 0 });
    }

    const entryFrom = periods.reduce(
      (min, period) => (period.from < min ? period.from : min),
      periods[0]!.from,
    );
    const entryTo = periods.reduce(
      (max, period) => (period.to > max ? period.to : max),
      periods[0]!.to,
    );

    const entries = await listMonthReadinessEntriesForRange(
      pool,
      workspaceId,
      entryFrom,
      entryTo,
      timeZone,
    );
    const summary = summarizeUnbilledAcrossClientPeriods(entries, periods, {
      timeZone,
    });
    return c.json({
      totalAmount: summary.totalAmount,
      incompleteCount: summary.incompleteCount,
    });
  });

  router.get("/overflow-suggestion", async (c) => {
    const clientId = c.req.query("clientId");
    const from = c.req.query("from");
    const to = c.req.query("to");
    const overCapRaw = c.req.query("overCapByHours");
    const overCapByHours = overCapRaw != null ? Number(overCapRaw) : NaN;

    if (
      !clientId ||
      !from ||
      !to ||
      !/^\d{4}-\d{2}-\d{2}$/.test(from) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(to)
    ) {
      return c.json(
        { error: "clientId, from, and to query parameters are required" },
        400,
      );
    }
    if (!Number.isFinite(overCapByHours) || overCapByHours <= 0) {
      return c.json({ error: "overCapByHours must be a positive number" }, 400);
    }

    const workspaceId = getCurrentWorkspaceId();
    const timeZone = await getWorkspaceCalendarTimezone(pool, workspaceId);
    const entries = await listMonthReadinessEntriesForRange(
      pool,
      workspaceId,
      from,
      to,
      timeZone,
    );

    const candidates = entries
      .filter(
        (entry) =>
          entry.clientId === clientId &&
          entry.billable &&
          entry.endedAt !== null &&
          !entry.invoiced,
      )
      .map((entry) => ({
        id: entry.id,
        startedAt: entry.startedAt,
        endedAt: entry.endedAt!,
        description: entry.description,
      }));

    const suggestion = suggestOverflowSelection({
      overCapByHours,
      entries: candidates,
    });

    const fullEntries = await listTimeEntriesByIds(
      pool,
      workspaceId,
      suggestion.selectedEntryIds,
    );

    return c.json({
      ...suggestion,
      entries: fullEntries,
    });
  });

  router.get("/", async (c) => {
    const date = c.req.query("date");
    const limitParam = c.req.query("limit");

    if (date && limitParam) {
      return c.json({ error: "Use either date or limit, not both" }, 400);
    }

    const workspaceId = getCurrentWorkspaceId();

    if (limitParam) {
      const limit = Number(limitParam);
      if (![50, 100, 200].includes(limit)) {
        return c.json({ error: "limit must be 50, 100, or 200" }, 400);
      }

      const entries = await listTrackerTimeEntries(pool, workspaceId, limit);
      return c.json({ entries });
    }

    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return c.json({ error: "date or limit query parameter is required" }, 400);
    }

    const timeZone = await getWorkspaceCalendarTimezone(pool, workspaceId);
    const entries = await listTimeEntriesForDate(pool, workspaceId, date, timeZone);
    return c.json({ entries });
  });

  router.post("/move-to-next-period/preview", async (c) => {
    const body = await readJsonBody<{ entryIds?: string[] }>(c);
    if (body instanceof Response) return body;
    const plan = await buildMoveToNextPeriodPlan(
      pool,
      getCurrentWorkspaceId(),
      body.entryIds ?? [],
    );
    if (!plan.ok) return movePlanErrorResponse(c, plan.error);
    return c.json({ moves: plan.plans });
  });

  router.post("/move-to-next-period", async (c) => {
    const body = await readJsonBody<{
      entryIds?: string[];
      plannedSplit?: { entryId: string; splitAt: string } | null;
    }>(c);
    if (body instanceof Response) return body;
    const result = await executeMoveToNextPeriod(
      pool,
      getCurrentWorkspaceId(),
      body.entryIds ?? [],
      body.plannedSplit ?? null,
    );
    if (!result.ok) {
      if (result.error === "invalid_split_at") {
        return c.json(
          { error: "splitAt must be strictly inside the Time Entry" },
          400,
        );
      }
      return movePlanErrorResponse(c, result.error);
    }

    notifyTrackerEntriesChanged(getCurrentWorkspaceId());
    const planById = new Map(result.plans.map((plan) => [plan.id, plan]));
    const entries = result.moves.map((move) => move.entry);
    if (result.split) {
      entries.unshift(result.split.stayEntry);
    }
    return c.json({
      entries,
      split: result.split
        ? {
            stayId: result.split.stayId,
            moveId: result.split.moveId,
            description: result.split.description,
            splitAt: result.split.splitAt,
          }
        : null,
      moves: result.moves.map((move) => {
        const plan = planById.get(move.id)!;
        return {
          id: move.id,
          previousStartedAt: move.previousStartedAt,
          previousEndedAt: move.previousEndedAt,
          previousOriginalStartedAt: move.previousOriginalStartedAt,
          fromStartedAt: plan.fromStartedAt,
          toStartedAt: plan.toStartedAt,
          targetPeriod: plan.targetPeriod,
          skippedInvoices: plan.skippedInvoices,
        };
      }),
    });
  });

  router.post("/restore-dates", async (c) => {
    const body = await readJsonBody<{
      entries?: Array<{
        id: string;
        startedAt: string;
        endedAt: string;
        originalStartedAt: string | null;
      }>;
      remerge?: { stayId: string; moveId: string } | null;
    }>(c);
    if (body instanceof Response) return body;
    const restores = body.entries ?? [];
    if (restores.length === 0) {
      return c.json({ error: "entries is required" }, 400);
    }

    const result = await restoreEntryDates(
      pool,
      getCurrentWorkspaceId(),
      restores,
    );
    if (result === "not_found") {
      return c.json({ error: "Time Entry not found" }, 404);
    }
    if (result === "invoiced") {
      return c.json({ error: "Invoiced Time Entry cannot be restored" }, 409);
    }
    if (result === "running") {
      return c.json({ error: "Running Timer cannot be restored" }, 409);
    }
    if (result === "invalid_range") {
      return c.json({ error: "endedAt must be after startedAt" }, 400);
    }

    let remerged = false;
    let entries = result;
    if (body.remerge) {
      const mergeResult = await remergeSplitHalves(
        pool,
        getCurrentWorkspaceId(),
        body.remerge.stayId,
        body.remerge.moveId,
      );
      if (mergeResult.remerged) {
        remerged = true;
        entries = [
          ...result.filter((entry) => entry.id !== body.remerge!.moveId),
          mergeResult.entry,
        ];
      }
    }

    notifyTrackerEntriesChanged(getCurrentWorkspaceId());
    return c.json({ entries, remerged });
  });

  router.post("/move-back", async (c) => {
    const body = await readJsonBody<{ entryIds?: string[] }>(c);
    if (body instanceof Response) return body;
    const entryIds = body.entryIds ?? [];
    if (entryIds.length === 0) {
      return c.json({ error: "entryIds is required" }, 400);
    }

    const result = await moveEntriesBack(
      pool,
      getCurrentWorkspaceId(),
      entryIds,
    );
    if (result === "not_found") {
      return c.json({ error: "Time Entry not found" }, 404);
    }
    if (result === "invoiced") {
      return c.json({ error: "Invoiced Time Entry cannot be moved back" }, 409);
    }
    if (result === "running") {
      return c.json({ error: "Running Timer cannot be moved back" }, 409);
    }
    if (result === "not_moved") {
      return c.json({ error: "Time Entry was not moved" }, 409);
    }

    notifyTrackerEntriesChanged(getCurrentWorkspaceId());
    return c.json({ entries: result });
  });

  router.post("/timer", async (c) => {
    const body = await readJsonBody<StartTimerInput>(c);
    if (body instanceof Response) return body;

    const result = await startTimer(pool, getCurrentWorkspaceId(), body);
    if (result === "invalid_project") {
      return c.json({ error: "Project not found" }, 404);
    }
    if (result === "invalid_started_at") {
      return c.json({ error: "startedAt is invalid" }, 400);
    }

    notifyTimerMutation(getCurrentWorkspaceId());
    return c.json(result, 201);
  });

  router.post("/:id/stop", async (c) => {
    const body = await readJsonBody<StopTimerInput>(c);
    if (body instanceof Response) return body;

    const result = await stopTimer(
      pool,
      getCurrentWorkspaceId(),
      c.req.param("id"),
      body,
    );

    if (result === "not_found") {
      return c.json({ error: "Time Entry not found" }, 404);
    }
    if (result === "not_running") {
      return c.json({ error: "Time Entry is not running" }, 409);
    }
    if (result === "invalid_range") {
      return c.json({ error: "endedAt must be after startedAt" }, 400);
    }

    notifyTimerMutation(getCurrentWorkspaceId());
    return c.json(result);
  });

  router.post("/:id/split", async (c) => {
    const body = await readJsonBody<SplitTimeEntryInput>(c);
    if (body instanceof Response) return body;

    if (!body.splitAt || typeof body.splitAt !== "string") {
      return c.json({ error: "splitAt is required" }, 400);
    }

    const result = await splitTimeEntry(
      pool,
      getCurrentWorkspaceId(),
      c.req.param("id"),
      body.splitAt,
    );

    if (result === "not_found") {
      return c.json({ error: "Time Entry not found" }, 404);
    }
    if (result === "running") {
      return c.json({ error: "Cannot split the Running Timer" }, 409);
    }
    if (result === "invoiced") {
      return c.json({ error: "Invoiced Time Entry cannot be split" }, 409);
    }
    if (result === "invalid_split_at") {
      return c.json(
        { error: "splitAt must be strictly inside the Time Entry" },
        400,
      );
    }

    notifyTrackerEntriesChanged(getCurrentWorkspaceId());
    return c.json(result);
  });

  router.post("/", async (c) => {
    const body = await readJsonBody<CreateManualEntryInput>(c);
    if (body instanceof Response) return body;

    if (!body.startedAt || !body.endedAt) {
      return c.json({ error: "startedAt and endedAt are required" }, 400);
    }

    const result = await createManualEntry(pool, getCurrentWorkspaceId(), body);
    if (result === "invalid_range") {
      return c.json({ error: "endedAt must be after startedAt" }, 400);
    }
    if (result === "invalid_project") {
      return c.json({ error: "Project not found" }, 404);
    }

    notifyTrackerEntriesChanged(getCurrentWorkspaceId());
    return c.json(result, 201);
  });

  router.patch("/:id", async (c) => {
    const body = await readJsonBody<UpdateTimeEntryInput>(c);
    if (body instanceof Response) return body;

    const result = await updateTimeEntry(
      pool,
      getCurrentWorkspaceId(),
      c.req.param("id"),
      body,
    );

    if (result === "invoiced") {
      return c.json({ error: "Invoiced Time Entry is read-only" }, 409);
    }
    if (result === "invalid_project") {
      return c.json({ error: "Project not found" }, 404);
    }
    if (result === "invalid_range") {
      return c.json({ error: "endedAt must be after startedAt" }, 400);
    }
    if (result === "cannot_reopen") {
      return c.json({ error: "Cannot reopen a stopped Time Entry" }, 409);
    }
    if (!result) {
      return c.json({ error: "Time Entry not found" }, 404);
    }

    const workspaceId = getCurrentWorkspaceId();
    if (result.isRunning) {
      notifyRunningTimerChanged(workspaceId);
    }
    notifyTrackerEntriesChanged(workspaceId);
    return c.json(result);
  });

  router.delete("/:id", async (c) => {
    const result = await deleteTimeEntry(
      pool,
      getCurrentWorkspaceId(),
      c.req.param("id"),
    );

    if (result === "not_found") {
      return c.json({ error: "Time Entry not found" }, 404);
    }
    if (result === "invoiced") {
      return c.json({ error: "Invoiced Time Entry is read-only" }, 409);
    }

    notifyTrackerEntriesChanged(getCurrentWorkspaceId());
    return c.body(null, 204);
  });

  return router;
}
