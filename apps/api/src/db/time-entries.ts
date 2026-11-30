import type {
  CreateManualEntryInput,
  DescriptionSuggestion,
  StartTimerInput,
  StopTimerInput,
  TimeEntry,
  UpdateTimeEntryInput,
} from "@hourden/domain";
import { canRemergeSplitHalves, splitRejectionReason } from "@hourden/domain";
import type { Pool, PoolClient } from "pg";

export type TimeEntryRow = {
  id: string;
  project_id: string | null;
  started_at: Date;
  ended_at: Date | null;
  description: string | null;
  tags: string[];
  billable: boolean;
  amount: string | null;
  invoice_id: string | null;
  original_started_at: Date | null;
  invoice_status?: string | null;
};

function durationMinutes(startedAt: Date, endedAt: Date | null, now = new Date()): number {
  const end = endedAt ?? now;
  return Math.max(0, Math.round((end.getTime() - startedAt.getTime()) / 60_000));
}

function isBillableComplete(row: TimeEntryRow): boolean {
  return row.ended_at !== null && Boolean(row.description?.trim());
}

export function rowToTimeEntry(row: TimeEntryRow, now = new Date()): TimeEntry {
  return {
    id: row.id,
    projectId: row.project_id,
    startedAt: row.started_at.toISOString(),
    endedAt: row.ended_at?.toISOString() ?? null,
    description: row.description,
    tags: row.tags ?? [],
    billable: row.billable,
    amount: row.amount !== null ? Number(row.amount) : null,
    billableComplete: isBillableComplete(row),
    isRunning: row.ended_at === null,
    durationMinutes: durationMinutes(row.started_at, row.ended_at, now),
    invoiced: row.invoice_id !== null,
    locked: row.invoice_status === "sent",
    originalStartedAt: row.original_started_at?.toISOString() ?? null,
  };
}

async function getClientRateForProject(
  pool: Pool,
  workspaceId: string,
  projectId: string | null,
): Promise<number | null> {
  if (!projectId) return null;

  const result = await pool.query<{ default_rate: string }>(
    `
      SELECT c.default_rate
      FROM projects p
      JOIN clients c ON c.id = p.client_id
      WHERE p.id = $1 AND p.workspace_id = $2
    `,
    [projectId, workspaceId],
  );

  return result.rows[0] ? Number(result.rows[0].default_rate) : null;
}

function computeAmount(durationMins: number, hourlyRate: number): number {
  const hours = durationMins / 60;
  return Math.round(hours * hourlyRate * 100) / 100;
}

async function computeStoredAmount(
  pool: Pool,
  workspaceId: string,
  row: TimeEntryRow,
): Promise<number | null> {
  if (!row.ended_at) return null;

  const rate = await getClientRateForProject(pool, workspaceId, row.project_id);
  if (rate === null) return null;

  const mins = durationMinutes(row.started_at, row.ended_at);
  return computeAmount(mins, rate);
}

async function isProjectInWorkspace(
  pool: Pool,
  workspaceId: string,
  projectId: string,
): Promise<boolean> {
  const result = await pool.query(
    "SELECT id FROM projects WHERE id = $1 AND workspace_id = $2",
    [projectId, workspaceId],
  );
  return Boolean(result.rows[0]);
}

async function validateProjectId(
  pool: Pool,
  workspaceId: string,
  projectId: string | null | undefined,
): Promise<"ok" | "invalid_project"> {
  if (!projectId) return "ok";
  return (await isProjectInWorkspace(pool, workspaceId, projectId))
    ? "ok"
    : "invalid_project";
}

async function getTimeEntryRow(
  pool: Pool,
  workspaceId: string,
  entryId: string,
): Promise<TimeEntryRow | null> {
  const result = await pool.query<TimeEntryRow>(
    `
      SELECT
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
      FROM time_entries
      WHERE id = $1 AND workspace_id = $2
    `,
    [entryId, workspaceId],
  );

  return result.rows[0] ?? null;
}

async function isTimeEntryLockedBySentInvoice(
  pool: Pool,
  workspaceId: string,
  invoiceId: string | null,
): Promise<boolean> {
  if (!invoiceId) return false;
  const result = await pool.query<{ status: string }>(
    `
      SELECT status
      FROM invoices
      WHERE id = $1 AND workspace_id = $2
    `,
    [invoiceId, workspaceId],
  );
  return result.rows[0]?.status === "sent";
}

