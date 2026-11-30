import {
  planMoveToNextPeriod,
  shiftEntryInstantsToDate,
  toLocalDateKey,
  type BillingCycle,
  type MoveInvoiceRef,
  type SkippedInvoice,
  type TimeEntry,
} from "@hourden/domain";
import type { Pool } from "pg";
import { listClients } from "./db/clients.js";
import { listInvoicesForMovePlanning } from "./db/invoices.js";
import {
  applyBatchMoveWithClient,
  isApplyMoveAbort,
  listEntriesForMove,
  withEntryBatchTxn,
  type AppliedMoveSnapshot,
  type MoveEntryPlanRow,
} from "./db/time-entry-moves.js";
import { splitTimeEntryWithClient } from "./db/time-entries.js";
import { getWorkspaceCalendarTimezone } from "./db/workspaces.js";

export type PlannedEntryMove = {
  id: string;
  clientId: string | null;
  fromStartedAt: string;
  fromEndedAt: string;
  toStartedAt: string;
  toEndedAt: string;
  targetPeriod: { from: string; to: string };
  skippedInvoices: SkippedInvoice[];
  originalStartedAt: string;
};

export type MovePlanResult =
  | { ok: true; plans: PlannedEntryMove[] }
  | {
      ok: false;
      error:
        | "empty"
        | "not_found"
        | "running"
        | "invoiced"
        | "invalid_ended_at";
      entryId?: string;
    };

function invoicesForClient(
  clientId: string | null,
  invoices: Array<{
    clientId: string;
    invoiceNumber: string;
    status: string;
    periodStart: string;
    periodEnd: string;
  }>,
): MoveInvoiceRef[] {
  if (!clientId) return [];
  return invoices
    .filter((invoice) => invoice.clientId === clientId)
    .map((invoice) => ({
      invoiceNumber: invoice.invoiceNumber,
      periodStart: invoice.periodStart,
      periodEnd: invoice.periodEnd,
      status: invoice.status,
    }));
}

function billingCycleForClient(
  clientId: string | null,
  cyclesByClientId: Map<string, BillingCycle>,
): BillingCycle {
  if (!clientId) return null;
  return cyclesByClientId.get(clientId) ?? null;
}

function periodsOverlap(
  aFrom: string,
  aTo: string,
  bFrom: string,
  bTo: string,
): boolean {
  return aFrom <= bTo && aTo >= bFrom;
}

function planOneEntry(
  entry: MoveEntryPlanRow,
  timeZone: string,
  cyclesByClientId: Map<string, BillingCycle>,
  invoices: Array<{
    clientId: string;
    invoiceNumber: string;
    status: string;
    periodStart: string;
    periodEnd: string;
  }>,
): PlannedEntryMove | { error: "invalid_ended_at" } {
  if (!entry.endedAt) {
    return { error: "invalid_ended_at" };
  }
  const localDateKey = toLocalDateKey(new Date(entry.startedAt), timeZone);
  const periodPlan = planMoveToNextPeriod({
    localDateKey,
    billingCycle: billingCycleForClient(entry.clientId, cyclesByClientId),
    invoices: invoicesForClient(entry.clientId, invoices),
  });
  const shifted = shiftEntryInstantsToDate({
    startedAt: entry.startedAt,
    endedAt: entry.endedAt,
    fromDateKey: localDateKey,
    toDateKey: periodPlan.targetDateKey,
    timeZone,
  });
  return {
    id: entry.id,
    clientId: entry.clientId,
    fromStartedAt: entry.startedAt,
    fromEndedAt: entry.endedAt,
    toStartedAt: shifted.startedAt,
    toEndedAt: shifted.endedAt,
    targetPeriod: periodPlan.targetPeriod,
    skippedInvoices: periodPlan.skippedInvoices,
    originalStartedAt: entry.originalStartedAt ?? entry.startedAt,
  };
}

export async function buildMoveToNextPeriodPlan(
  pool: Pool,
  workspaceId: string,
  entryIds: string[],
): Promise<MovePlanResult> {
  if (entryIds.length === 0) {
    return { ok: false, error: "empty" };
  }

  const uniqueIds = [...new Set(entryIds)];
  const [entries, clients, invoices, timeZone] = await Promise.all([
    listEntriesForMove(pool, workspaceId, uniqueIds),
    listClients(pool, workspaceId),
    listInvoicesForMovePlanning(pool, workspaceId),
    getWorkspaceCalendarTimezone(pool, workspaceId),
  ]);

  if (entries.length !== uniqueIds.length) {
    const found = new Set(entries.map((entry) => entry.id));
    const missing = uniqueIds.find((id) => !found.has(id));
    return { ok: false, error: "not_found", entryId: missing };
  }

  for (const entry of entries) {
    if (entry.isRunning) {
      return { ok: false, error: "running", entryId: entry.id };
    }
    if (entry.invoiced) {
      return { ok: false, error: "invoiced", entryId: entry.id };
    }
  }

  const cyclesByClientId = new Map(
    clients.map((client) => [client.id, client.billingCycle] as const),
  );

  const plans: PlannedEntryMove[] = [];
  for (const entry of entries) {
    const planned = planOneEntry(entry, timeZone, cyclesByClientId, invoices);
    if ("error" in planned) {
      return { ok: false, error: planned.error, entryId: entry.id };
    }
    plans.push(planned);
  }

  return { ok: true, plans };
}

export type PlannedSplitInput = {
  entryId: string;
  splitAt: string;
};

