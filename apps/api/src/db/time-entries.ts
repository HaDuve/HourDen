import type {
  CreateManualEntryInput,
  DescriptionSuggestion,
  StartTimerInput,
  StopTimerInput,
  TimeEntry,
  UpdateTimeEntryInput,
} from "@hourden/domain";
import type { Pool } from "pg";

type TimeEntryRow = {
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

function rowToTimeEntry(row: TimeEntryRow, now = new Date()): TimeEntry {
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
  pool: Pool,
  workspaceId: string,
  entryIds: string[],
): Promise<MoveEntryPlanRow[]> {
  if (entryIds.length === 0) return [];
  const result = await pool.query<{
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

export async function applyBatchMoveToNextPeriod(
  pool: Pool,
  workspaceId: string,
  moves: Array<{
    id: string;
    startedAt: string;
    endedAt: string;
    originalStartedAt: string;
  }>,
): Promise<AppliedMoveSnapshot[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const applied: AppliedMoveSnapshot[] = [];

    for (const move of moves) {
      const existing = await client.query<TimeEntryRow>(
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
        [move.id, workspaceId],
      );
      const row = existing.rows[0];
      if (!row || row.ended_at === null || row.invoice_id !== null) {
        await client.query("ROLLBACK");
        throw new Error("move_validation_failed");
      }

      const previousStartedAt = row.started_at.toISOString();
      const previousEndedAt = row.ended_at.toISOString();
      const previousOriginalStartedAt =
        row.original_started_at?.toISOString() ?? null;

      const updated = await client.query<TimeEntryRow>(
        `
          UPDATE time_entries
          SET
            started_at = $3,
            ended_at = $4,
            original_started_at = $5,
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
        [
          move.id,
          workspaceId,
          new Date(move.startedAt),
          new Date(move.endedAt),
          new Date(move.originalStartedAt),
        ],
      );

      const next = updated.rows[0]!;
      const amount = await computeStoredAmount(pool, workspaceId, next);
      const withAmount = await client.query<TimeEntryRow>(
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
        [move.id, workspaceId, amount],
      );

      applied.push({
        id: move.id,
        previousStartedAt,
        previousEndedAt,
        previousOriginalStartedAt,
        entry: rowToTimeEntry(withAmount.rows[0]!),
      });
    }

    await client.query("COMMIT");
    return applied;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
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
): Promise<TimeEntry[] | "not_found" | "invoiced" | "running"> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const entries: TimeEntry[] = [];

    for (const restore of restores) {
      const existing = await client.query<TimeEntryRow>(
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
        [restore.id, workspaceId],
      );
      const row = existing.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return "not_found";
      }
      if (row.invoice_id !== null) {
        await client.query("ROLLBACK");
        return "invoiced";
      }
      if (row.ended_at === null) {
        await client.query("ROLLBACK");
        return "running";
      }

      const updated = await client.query<TimeEntryRow>(
        `
          UPDATE time_entries
          SET
            started_at = $3,
            ended_at = $4,
            original_started_at = $5,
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
        [
          restore.id,
          workspaceId,
          new Date(restore.startedAt),
          new Date(restore.endedAt),
          restore.originalStartedAt ? new Date(restore.originalStartedAt) : null,
        ],
      );

      const next = updated.rows[0]!;
      const amount = await computeStoredAmount(pool, workspaceId, next);
      const withAmount = await client.query<TimeEntryRow>(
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
        [restore.id, workspaceId, amount],
      );
      entries.push(rowToTimeEntry(withAmount.rows[0]!));
    }

    await client.query("COMMIT");
    return entries;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function moveEntriesBack(
  pool: Pool,
  workspaceId: string,
  entryIds: string[],
): Promise<TimeEntry[] | "not_found" | "invoiced" | "not_moved" | "running"> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const entries: TimeEntry[] = [];

    for (const entryId of entryIds) {
      const existing = await client.query<TimeEntryRow>(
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
      const row = existing.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return "not_found";
      }
      if (row.invoice_id !== null) {
        await client.query("ROLLBACK");
        return "invoiced";
      }
      if (row.ended_at === null) {
        await client.query("ROLLBACK");
        return "running";
      }
      if (!row.original_started_at) {
        await client.query("ROLLBACK");
        return "not_moved";
      }

      const durationMs = row.ended_at.getTime() - row.started_at.getTime();
      const restoredStart = row.original_started_at;
      const restoredEnd = new Date(restoredStart.getTime() + durationMs);

      const updated = await client.query<TimeEntryRow>(
        `
          UPDATE time_entries
          SET
            started_at = $3,
            ended_at = $4,
            original_started_at = NULL,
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
        [entryId, workspaceId, restoredStart, restoredEnd],
      );

      const next = updated.rows[0]!;
      const amount = await computeStoredAmount(pool, workspaceId, next);
      const withAmount = await client.query<TimeEntryRow>(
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
      entries.push(rowToTimeEntry(withAmount.rows[0]!));
    }

    await client.query("COMMIT");
    return entries;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