export async function startTimer(
  pool: Pool,
  workspaceId: string,
  input: StartTimerInput,
): Promise<TimeEntry | "invalid_project" | "invalid_started_at"> {
  const projectCheck = await validateProjectId(pool, workspaceId, input.projectId);
  if (projectCheck === "invalid_project") return "invalid_project";

  let startedAt = new Date();
  if (input.startedAt !== undefined) {
    startedAt = new Date(input.startedAt);
    if (Number.isNaN(startedAt.getTime())) {
      return "invalid_started_at";
    }
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const running = await client.query<TimeEntryRow>(
      `
        SELECT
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
        FROM time_entries
        WHERE workspace_id = $1 AND ended_at IS NULL
        FOR UPDATE
      `,
      [workspaceId],
    );

    if (running.rows[0]) {
      const current = running.rows[0];
      const stopped = await client.query<TimeEntryRow>(
        `
          UPDATE time_entries
          SET ended_at = now(), updated_at = now()
          WHERE id = $1 AND workspace_id = $2
          RETURNING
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
        `,
        [current.id, workspaceId],
      );
      const stoppedRow = stopped.rows[0]!;
      const amount = await computeStoredAmount(pool, workspaceId, stoppedRow);
      await client.query(
        `
          UPDATE time_entries
          SET amount = $3, updated_at = now()
          WHERE id = $1 AND workspace_id = $2
        `,
        [current.id, workspaceId, amount],
      );
    }

    const result = await client.query<TimeEntryRow>(
      `
        INSERT INTO time_entries (
          workspace_id,
          project_id,
          started_at,
          description
        )
        VALUES ($1, $2, $3, $4)
        RETURNING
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
      `,
      [
        workspaceId,
        input.projectId ?? null,
        startedAt,
        input.description?.trim() || null,
      ],
    );

    await client.query("COMMIT");
    return rowToTimeEntry(result.rows[0]!);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getRunningTimer(
  pool: Pool,
  workspaceId: string,
): Promise<TimeEntry | null> {
  const result = await pool.query<TimeEntryRow>(
    `
      SELECT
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
      FROM time_entries
      WHERE workspace_id = $1 AND ended_at IS NULL
      LIMIT 1
    `,
    [workspaceId],
  );

  return result.rows[0] ? rowToTimeEntry(result.rows[0]) : null;
}

export async function stopTimer(
  pool: Pool,
  workspaceId: string,
  entryId: string,
  input: StopTimerInput,
): Promise<TimeEntry | "not_found" | "not_running" | "invalid_range"> {
  const row = await getTimeEntryRow(pool, workspaceId, entryId);
  if (!row) return "not_found";
  if (row.ended_at) return "not_running";

  const endedAt = input.endedAt ? new Date(input.endedAt) : new Date();
  if (endedAt <= row.started_at) {
    return "invalid_range";
  }

  const description =
    input.description !== undefined
      ? input.description?.trim() || null
      : row.description;

  const updatedRow: TimeEntryRow = {
    ...row,
    ended_at: endedAt,
    description,
  };
  const amount = await computeStoredAmount(pool, workspaceId, updatedRow);

  const result = await pool.query<TimeEntryRow>(
    `
      UPDATE time_entries
      SET
        ended_at = $3,
        description = $4,
        amount = $5,
        updated_at = now()
      WHERE id = $1 AND workspace_id = $2 AND ended_at IS NULL
      RETURNING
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
    `,
    [entryId, workspaceId, endedAt, description, amount],
  );

  if (!result.rows[0]) return "not_running";
  return rowToTimeEntry(result.rows[0]);
}

export async function createManualEntry(
  pool: Pool,
  workspaceId: string,
  input: CreateManualEntryInput,
): Promise<TimeEntry | "invalid_range" | "invalid_project"> {
  const projectCheck = await validateProjectId(pool, workspaceId, input.projectId);
  if (projectCheck === "invalid_project") return "invalid_project";

  const startedAt = new Date(input.startedAt);
  const endedAt = new Date(input.endedAt);

  if (endedAt <= startedAt) {
    return "invalid_range";
  }

  const row: TimeEntryRow = {
    id: "",
    project_id: input.projectId ?? null,
    started_at: startedAt,
    ended_at: endedAt,
    description: input.description?.trim() || null,
    tags: input.tags ?? [],
    billable: input.billable ?? true,
    amount: null,
    invoice_id: null,
    original_started_at: null,
  };
  const amount = await computeStoredAmount(pool, workspaceId, row);

  const result = await pool.query<TimeEntryRow>(
    `
      INSERT INTO time_entries (
        workspace_id,
        project_id,
        started_at,
        ended_at,
        description,
        tags,
        billable,
        amount
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING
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
    `,
    [
      workspaceId,
      input.projectId ?? null,
      startedAt,
      endedAt,
      input.description?.trim() || null,
      input.tags ?? [],
      input.billable ?? true,
      amount,
    ],
  );

  return rowToTimeEntry(result.rows[0]!);
}

export async function listTrackerTimeEntries(
  pool: Pool,
  workspaceId: string,
  limit: number,
): Promise<TimeEntry[]> {
  const result = await pool.query<TimeEntryRow>(
    `
      SELECT
        te.id,
        te.project_id,
        te.started_at,
        te.ended_at,
        te.description,
        te.tags,
        te.billable,
        te.amount,
        te.invoice_id,
        te.original_started_at,
        i.status AS invoice_status
      FROM time_entries te
      LEFT JOIN invoices i ON i.id = te.invoice_id
      WHERE te.workspace_id = $1
      ORDER BY te.started_at DESC
      LIMIT $2
    `,
    [workspaceId, limit],
  );

  return result.rows.map((row) => rowToTimeEntry(row));
}

export async function listTimeEntriesForDate(
  pool: Pool,
  workspaceId: string,
  date: string,
  timeZone: string,
): Promise<TimeEntry[]> {
  const result = await pool.query<TimeEntryRow>(
    `
      SELECT
        te.id,
        te.project_id,
        te.started_at,
        te.ended_at,
        te.description,
        te.tags,
        te.billable,
        te.amount,
        te.invoice_id,
        te.original_started_at,
        i.status AS invoice_status
      FROM time_entries te
      LEFT JOIN invoices i ON i.id = te.invoice_id
      WHERE te.workspace_id = $1
        AND ((te.started_at AT TIME ZONE $3)::date <= $2::date)
        AND (te.ended_at IS NULL OR (te.ended_at AT TIME ZONE $3)::date >= $2::date)
      ORDER BY te.started_at ASC
    `,
    [workspaceId, date, timeZone],
  );

  return result.rows.map((row) => rowToTimeEntry(row));
}

export async function listTimeEntriesForDateRange(
  pool: Pool,
  workspaceId: string,
  from: string,
  to: string,
  timeZone: string,
): Promise<TimeEntry[]> {
  const result = await pool.query<TimeEntryRow>(
    `
      SELECT
        te.id,
        te.project_id,
        te.started_at,
        te.ended_at,
        te.description,
        te.tags,
        te.billable,
        te.amount,
        te.invoice_id,
        te.original_started_at,
        i.status AS invoice_status
      FROM time_entries te
      LEFT JOIN invoices i ON i.id = te.invoice_id
      WHERE te.workspace_id = $1
        AND ((te.started_at AT TIME ZONE $4)::date >= $2::date)
        AND ((te.started_at AT TIME ZONE $4)::date <= $3::date)
      ORDER BY te.started_at ASC
    `,
    [workspaceId, from, to, timeZone],
  );

  return result.rows.map((row) => rowToTimeEntry(row));
}

type MonthReadinessEntryRow = TimeEntryRow & {
  client_id: string | null;
};

export type MonthReadinessEntryRecord = {
  id: string;
  clientId: string | null;
  startedAt: string;
  endedAt: string | null;
  amount: number | null;
  billable: boolean;
  billableComplete: boolean;
  invoiced: boolean;
  description: string | null;
};

export async function listMonthReadinessEntriesForRange(
  pool: Pool,
  workspaceId: string,
  from: string,
  to: string,
  timeZone: string,
): Promise<MonthReadinessEntryRecord[]> {
  const result = await pool.query<MonthReadinessEntryRow>(
    `
      SELECT
        te.id,
        te.project_id,
        p.client_id,
        te.started_at,
        te.ended_at,
        te.description,
        te.tags,
        te.billable,
        te.amount,
        te.invoice_id,
        te.original_started_at,
        i.status AS invoice_status
      FROM time_entries te
      LEFT JOIN projects p ON p.id = te.project_id
      LEFT JOIN invoices i ON i.id = te.invoice_id
      WHERE te.workspace_id = $1
        AND ((te.started_at AT TIME ZONE $4)::date >= $2::date)
        AND ((te.started_at AT TIME ZONE $4)::date <= $3::date)
      ORDER BY te.started_at ASC
    `,
    [workspaceId, from, to, timeZone],
  );

  return result.rows.map((row) => {
    const entry = rowToTimeEntry(row);
    return {
      id: entry.id,
      clientId: row.client_id,
      startedAt: entry.startedAt,
      endedAt: entry.endedAt,
      amount: entry.amount,
      billable: entry.billable,
      billableComplete: entry.billableComplete,
      invoiced: entry.invoiced,
      description: entry.description,
    };
  });
}

const DESCRIPTION_SUGGESTION_LIMIT = 10;
const RECENT_DESCRIPTION_SUGGESTION_LIMIT = 3;

export async function listDescriptionSuggestions(
  pool: Pool,
  workspaceId: string,
  query: string,
): Promise<DescriptionSuggestion[]> {
  const trimmedQuery = query.trim();
  const limit = trimmedQuery
    ? DESCRIPTION_SUGGESTION_LIMIT
    : RECENT_DESCRIPTION_SUGGESTION_LIMIT;

  const result = await pool.query<{ description: string; project_id: string | null }>(
    `
      WITH ranked AS (
        SELECT
          trim(description) AS description,
          project_id,
          started_at,
          ROW_NUMBER() OVER (
            PARTITION BY LOWER(trim(description))
            ORDER BY started_at DESC
          ) AS rn
        FROM time_entries
        WHERE workspace_id = $1
          AND description IS NOT NULL
          AND trim(description) <> ''
          AND (
            $2 = ''
            OR trim(description) ILIKE '%' || $2 || '%'
          )
      )
      SELECT description, project_id
      FROM ranked
      WHERE rn = 1
      ORDER BY started_at DESC
      LIMIT $3
    `,
    [workspaceId, trimmedQuery, limit],
  );

  return result.rows.map((row) => ({
    description: row.description,
    projectId: row.project_id,
  }));
}

export async function updateTimeEntry(
  pool: Pool,
  workspaceId: string,
  entryId: string,
  input: UpdateTimeEntryInput,
): Promise<TimeEntry | null | "invoiced" | "invalid_project" | "invalid_range" | "cannot_reopen"> {
  const existing = await getTimeEntryRow(pool, workspaceId, entryId);
  if (!existing) return null;
  if (await isTimeEntryLockedBySentInvoice(pool, workspaceId, existing.invoice_id)) {
    return "invoiced";
  }

  if (input.projectId) {
    const projectCheck = await validateProjectId(pool, workspaceId, input.projectId);
    if (projectCheck === "invalid_project") return "invalid_project";
  }

  if (input.endedAt === null && existing.ended_at !== null) {
    return "cannot_reopen";
  }

  const assignments: string[] = [];
  const values: unknown[] = [entryId, workspaceId];

  const addField = (column: string, value: unknown) => {
    values.push(value);
    assignments.push(`${column} = $${values.length}`);
  };

  if (input.projectId !== undefined) addField("project_id", input.projectId);
  if (input.startedAt !== undefined) addField("started_at", new Date(input.startedAt));
  if (input.endedAt !== undefined) {
    addField("ended_at", input.endedAt ? new Date(input.endedAt) : null);
  }
  if (input.description !== undefined) {
    addField("description", input.description?.trim() || null);
  }
  if (input.tags !== undefined) addField("tags", input.tags);
  if (input.billable !== undefined) addField("billable", input.billable);

  if (assignments.length === 0) {
    return rowToTimeEntry(existing);
  }

  const nextStartedAt =
    input.startedAt !== undefined ? new Date(input.startedAt) : existing.started_at;
  const nextEndedAt =
    input.endedAt !== undefined
      ? input.endedAt
        ? new Date(input.endedAt)
        : null
      : existing.ended_at;

  if (nextEndedAt && nextEndedAt <= nextStartedAt) {
    return "invalid_range";
  }

  assignments.push("updated_at = now()");

  const result = await pool.query<TimeEntryRow>(
    `
      UPDATE time_entries
      SET ${assignments.join(", ")}
      WHERE id = $1 AND workspace_id = $2
      RETURNING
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
    `,
    values,
  );

  if (!result.rows[0]) return null;

  const updated = result.rows[0];
  if (updated.ended_at) {
    const amount = await computeStoredAmount(pool, workspaceId, updated);
    const withAmount = await pool.query<TimeEntryRow>(
      `
        UPDATE time_entries
        SET amount = $3, updated_at = now()
        WHERE id = $1 AND workspace_id = $2
        RETURNING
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
      `,
      [entryId, workspaceId, amount],
    );
    return rowToTimeEntry(withAmount.rows[0]!);
  }

  return rowToTimeEntry(updated);
}

export async function deleteTimeEntry(
  pool: Pool,
  workspaceId: string,
  entryId: string,
): Promise<"deleted" | "not_found" | "invoiced"> {
  const existing = await getTimeEntryRow(pool, workspaceId, entryId);
  if (!existing) return "not_found";
  if (await isTimeEntryLockedBySentInvoice(pool, workspaceId, existing.invoice_id)) {
    return "invoiced";
  }

  await pool.query(
    "DELETE FROM time_entries WHERE id = $1 AND workspace_id = $2",
    [entryId, workspaceId],
  );
  return "deleted";
}

export type SplitTimeEntryResult =
  | { first: TimeEntry; second: TimeEntry }
  | "not_found"
  | "running"
  | "invoiced"
  | "invalid_split_at";

/** Split inside an existing transaction (caller owns BEGIN/COMMIT). */
export async function splitTimeEntryWithClient(
  client: PoolClient,
  pool: Pool,
  workspaceId: string,
  entryId: string,
  splitAtIso: string,
): Promise<SplitTimeEntryResult> {
  const locked = await client.query<TimeEntryRow>(
    `
      SELECT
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
      FROM time_entries
      WHERE id = $1 AND workspace_id = $2
      FOR UPDATE
    `,
    [entryId, workspaceId],
  );

  const existing = locked.rows[0];
  if (!existing) {
    return "not_found";
  }

  const rejection = splitRejectionReason({
    isRunning: existing.ended_at === null,
    invoiced: existing.invoice_id !== null,
    startedAt: existing.started_at.toISOString(),
    endedAt: existing.ended_at?.toISOString() ?? null,
    splitAt: splitAtIso,
  });
  if (rejection) {
    return rejection;
  }

  const splitAt = new Date(splitAtIso);
  const originalEndedAt = existing.ended_at!;

  const firstDraft: TimeEntryRow = {
    ...existing,
    ended_at: splitAt,
  };
  const firstAmount = await computeStoredAmount(pool, workspaceId, firstDraft);

  const firstResult = await client.query<TimeEntryRow>(
    `
      UPDATE time_entries
      SET
        ended_at = $3,
        amount = $4,
        updated_at = now()
      WHERE id = $1 AND workspace_id = $2
      RETURNING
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
    `,
    [entryId, workspaceId, splitAt, firstAmount],
  );

  const secondDraft: TimeEntryRow = {
    id: "",
    project_id: existing.project_id,
    started_at: splitAt,
    ended_at: originalEndedAt,
    description: existing.description,
    tags: existing.tags ?? [],
    billable: existing.billable,
    amount: null,
    invoice_id: null,
    original_started_at: null,
  };
  const secondAmount = await computeStoredAmount(pool, workspaceId, secondDraft);

  const secondResult = await client.query<TimeEntryRow>(
    `
      INSERT INTO time_entries (
        workspace_id,
        project_id,
        started_at,
        ended_at,
        description,
        tags,
        billable,
        amount
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING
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
    `,
    [
      workspaceId,
      existing.project_id,
      splitAt,
      originalEndedAt,
      existing.description,
      existing.tags ?? [],
      existing.billable,
      secondAmount,
    ],
  );

  return {
    first: rowToTimeEntry(firstResult.rows[0]!),
    second: rowToTimeEntry(secondResult.rows[0]!),
  };
}

export async function splitTimeEntry(
  pool: Pool,
  workspaceId: string,
  entryId: string,
  splitAtIso: string,
): Promise<SplitTimeEntryResult> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await splitTimeEntryWithClient(
      client,
      pool,
      workspaceId,
      entryId,
      splitAtIso,
    );
    if (typeof result === "string") {
      await client.query("ROLLBACK");
      return result;
    }
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function listTimeEntriesByIds(
  pool: Pool,
  workspaceId: string,
  entryIds: string[],
): Promise<TimeEntry[]> {
  if (entryIds.length === 0) return [];
  const result = await pool.query<TimeEntryRow>(
    `
      SELECT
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
      FROM time_entries
      WHERE workspace_id = $1 AND id = ANY($2::uuid[])
    `,
    [workspaceId, entryIds],
  );
  const byId = new Map(
    result.rows.map((row) => [row.id, rowToTimeEntry(row)] as const),
  );
  return entryIds
    .map((id) => byId.get(id))
    .filter((entry): entry is TimeEntry => entry !== undefined);
}

export type RemergeSplitResult =
  | { remerged: true; entry: TimeEntry }
  | { remerged: false; reason: "not_found" | "invoiced" | "running" | "edited" };

/** Re-merge Split halves after Undo when neither half was edited. */
export async function remergeSplitHalves(
  pool: Pool,
  workspaceId: string,
  stayId: string,
  moveId: string,
): Promise<RemergeSplitResult> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const locked = await client.query<TimeEntryRow>(
      `
        SELECT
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
        FROM time_entries
        WHERE workspace_id = $1 AND id = ANY($2::uuid[])
        FOR UPDATE
      `,
      [workspaceId, [stayId, moveId]],
    );

    const stay = locked.rows.find((row) => row.id === stayId);
    const moved = locked.rows.find((row) => row.id === moveId);
    if (!stay || !moved) {
      await client.query("ROLLBACK");
      return { remerged: false, reason: "not_found" };
    }
    if (stay.invoice_id !== null || moved.invoice_id !== null) {
      await client.query("ROLLBACK");
      return { remerged: false, reason: "invoiced" };
    }
    if (stay.ended_at === null || moved.ended_at === null) {
      await client.query("ROLLBACK");
      return { remerged: false, reason: "running" };
    }

    const allowed = canRemergeSplitHalves(
      {
        id: stay.id,
        projectId: stay.project_id,
        description: stay.description,
        tags: stay.tags ?? [],
        billable: stay.billable,
        startedAt: stay.started_at.toISOString(),
        endedAt: stay.ended_at.toISOString(),
      },
      {
        id: moved.id,
        projectId: moved.project_id,
        description: moved.description,
        tags: moved.tags ?? [],
        billable: moved.billable,
        startedAt: moved.started_at.toISOString(),
        endedAt: moved.ended_at.toISOString(),
      },
    );
    if (!allowed) {
      await client.query("ROLLBACK");
      return { remerged: false, reason: "edited" };
    }

    const mergedEnd = moved.ended_at;
    const draft: TimeEntryRow = { ...stay, ended_at: mergedEnd };
    const amount = await computeStoredAmount(pool, workspaceId, draft);

    const updated = await client.query<TimeEntryRow>(
      `
        UPDATE time_entries
        SET
          ended_at = $3,
          amount = $4,
          updated_at = now()
        WHERE id = $1 AND workspace_id = $2
        RETURNING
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
      `,
      [stayId, workspaceId, mergedEnd, amount],
    );

    await client.query(
      "DELETE FROM time_entries WHERE id = $1 AND workspace_id = $2",
      [moveId, workspaceId],
    );

    await client.query("COMMIT");
    return { remerged: true, entry: rowToTimeEntry(updated.rows[0]!) };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
