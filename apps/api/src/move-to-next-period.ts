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
  applyBatchMoveToNextPeriod,
  isApplyMoveAbort,
  listEntriesForMove,
  type AppliedMoveSnapshot,
  type MoveEntryPlanRow,
} from "./db/time-entry-moves.js";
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

export type MoveExecuteResult =
  | { ok: true; moves: AppliedMoveSnapshot[]; plans: PlannedEntryMove[] }
  | {
      ok: false;
      error:
        | "empty"
        | "not_found"
        | "running"
        | "invoiced"
        | "invalid_ended_at"
        | "target_period_invoiced";
      entryId?: string;
    };

export async function executeMoveToNextPeriod(
  pool: Pool,
  workspaceId: string,
  entryIds: string[],
): Promise<MoveExecuteResult> {
  const plan = await buildMoveToNextPeriodPlan(pool, workspaceId, entryIds);
  if (!plan.ok) {
    return { ok: false, error: plan.error, entryId: plan.entryId };
  }

  // Fresh invoice snapshot for plan→apply TOCTOU (target period invoiced after preview).
  const invoices = await listInvoicesForMovePlanning(pool, workspaceId);

  try {
    const applied = await applyBatchMoveToNextPeriod(
      pool,
      workspaceId,
      plan.plans.map((item) => ({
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

    return { ok: true, moves: applied, plans: plan.plans };
  } catch (error) {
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