export type MoveSplitInfo = {
  stayId: string;
  moveId: string;
  description: string | null;
  splitAt: string;
  stayEntry: TimeEntry;
};

export type MoveExecuteResult =
  | {
      ok: true;
      moves: AppliedMoveSnapshot[];
      plans: PlannedEntryMove[];
      split: MoveSplitInfo | null;
    }
  | {
      ok: false;
      error:
        | "empty"
        | "not_found"
        | "running"
        | "invoiced"
        | "invalid_ended_at"
        | "invalid_split_at"
        | "target_period_invoiced";
      entryId?: string;
    };

type MoveExecuteFailure = Extract<MoveExecuteResult, { ok: false }>;

class MoveExecuteAbort extends Error {
  readonly failure: MoveExecuteFailure;
  constructor(failure: MoveExecuteFailure) {
    super(failure.error);
    this.failure = failure;
  }
}

/**
 * Split (optional) + batch move in one DB transaction. Any failure rolls back both.
 */
export async function executeMoveToNextPeriod(
  pool: Pool,
  workspaceId: string,
  entryIds: string[],
  plannedSplit?: PlannedSplitInput | null,
): Promise<MoveExecuteResult> {
  if (entryIds.length === 0) {
    return { ok: false, error: "empty" };
  }
  if (plannedSplit && !entryIds.includes(plannedSplit.entryId)) {
    return { ok: false, error: "not_found", entryId: plannedSplit.entryId };
  }

  const [clients, invoices, timeZone] = await Promise.all([
    listClients(pool, workspaceId),
    listInvoicesForMovePlanning(pool, workspaceId),
    getWorkspaceCalendarTimezone(pool, workspaceId),
  ]);
  const cyclesByClientId = new Map(
    clients.map((client) => [client.id, client.billingCycle] as const),
  );

  try {
    return await withEntryBatchTxn(pool, async (client) => {
      let moveIds = [...entryIds];
      let splitInfo: MoveSplitInfo | null = null;

      if (plannedSplit) {
        const splitResult = await splitTimeEntryWithClient(
          client,
          pool,
          workspaceId,
          plannedSplit.entryId,
          plannedSplit.splitAt,
        );
        if (typeof splitResult === "string") {
          throw new MoveExecuteAbort({
            ok: false,
            error: splitResult,
            entryId: plannedSplit.entryId,
          });
        }
        splitInfo = {
          stayId: splitResult.first.id,
          moveId: splitResult.second.id,
          description: splitResult.first.description,
          splitAt: plannedSplit.splitAt,
          stayEntry: splitResult.first,
        };
        moveIds = moveIds.map((id) =>
          id === plannedSplit.entryId ? splitResult.second.id : id,
        );
      }

      const uniqueIds = [...new Set(moveIds)];
      const entries = await listEntriesForMove(client, workspaceId, uniqueIds);
      if (entries.length !== uniqueIds.length) {
        const found = new Set(entries.map((entry) => entry.id));
        const missing = uniqueIds.find((id) => !found.has(id));
        throw new MoveExecuteAbort({
          ok: false,
          error: "not_found",
          entryId: missing,
        });
      }
      for (const entry of entries) {
        if (entry.isRunning) {
          throw new MoveExecuteAbort({
            ok: false,
            error: "running",
            entryId: entry.id,
          });
        }
        if (entry.invoiced) {
          throw new MoveExecuteAbort({
            ok: false,
            error: "invoiced",
            entryId: entry.id,
          });
        }
      }

      const plans: PlannedEntryMove[] = [];
      for (const entry of entries) {
        const planned = planOneEntry(
          entry,
          timeZone,
          cyclesByClientId,
          invoices,
        );
        if ("error" in planned) {
          throw new MoveExecuteAbort({
            ok: false,
            error: planned.error,
            entryId: entry.id,
          });
        }
        plans.push(planned);
      }

      const applied = await applyBatchMoveWithClient(
        client,
        workspaceId,
        plans.map((item) => ({
          id: item.id,
          startedAt: item.toStartedAt,
          endedAt: item.toEndedAt,
          originalStartedAt: item.originalStartedAt,
          targetPeriod: item.targetPeriod,
          clientId: item.clientId,
        })),
        {
          isTargetPeriodInvoiced: (clientId, targetPeriod) => {
            if (!clientId) return false;
            return invoices.some(
              (invoice) =>
                invoice.clientId === clientId &&
                invoice.status !== "voided" &&
                periodsOverlap(
                  targetPeriod.from,
                  targetPeriod.to,
                  invoice.periodStart,
                  invoice.periodEnd,
                ),
            );
          },
        },
      );

      return { ok: true as const, moves: applied, plans, split: splitInfo };
    });
  } catch (error) {
    if (error instanceof MoveExecuteAbort) {
      return error.failure;
    }
    if (isApplyMoveAbort(error)) {
      if (error.code === "target_period_invoiced") {
        return { ok: false, error: "target_period_invoiced" };
      }
      return { ok: false, error: "invoiced" };
    }
    throw error;
  }
}

export type MovePreviewResponse = {
  moves: PlannedEntryMove[];
};

export type MoveExecuteResponse = {
  entries: TimeEntry[];
  moves: Array<{
    id: string;
    previousStartedAt: string;
    previousEndedAt: string;
    previousOriginalStartedAt: string | null;
    fromStartedAt: string;
    toStartedAt: string;
    targetPeriod: { from: string; to: string };
    skippedInvoices: SkippedInvoice[];
  }>;
};
