import type { TimeEntry } from "@hourden/domain";
import type { Pool, PoolClient } from "pg";
import { rowToTimeEntry, type TimeEntryRow } from "./time-entries.js";

const ENTRY_SELECT = `
  id,
  project_id,
  started_at,
  ended_at,
  description,
  tags,
  billable,
  amount,
  invoice_id,
  original_started_at
`;

export type MoveEntryPlanRow = {
  id: string;
  projectId: string | null;
  clientId: string | null;
  startedAt: string;
  endedAt: string;
  originalStartedAt: string | null;
  invoiced: boolean;
  isRunning: boolean;
};

export async function listEntriesForMove(
  db: Pool | PoolClient,
  workspaceId: string,
  entryIds: string[],
): Promise<MoveEntryPlanRow[]> {
  if (entryIds.length === 0) return [];
  const result = await db.query<{
    id: string;
    project_id: string | null;
    client_id: string | null;
    started_at: Date;
    ended_at: Date | null;
    original_started_at: Date | null;
    invoice_id: string | null;
  }>(
    `
      SELECT
        te.id,
        te.project_id,
        p.client_id,
        te.started_at,
        te.ended_at,
        te.original_started_at,
        te.invoice_id
      FROM time_entries te
      LEFT JOIN projects p ON p.id = te.project_id
      WHERE te.workspace_id = $1
        AND te.id = ANY($2::uuid[])
    `,
    [workspaceId, entryIds],
  );

  return result.rows.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    clientId: row.client_id,
    startedAt: row.started_at.toISOString(),
    endedAt: row.ended_at?.toISOString() ?? "",
    originalStartedAt: row.original_started_at?.toISOString() ?? null,
    invoiced: row.invoice_id !== null,
    isRunning: row.ended_at === null,
  }));
}

export type AppliedMoveSnapshot = {
  id: string;
  previousStartedAt: string;
  previousEndedAt: string;
  previousOriginalStartedAt: string | null;
  entry: TimeEntry;
};

type DateRemap = {
  startedAt: Date;
  endedAt: Date;
  originalStartedAt: Date | null;
};

type LockedEntry = {
  row: TimeEntryRow;
  previousStartedAt: string;
  previousEndedAt: string;
  previousOriginalStartedAt: string | null;
};

async function lockEntry(
  client: PoolClient,
  workspaceId: string,
  entryId: string,
): Promise<TimeEntryRow | null> {
  const existing = await client.query<TimeEntryRow>(
    `
      SELECT ${ENTRY_SELECT}
      FROM time_entries
      WHERE id = $1 AND workspace_id = $2
      FOR UPDATE
    `,
    [entryId, workspaceId],
  );
  return existing.rows[0] ?? null;
}

/** Pure date remap keeps duration; amount stays unchanged. */
async function remapLockedEntryDates(
  client: PoolClient,
  workspaceId: string,
  entryId: string,
  remap: DateRemap,
): Promise<TimeEntry> {
  const updated = await client.query<TimeEntryRow>(
    `
      UPDATE time_entries
      SET
        started_at = $3,
        ended_at = $4,
        original_started_at = $5,
        updated_at = now()
      WHERE id = $1 AND workspace_id = $2
      RETURNING ${ENTRY_SELECT}
    `,
    [
      entryId,
      workspaceId,
      remap.startedAt,
      remap.endedAt,
      remap.originalStartedAt,
    ],
  );
  return rowToTimeEntry(updated.rows[0]!);
}

function stoppedUnlocked(row: TimeEntryRow): "running" | "invoiced" | null {
  if (row.invoice_id !== null) return "invoiced";
  if (row.ended_at === null) return "running";
  return null;
}

function toLockedEntry(row: TimeEntryRow): LockedEntry {
  return {
    row,
    previousStartedAt: row.started_at.toISOString(),
    previousEndedAt: row.ended_at!.toISOString(),
    previousOriginalStartedAt: row.original_started_at?.toISOString() ?? null,
  };
}

export async function withEntryBatchTxn<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let committed = false;
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    committed = true;
    return result;
  } catch (error) {
    if (!committed) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // connection may already be aborted
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

class BatchAbort<E extends string> extends Error {
  readonly code: E;
  constructor(code: E) {
    super(code);
    this.code = code;
  }
}

export type ApplyMoveFailure = "move_validation_failed" | "target_period_invoiced";

export type BatchMoveItem = {
  id: string;
  startedAt: string;
  endedAt: string;
  originalStartedAt: string;
  targetPeriod: { from: string; to: string };
  clientId: string | null;
};

export type ApplyBatchMoveOptions = {
  /** Re-check that each target period is still free of non-voided invoices (plan→apply TOCTOU). */
  isTargetPeriodInvoiced?: (
    clientId: string | null,
    targetPeriod: { from: string; to: string },
  ) => boolean;
};

/** Apply date remaps inside an existing transaction (caller owns BEGIN/COMMIT). */
export async function applyBatchMoveWithClient(
  client: PoolClient,
  workspaceId: string,
  moves: BatchMoveItem[],
  options?: ApplyBatchMoveOptions,
): Promise<AppliedMoveSnapshot[]> {
  const locked: LockedEntry[] = [];
  for (const move of moves) {
    const row = await lockEntry(client, workspaceId, move.id);
    if (!row || stoppedUnlocked(row) !== null) {
      throw new BatchAbort("move_validation_failed");
    }
    locked.push(toLockedEntry(row));
  }

  if (options?.isTargetPeriodInvoiced) {
    for (const move of moves) {
      if (options.isTargetPeriodInvoiced(move.clientId, move.targetPeriod)) {
        throw new BatchAbort("target_period_invoiced");
      }
    }
  }

  const applied: AppliedMoveSnapshot[] = [];
  for (let i = 0; i < moves.length; i++) {
    const move = moves[i]!;
    const snap = locked[i]!;
    const entry = await remapLockedEntryDates(client, workspaceId, move.id, {
      startedAt: new Date(move.startedAt),
      endedAt: new Date(move.endedAt),
      originalStartedAt: new Date(move.originalStartedAt),
    });
    applied.push({
      id: move.id,
      previousStartedAt: snap.previousStartedAt,
      previousEndedAt: snap.previousEndedAt,
      previousOriginalStartedAt: snap.previousOriginalStartedAt,
      entry,
    });
  }
  return applied;
}

export async function applyBatchMoveToNextPeriod(
  pool: Pool,
  workspaceId: string,
  moves: BatchMoveItem[],
  options?: ApplyBatchMoveOptions,
): Promise<AppliedMoveSnapshot[]> {
  try {
    return await withEntryBatchTxn(pool, async (client) =>
      applyBatchMoveWithClient(client, workspaceId, moves, options),
    );
  } catch (error) {
    if (error instanceof BatchAbort) {
      throw error;
    }
    throw error;
  }
}

export function isApplyMoveAbort(
  error: unknown,
): error is BatchAbort<ApplyMoveFailure> {
  return error instanceof BatchAbort;
}

export async function restoreEntryDates(
  pool: Pool,
  workspaceId: string,
  restores: Array<{
    id: string;
    startedAt: string;
    endedAt: string;
    originalStartedAt: string | null;
  }>,
): Promise<
  TimeEntry[] | "not_found" | "invoiced" | "running" | "invalid_range"
> {
  try {
    return await withEntryBatchTxn(pool, async (client) => {
      const entries: TimeEntry[] = [];
      for (const restore of restores) {
        const startedAt = new Date(restore.startedAt);
        const endedAt = new Date(restore.endedAt);
        if (
          Number.isNaN(startedAt.getTime()) ||
          Number.isNaN(endedAt.getTime()) ||
          endedAt.getTime() <= startedAt.getTime()
        ) {
          throw new BatchAbort("invalid_range");
        }

        const row = await lockEntry(client, workspaceId, restore.id);
        if (!row) throw new BatchAbort("not_found");
        const blocked = stoppedUnlocked(row);
        if (blocked) throw new BatchAbort(blocked);

        entries.push(
          await remapLockedEntryDates(client, workspaceId, restore.id, {
            startedAt,
            endedAt,
            originalStartedAt: restore.originalStartedAt
              ? new Date(restore.originalStartedAt)
              : null,
          }),
        );
      }
      return entries;
    });
  } catch (error) {
    if (error instanceof BatchAbort) {
      return error.code as "not_found" | "invoiced" | "running" | "invalid_range";
    }
    throw error;
  }
}

export async function moveEntriesBack(
  pool: Pool,
  workspaceId: string,
  entryIds: string[],
): Promise<TimeEntry[] | "not_found" | "invoiced" | "not_moved" | "running"> {
  try {
    return await withEntryBatchTxn(pool, async (client) => {
      const entries: TimeEntry[] = [];
      for (const entryId of entryIds) {
        const row = await lockEntry(client, workspaceId, entryId);
        if (!row) throw new BatchAbort("not_found");
        const blocked = stoppedUnlocked(row);
        if (blocked) throw new BatchAbort(blocked);
        if (!row.original_started_at) throw new BatchAbort("not_moved");

        const durationMs = row.ended_at!.getTime() - row.started_at.getTime();
        const restoredStart = row.original_started_at;
        const restoredEnd = new Date(restoredStart.getTime() + durationMs);

        entries.push(
          await remapLockedEntryDates(client, workspaceId, entryId, {
            startedAt: restoredStart,
            endedAt: restoredEnd,
            originalStartedAt: null,
          }),
        );
      }
      return entries;
    });
  } catch (error) {
    if (error instanceof BatchAbort) {
      return error.code as "not_found" | "invoiced" | "not_moved" | "running";
    }
    throw error;
  }
}
