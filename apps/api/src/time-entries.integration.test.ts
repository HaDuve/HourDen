import { DEFAULT_WORKSPACE_ID, toLocalDateKey } from "@hourden/domain";
import { expect, it } from "vitest";
import { createApp } from "./app.js";
import { withSessionCookie } from "./test/auth-helper.js";
import { describeWithAuthenticatedWorkspace } from "./test/describe-with-live-api.js";
import { readNextSseEvent } from "./test/sse-helper.js";
import { getWorkspaceCalendarTimezone } from "./db/workspaces.js";

async function createClient(
  app: ReturnType<typeof createApp>,
  name: string,
  defaultRate = 60,
) {
  const res = await app.request("/api/clients", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, defaultRate }),
  });
  return res.json() as Promise<{ id: string; name: string; defaultRate: number }>;
}

async function createProject(
  app: ReturnType<typeof createApp>,
  clientId: string,
  name: string,
) {
  const res = await app.request("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clientId, name }),
  });
  return res.json() as Promise<{ id: string; clientId: string; name: string }>;
}

describeWithAuthenticatedWorkspace("Time Entry API", (getWorkspace) => {
  it("starts a Running Timer with no end time", async () => {
    const res = await getWorkspace().app.request("/api/time-entries/timer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(201);
    const entry = await res.json();
    expect(entry).toMatchObject({
      projectId: null,
      description: null,
      endedAt: null,
      isRunning: true,
      billableComplete: false,
      amount: null,
      invoiced: false,
      locked: false,
    });
    expect(entry.startedAt).toBeTruthy();
    expect(entry.durationMinutes).toBeGreaterThanOrEqual(0);
  });

  it("starts a Running Timer with an explicit startedAt", async () => {
    const startedAt = "2026-07-02T08:00:00.000Z";
    const res = await getWorkspace().app.request("/api/time-entries/timer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ startedAt, description: "Backdated start" }),
    });

    expect(res.status).toBe(201);
    const entry = await res.json();
    expect(entry).toMatchObject({
      description: "Backdated start",
      startedAt,
      endedAt: null,
      isRunning: true,
    });
  });

  it("rejects starting a Running Timer with an invalid startedAt", async () => {
    const res = await getWorkspace().app.request("/api/time-entries/timer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ startedAt: "not-a-date" }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "startedAt is invalid" });
  });

  it("publishes timer-changed when a Running Timer is started", async () => {
    const streamRes = await getWorkspace().app.request(
      "/api/events",
      withSessionCookie({}, getWorkspace().sessionCookie),
    );
    expect(streamRes.status).toBe(200);

    const reader = streamRes.body?.getReader();
    if (!reader) {
      throw new Error("Expected SSE response body");
    }

    const startRes = await getWorkspace().app.request("/api/time-entries/timer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ description: "Remote start" }),
    });
    expect(startRes.status).toBe(201);

    const event = await readNextSseEvent(reader);
    expect(event.event).toBe("timer-changed");

    await reader.cancel();
  });

  it("stops the current Running Timer when starting another (one-active invariant)", async () => {
    const first = await (
      await getWorkspace().app.request("/api/time-entries/timer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: "First task" }),
      })
    ).json();

    const secondRes = await getWorkspace().app.request("/api/time-entries/timer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ description: "Second task" }),
    });
    expect(secondRes.status).toBe(201);
    const second = await secondRes.json();
    expect(second.isRunning).toBe(true);

    const runningRes = await getWorkspace().app.request("/api/time-entries/running");
    const { entry: running } = await runningRes.json();
    expect(running.id).toBe(second.id);

    const today = first.startedAt.slice(0, 10);
    const { entries } = await (
      await getWorkspace().app.request(`/api/time-entries?date=${today}`)
    ).json();
    const stoppedFirst = entries.find((e: { id: string }) => e.id === first.id);
    expect(stoppedFirst.isRunning).toBe(false);
    expect(stoppedFirst.endedAt).toBeTruthy();
  });

  it("allows a bare timer start without Project or Description", async () => {
    const started = await (
      await getWorkspace().app.request("/api/time-entries/timer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    ).json();

    expect(started.projectId).toBeNull();
    expect(started.description).toBeNull();

    const labeled = await (
      await getWorkspace().app.request(`/api/time-entries/${started.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: "Labeled after start",
          projectId: (await createProject(getWorkspace().app, (await createClient(getWorkspace().app, "Bandao")).id, "Ondojo")).id,
        }),
      })
    ).json();

    expect(labeled.description).toBe("Labeled after start");
    expect(labeled.projectId).toBeTruthy();
  });

  it("requires a Description before a stopped entry is billable-complete", async () => {
    const started = await (
      await getWorkspace().app.request("/api/time-entries/timer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    ).json();

    const stopped = await (
      await getWorkspace().app.request(`/api/time-entries/${started.id}/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    ).json();

    expect(stopped.endedAt).toBeTruthy();
    expect(stopped.billableComplete).toBe(false);

    const completed = await (
      await getWorkspace().app.request(`/api/time-entries/${started.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: "Development work" }),
      })
    ).json();

    expect(completed.billableComplete).toBe(true);
  });

  it("rejects stopping a Running Timer when endedAt is not after startedAt", async () => {
    const started = await (
      await getWorkspace().app.request("/api/time-entries/timer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ startedAt: "2026-07-02T10:00:00.000Z" }),
      })
    ).json();

    const res = await getWorkspace().app.request(`/api/time-entries/${started.id}/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endedAt: "2026-07-02T09:00:00.000Z" }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "endedAt must be after startedAt" });

    const runningRes = await getWorkspace().app.request("/api/time-entries/running");
    const { entry: running } = await runningRes.json();
    expect(running.id).toBe(started.id);
  });

  it("rejects a Project from another workspace", async () => {
    const otherWorkspaceId = "b0000000-0000-4000-8000-000000000002";
    await getWorkspace().pool.query(
      "INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
      [otherWorkspaceId, "Other Workspace"],
    );
    const foreignClient = await getWorkspace().pool.query<{ id: string }>(
      `
        INSERT INTO clients (workspace_id, name, default_rate)
        VALUES ($1, 'Foreign Client', 50)
        RETURNING id
      `,
      [otherWorkspaceId],
    );
    const foreignProject = await getWorkspace().pool.query<{ id: string }>(
      `
        INSERT INTO projects (workspace_id, client_id, name)
        VALUES ($1, $2, 'Foreign Project')
        RETURNING id
      `,
      [otherWorkspaceId, foreignClient.rows[0]!.id],
    );
    const foreignProjectId = foreignProject.rows[0]!.id;

    const timerRes = await getWorkspace().app.request("/api/time-entries/timer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: foreignProjectId }),
    });
    expect(timerRes.status).toBe(404);

    const manualRes = await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: foreignProjectId,
        startedAt: "2026-07-02T08:00:00.000Z",
        endedAt: "2026-07-02T09:00:00.000Z",
        description: "Foreign project work",
      }),
    });
    expect(manualRes.status).toBe(404);

    const local = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startedAt: "2026-07-02T08:00:00.000Z",
          endedAt: "2026-07-02T09:00:00.000Z",
          description: "Local entry",
        }),
      })
    ).json();

    const patchRes = await getWorkspace().app.request(`/api/time-entries/${local.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: foreignProjectId }),
    });
    expect(patchRes.status).toBe(404);
  });

  it("includes an overnight running timer on today's list", async () => {
    const { DEFAULT_WORKSPACE_ID } = await import("@hourden/domain");
    await getWorkspace().pool.query(
      `
        INSERT INTO time_entries (workspace_id, started_at, description)
        VALUES ($1, $2, 'Overnight work')
      `,
      [DEFAULT_WORKSPACE_ID, "2026-07-01T22:00:00.000Z"],
    );

    const listRes = await getWorkspace().app.request("/api/time-entries?date=2026-07-02");
    expect(listRes.status).toBe(200);
    const { entries } = await listRes.json();

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      description: "Overnight work",
      isRunning: true,
    });
  });

  it("rejects reopening a stopped entry as running", async () => {
    const created = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startedAt: "2026-07-02T08:00:00.000Z",
          endedAt: "2026-07-02T09:00:00.000Z",
          description: "Completed work",
        }),
      })
    ).json();

    const res = await getWorkspace().app.request(`/api/time-entries/${created.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endedAt: null }),
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Cannot reopen a stopped Time Entry",
    });
  });

  it("rejects PATCH when endedAt is not after startedAt", async () => {
    const created = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startedAt: "2026-07-02T10:00:00.000Z",
          endedAt: "2026-07-02T11:00:00.000Z",
          description: "Completed work",
        }),
      })
    ).json();

    const res = await getWorkspace().app.request(`/api/time-entries/${created.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endedAt: "2026-07-02T09:00:00.000Z",
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "endedAt must be after startedAt",
    });
  });

  it("computes amount from the Client rate for a completed entry", async () => {
    const client = await createClient(getWorkspace().app, "Bandao", 60);
    const project = await createProject(getWorkspace().app, client.id, "Ondojo");

    const startedAt = "2026-07-02T09:00:00.000Z";
    const endedAt = "2026-07-02T10:30:00.000Z";

    const res = await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: project.id,
        startedAt,
        endedAt,
        description: "Feature work",
      }),
    });

    expect(res.status).toBe(201);
    const entry = await res.json();
    expect(entry.durationMinutes).toBe(90);
    expect(entry.amount).toBe(90);
    expect(entry.billableComplete).toBe(true);
  });

  it("creates a Manual Entry with explicit start and end", async () => {
    const startedAt = "2026-07-02T14:00:00.000Z";
    const endedAt = "2026-07-02T15:00:00.000Z";

    const res = await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        startedAt,
        endedAt,
        description: "Backfilled meeting",
        tags: ["Communication"],
      }),
    });

    expect(res.status).toBe(201);
    const entry = await res.json();
    expect(entry).toMatchObject({
      startedAt,
      endedAt,
      description: "Backfilled meeting",
      tags: ["Communication"],
      isRunning: false,
      billableComplete: true,
    });
  });

  it("allows editing and deleting non-invoiced entries", async () => {
    const created = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startedAt: "2026-07-02T08:00:00.000Z",
          endedAt: "2026-07-02T09:00:00.000Z",
          description: "Draft entry",
        }),
      })
    ).json();

    const updated = await (
      await getWorkspace().app.request(`/api/time-entries/${created.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: "Updated entry" }),
      })
    ).json();
    expect(updated.description).toBe("Updated entry");

    const deleteRes = await getWorkspace().app.request(`/api/time-entries/${created.id}`, {
      method: "DELETE",
    });
    expect(deleteRes.status).toBe(204);

    const listRes = await getWorkspace().app.request("/api/time-entries?date=2026-07-02");
    const { entries } = await listRes.json();
    expect(entries.find((e: { id: string }) => e.id === created.id)).toBeUndefined();
  });

  it("blocks editing and deleting invoiced entries", async () => {
    const client = await createClient(getWorkspace().app, "Bandao", 60);
    const created = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startedAt: "2026-07-02T08:00:00.000Z",
          endedAt: "2026-07-02T09:00:00.000Z",
          description: "Invoiced work",
        }),
      })
    ).json();

    const invoice = await getWorkspace().pool.query<{ id: string }>(
      `
        INSERT INTO invoices (
          workspace_id,
          client_id,
          invoice_number,
          period_start,
          period_end,
          invoice_date,
          due_date,
          total_amount,
          total_duration_minutes,
          status
        )
        VALUES ($1, $2, '2026001', '2026-07-01', '2026-07-31', '2026-07-31', '2026-08-14', 60, 60, 'sent')
        RETURNING id
      `,
      [DEFAULT_WORKSPACE_ID, client.id],
    );

    await getWorkspace().pool.query("UPDATE time_entries SET invoice_id = $1 WHERE id = $2", [
      invoice.rows[0]!.id,
      created.id,
    ]);

    const patchRes = await getWorkspace().app.request(`/api/time-entries/${created.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ description: "Changed" }),
    });
    expect(patchRes.status).toBe(409);

    const deleteRes = await getWorkspace().app.request(`/api/time-entries/${created.id}`, {
      method: "DELETE",
    });
    expect(deleteRes.status).toBe(409);
  });

  it("lists tracker entries up to the requested limit, most recent first", async () => {
    for (let day = 1; day <= 3; day += 1) {
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startedAt: `2026-07-0${day}T10:00:00.000Z`,
          endedAt: `2026-07-0${day}T11:00:00.000Z`,
          description: `Work day ${day}`,
        }),
      });
    }

    const listRes = await getWorkspace().app.request("/api/time-entries?limit=50");
    expect(listRes.status).toBe(200);
    const { entries } = await listRes.json();

    expect(entries).toHaveLength(3);
    expect(entries.map((e: { description: string | null }) => e.description)).toEqual([
      "Work day 3",
      "Work day 2",
      "Work day 1",
    ]);
  });

  it("rejects tracker list limits outside 50, 100, and 200", async () => {
    const listRes = await getWorkspace().app.request("/api/time-entries?limit=2");
    expect(listRes.status).toBe(400);
    const body = await listRes.json();
    expect(body.error).toMatch(/limit must be 50, 100, or 200/);
  });

  it("lists entries for a calendar date including a running timer", async () => {
    const running = await (
      await getWorkspace().app.request("/api/time-entries/timer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: "Afternoon timer" }),
      })
    ).json();

    const date = running.startedAt.slice(0, 10);

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        startedAt: `${date}T10:00:00.000Z`,
        endedAt: `${date}T11:00:00.000Z`,
        description: "Morning work",
      }),
    });

    const listRes = await getWorkspace().app.request(`/api/time-entries?date=${date}`);
    expect(listRes.status).toBe(200);
    const { entries } = await listRes.json();

    expect(entries).toHaveLength(2);
    expect(entries.map((e: { description: string | null }) => e.description)).toEqual(
      expect.arrayContaining(["Morning work", "Afternoon timer"]),
    );
    expect(entries.find((e: { id: string }) => e.id === running.id)?.isRunning).toBe(true);
  });

  it("lists entries for a date using the workspace calendar timezone", async () => {
    const workspaceBefore = await getWorkspace().pool.query<{ calendar_timezone: string | null }>(
      "SELECT calendar_timezone FROM workspaces WHERE id = $1",
      [DEFAULT_WORKSPACE_ID],
    );
    const previousTz = workspaceBefore.rows[0]!.calendar_timezone;

    try {
      await getWorkspace().pool.query(
        "UPDATE workspaces SET calendar_timezone = $2 WHERE id = $1",
        [DEFAULT_WORKSPACE_ID, "Europe/Berlin"],
      );

      const bandao = await createClient(getWorkspace().app, "Bandao", 60);
      const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: ondojo.id,
          description: "Late night work",
          startedAt: "2026-05-31T22:30:00.000Z",
          endedAt: "2026-05-31T23:30:00.000Z",
        }),
      });

      const juneList = await getWorkspace().app.request("/api/time-entries?date=2026-06-01");
      const mayList = await getWorkspace().app.request("/api/time-entries?date=2026-05-31");

      expect((await juneList.json()).entries).toHaveLength(1);
      expect((await mayList.json()).entries).toEqual([]);
    } finally {
      await getWorkspace().pool.query(
        "UPDATE workspaces SET calendar_timezone = $2 WHERE id = $1",
        [DEFAULT_WORKSPACE_ID, previousTz],
      );
    }
  });

  it("returns distinct past descriptions matching q with the most recent projectId", async () => {
    const client = await createClient(getWorkspace().app, "Suggest Client");
    const projectA = await createProject(getWorkspace().app, client.id, "Project A");
    const projectB = await createProject(getWorkspace().app, client.id, "Project B");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        description: "Design review",
        startedAt: "2026-01-01T10:00:00.000Z",
        endedAt: "2026-01-01T11:00:00.000Z",
        projectId: projectA.id,
      }),
    });

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        description: "Design review",
        startedAt: "2026-06-01T10:00:00.000Z",
        endedAt: "2026-06-01T11:00:00.000Z",
        projectId: projectB.id,
      }),
    });

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        description: "Code review",
        startedAt: "2026-06-02T10:00:00.000Z",
        endedAt: "2026-06-02T11:00:00.000Z",
        projectId: projectA.id,
      }),
    });

    const res = await getWorkspace().app.request("/api/time-entries/suggestions?q=review");
    expect(res.status).toBe(200);

    const { suggestions } = (await res.json()) as {
      suggestions: Array<{ description: string; projectId: string | null }>;
    };

    expect(suggestions).toEqual([
      { description: "Code review", projectId: projectA.id },
      { description: "Design review", projectId: projectB.id },
    ]);
  });

  it("returns the last 3 distinct descriptions when q is empty", async () => {
    const client = await createClient(getWorkspace().app, "Recent Suggest Client");
    const projectA = await createProject(getWorkspace().app, client.id, "Project A");
    const projectB = await createProject(getWorkspace().app, client.id, "Project B");
    const projectC = await createProject(getWorkspace().app, client.id, "Project C");
    const projectD = await createProject(getWorkspace().app, client.id, "Project D");

    const seed = [
      {
        description: "Oldest work",
        startedAt: "2026-01-01T10:00:00.000Z",
        endedAt: "2026-01-01T11:00:00.000Z",
        projectId: projectA.id,
      },
      {
        description: "Middle work",
        startedAt: "2026-02-01T10:00:00.000Z",
        endedAt: "2026-02-01T11:00:00.000Z",
        projectId: projectB.id,
      },
      {
        description: "Newest work",
        startedAt: "2026-03-01T10:00:00.000Z",
        endedAt: "2026-03-01T11:00:00.000Z",
        projectId: projectC.id,
      },
      {
        description: "Newest work",
        startedAt: "2026-04-01T10:00:00.000Z",
        endedAt: "2026-04-01T11:00:00.000Z",
        projectId: projectD.id,
      },
      {
        description: "Fourth distinct",
        startedAt: "2026-05-01T10:00:00.000Z",
        endedAt: "2026-05-01T11:00:00.000Z",
        projectId: projectA.id,
      },
    ];

    for (const entry of seed) {
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry),
      });
    }

    const res = await getWorkspace().app.request("/api/time-entries/suggestions?q=");
    expect(res.status).toBe(200);

    const { suggestions } = (await res.json()) as {
      suggestions: Array<{ description: string; projectId: string | null }>;
    };

    expect(suggestions).toEqual([
      { description: "Fourth distinct", projectId: projectA.id },
      { description: "Newest work", projectId: projectD.id },
      { description: "Middle work", projectId: projectB.id },
    ]);
  });

  it("caps suggestion results at 10 distinct descriptions", async () => {
    for (let index = 0; index < 12; index += 1) {
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: `Task number ${index}`,
          startedAt: `2026-01-${String(index + 1).padStart(2, "0")}T10:00:00.000Z`,
          endedAt: `2026-01-${String(index + 1).padStart(2, "0")}T11:00:00.000Z`,
        }),
      });
    }

    const res = await getWorkspace().app.request("/api/time-entries/suggestions?q=Task");
    expect(res.status).toBe(200);

    const { suggestions } = (await res.json()) as { suggestions: unknown[] };
    expect(suggestions).toHaveLength(10);
  });

  it("summarizes unbilled Billable Complete amounts for the current calendar month", async () => {
    const { app, pool } = getWorkspace();
    const timeZone = await getWorkspaceCalendarTimezone(pool, DEFAULT_WORKSPACE_ID);
    const today = toLocalDateKey(new Date(), timeZone);
    const client = await createClient(app, "Unbilled Client", 60);
    const project = await createProject(app, client.id, "Unbilled Project");

    const completeRes = await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: project.id,
        description: "Billable work",
        startedAt: `${today}T12:00:00.000Z`,
        endedAt: `${today}T13:00:00.000Z`,
      }),
    });
    expect(completeRes.status).toBe(201);
    const complete = (await completeRes.json()) as { amount: number };

    const incompleteRes = await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: project.id,
        description: "",
        startedAt: `${today}T14:00:00.000Z`,
        endedAt: `${today}T15:00:00.000Z`,
      }),
    });
    expect(incompleteRes.status).toBe(201);

    const res = await app.request("/api/time-entries/unbilled-this-month");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      totalAmount: number;
      incompleteCount: number;
    };

    expect(body.totalAmount).toBe(complete.amount);
    expect(body.incompleteCount).toBe(1);
  });

  it("sums unbilled amounts across each Client's own Billing Period", async () => {
    const { app } = getWorkspace();
    const sliding = await createClient(app, "Sliding Unbilled", 85);
    await app.request(`/api/clients/${sliding.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        legalName: "Sliding GmbH",
        addressLine1: "Main 1",
        addressLine2: "80000 Munich",
      }),
    });
    const calendar = await createClient(app, "Calendar Unbilled", 100);
    const slidingProject = await createProject(app, sliding.id, "Slide");
    const calendarProject = await createProject(app, calendar.id, "Cal");

    await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: slidingProject.id,
        description: "Prior",
        startedAt: "2026-10-01T10:00:00.000Z",
        endedAt: "2026-10-01T11:00:00.000Z",
      }),
    });
    const prior = await app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: sliding.id,
        from: "2026-09-25",
        to: "2026-10-24",
      }),
    });
    expect(prior.status).toBe(201);

    const slidingEntry = await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: slidingProject.id,
        description: "Open sliding",
        startedAt: "2026-10-27T10:00:00.000Z",
        endedAt: "2026-10-27T11:00:00.000Z",
      }),
    });
    expect(slidingEntry.status).toBe(201);
    const slidingAmount = ((await slidingEntry.json()) as { amount: number }).amount;

    const { pool } = getWorkspace();
    const timeZone = await getWorkspaceCalendarTimezone(pool, DEFAULT_WORKSPACE_ID);
    const today = toLocalDateKey(new Date(), timeZone);
    const calendarEntry = await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: calendarProject.id,
        description: "Calendar open",
        startedAt: `${today}T12:00:00.000Z`,
        endedAt: `${today}T13:00:00.000Z`,
      }),
    });
    expect(calendarEntry.status).toBe(201);
    const calendarAmount = ((await calendarEntry.json()) as { amount: number }).amount;

    const res = await app.request("/api/time-entries/unbilled-this-month");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      totalAmount: number;
      incompleteCount: number;
    };
    expect(body.totalAmount).toBe(
      Math.round((slidingAmount + calendarAmount) * 100) / 100,
    );
  });

  it("batch-moves entries to the next Billing Period atomically with Undo restore", async () => {
    const client = await createClient(getWorkspace().app, "Move Client", 60);
    const project = await createProject(getWorkspace().app, client.id, "Move Project");

    const created = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          description: "Overhours",
          startedAt: "2026-10-15T12:00:00.000Z",
          endedAt: "2026-10-15T14:00:00.000Z",
        }),
      })
    ).json();

    const preview = await getWorkspace().app.request(
      "/api/time-entries/move-to-next-period/preview",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryIds: [created.id] }),
      },
    );
    expect(preview.status).toBe(200);
    const previewBody = await preview.json();
    expect(previewBody.moves).toHaveLength(1);
    expect(previewBody.moves[0].targetPeriod).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });

    const moveRes = await getWorkspace().app.request(
      "/api/time-entries/move-to-next-period",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryIds: [created.id] }),
      },
    );
    expect(moveRes.status).toBe(200);
    const moveBody = await moveRes.json();
    expect(moveBody.entries[0].originalStartedAt).toBe(created.startedAt);
    expect(moveBody.entries[0].startedAt).toBe(moveBody.moves[0].toStartedAt);
    expect(moveBody.moves[0].previousStartedAt).toBe(created.startedAt);

    const undoRes = await getWorkspace().app.request(
      "/api/time-entries/restore-dates",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entries: [
            {
              id: created.id,
              startedAt: moveBody.moves[0].previousStartedAt,
              endedAt: moveBody.moves[0].previousEndedAt,
              originalStartedAt: moveBody.moves[0].previousOriginalStartedAt,
            },
          ],
        }),
      },
    );
    expect(undoRes.status).toBe(200);
    const undone = (await undoRes.json()).entries[0];
    expect(undone.startedAt).toBe(created.startedAt);
    expect(undone.originalStartedAt).toBeNull();
  });

  it("rejects moving the Running Timer or an Invoiced Entry", async () => {
    const timer = await (
      await getWorkspace().app.request("/api/time-entries/timer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    ).json();

    const runningMove = await getWorkspace().app.request(
      "/api/time-entries/move-to-next-period",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryIds: [timer.id] }),
      },
    );
    expect(runningMove.status).toBe(409);

    const client = await createClient(getWorkspace().app, "Invoiced Move", 60);
    const project = await createProject(
      getWorkspace().app,
      client.id,
      "Invoiced Project",
    );
    const created = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          description: "Billed",
          startedAt: "2026-07-02T08:00:00.000Z",
          endedAt: "2026-07-02T09:00:00.000Z",
        }),
      })
    ).json();

    const invoice = await getWorkspace().pool.query<{ id: string }>(
      `
        INSERT INTO invoices (
          workspace_id, client_id, invoice_number,
          period_start, period_end, invoice_date, due_date,
          total_amount, total_duration_minutes, status
        )
        VALUES ($1, $2, 'MV2026001', '2026-07-01', '2026-07-31',
          '2026-07-31', '2026-08-14', 60, 60, 'issued')
        RETURNING id
      `,
      [DEFAULT_WORKSPACE_ID, client.id],
    );
    await getWorkspace().pool.query(
      "UPDATE time_entries SET invoice_id = $1 WHERE id = $2",
      [invoice.rows[0]!.id, created.id],
    );

    const invoicedMove = await getWorkspace().app.request(
      "/api/time-entries/move-to-next-period",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryIds: [created.id] }),
      },
    );
    expect(invoicedMove.status).toBe(409);
  });

  it("Move back restores the original start and clears moved-from memory", async () => {
    const created = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: "Move back target",
          startedAt: "2026-10-15T12:00:00.000Z",
          endedAt: "2026-10-15T13:30:00.000Z",
        }),
      })
    ).json();

    const moveRes = await getWorkspace().app.request(
      "/api/time-entries/move-to-next-period",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryIds: [created.id] }),
      },
    );
    expect(moveRes.status).toBe(200);

    const backRes = await getWorkspace().app.request(
      "/api/time-entries/move-back",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryIds: [created.id] }),
      },
    );
    expect(backRes.status).toBe(200);
    const restored = (await backRes.json()).entries[0];
    expect(restored.startedAt).toBe(created.startedAt);
    expect(restored.endedAt).toBe(created.endedAt);
    expect(restored.originalStartedAt).toBeNull();
  });

  it("skips invoiced periods when planning Move to next period", async () => {
    const client = await createClient(getWorkspace().app, "Skip Periods", 60);
    const project = await createProject(getWorkspace().app, client.id, "Skip Project");
    const created = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          description: "October work",
          startedAt: "2026-10-15T12:00:00.000Z",
          endedAt: "2026-10-15T13:00:00.000Z",
        }),
      })
    ).json();

    await getWorkspace().pool.query(
      `
        INSERT INTO invoices (
          workspace_id, client_id, invoice_number,
          period_start, period_end, invoice_date, due_date,
          total_amount, total_duration_minutes, status
        )
        VALUES
          ($1, $2, 'BAN2026011', '2026-11-01', '2026-11-30',
            '2026-11-30', '2026-12-14', 1, 1, 'sent'),
          ($1, $2, 'BAN2026012', '2026-12-01', '2026-12-31',
            '2026-12-31', '2027-01-14', 1, 1, 'issued')
      `,
      [DEFAULT_WORKSPACE_ID, client.id],
    );

    const preview = await getWorkspace().app.request(
      "/api/time-entries/move-to-next-period/preview",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryIds: [created.id] }),
      },
    );
    expect(preview.status).toBe(200);
    const body = await preview.json();
    expect(body.moves[0].targetPeriod).toEqual({
      from: "2027-01-01",
      to: "2027-01-31",
    });
    expect(body.moves[0].skippedInvoices.map((s: { invoiceNumber: string }) => s.invoiceNumber)).toEqual([
      "BAN2026011",
      "BAN2026012",
    ]);
  });

  it("keeps the earliest originalStartedAt across repeated moves", async () => {
    const created = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: "Repeated move",
          startedAt: "2026-09-10T10:00:00.000Z",
          endedAt: "2026-09-10T11:00:00.000Z",
        }),
      })
    ).json();

    const firstMove = await getWorkspace().app.request(
      "/api/time-entries/move-to-next-period",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryIds: [created.id] }),
      },
    );
    expect(firstMove.status).toBe(200);
    const afterFirst = (await firstMove.json()).entries[0];
    expect(afterFirst.originalStartedAt).toBe(created.startedAt);

    const secondMove = await getWorkspace().app.request(
      "/api/time-entries/move-to-next-period",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryIds: [created.id] }),
      },
    );
    expect(secondMove.status).toBe(200);
    const afterSecond = (await secondMove.json()).entries[0];
    expect(afterSecond.originalStartedAt).toBe(created.startedAt);
    expect(afterSecond.startedAt).not.toBe(afterFirst.startedAt);
  });

  it("rejects Undo and Move back with 409 once the entry is invoiced", async () => {
    const client = await createClient(getWorkspace().app, "Invoiced Undo", 60);
    const project = await createProject(
      getWorkspace().app,
      client.id,
      "Invoiced Undo Project",
    );
    const created = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          description: "Will invoice after move",
          startedAt: "2026-08-05T09:00:00.000Z",
          endedAt: "2026-08-05T10:00:00.000Z",
        }),
      })
    ).json();

    const moveRes = await getWorkspace().app.request(
      "/api/time-entries/move-to-next-period",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryIds: [created.id] }),
      },
    );
    expect(moveRes.status).toBe(200);
    const moveBody = await moveRes.json();
    const moved = moveBody.entries[0];

    const invoice = await getWorkspace().pool.query<{ id: string }>(
      `
        INSERT INTO invoices (
          workspace_id, client_id, invoice_number,
          period_start, period_end, invoice_date, due_date,
          total_amount, total_duration_minutes, status
        )
        VALUES ($1, $2, 'UND2026001', $3, $4,
          $4, $4, 60, 60, 'issued')
        RETURNING id
      `,
      [
        DEFAULT_WORKSPACE_ID,
        client.id,
        moved.startedAt.slice(0, 10),
        moved.startedAt.slice(0, 10),
      ],
    );
    await getWorkspace().pool.query(
      "UPDATE time_entries SET invoice_id = $1 WHERE id = $2",
      [invoice.rows[0]!.id, created.id],
    );

    const undoRes = await getWorkspace().app.request(
      "/api/time-entries/restore-dates",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entries: [
            {
              id: created.id,
              startedAt: moveBody.moves[0].previousStartedAt,
              endedAt: moveBody.moves[0].previousEndedAt,
              originalStartedAt: moveBody.moves[0].previousOriginalStartedAt,
            },
          ],
        }),
      },
    );
    expect(undoRes.status).toBe(409);

    const backRes = await getWorkspace().app.request(
      "/api/time-entries/move-back",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryIds: [created.id] }),
      },
    );
    expect(backRes.status).toBe(409);
  });

  it("rolls back the whole batch when one entry cannot be moved", async () => {
    const a = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: "Batch A",
          startedAt: "2026-06-10T08:00:00.000Z",
          endedAt: "2026-06-10T09:00:00.000Z",
        }),
      })
    ).json();
    const b = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: "Batch B",
          startedAt: "2026-06-11T08:00:00.000Z",
          endedAt: "2026-06-11T09:00:00.000Z",
        }),
      })
    ).json();

    const preview = await getWorkspace().app.request(
      "/api/time-entries/move-to-next-period/preview",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryIds: [a.id, b.id] }),
      },
    );
    expect(preview.status).toBe(200);

    await getWorkspace().pool.query(
      "UPDATE time_entries SET ended_at = NULL WHERE id = $1",
      [b.id],
    );

    const moveRes = await getWorkspace().app.request(
      "/api/time-entries/move-to-next-period",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryIds: [a.id, b.id] }),
      },
    );
    expect(moveRes.status).toBe(409);

    const listRes = await getWorkspace().app.request("/api/time-entries?limit=200");
    const listBody = await listRes.json();
    const entryA = listBody.entries.find((e: { id: string }) => e.id === a.id);
    expect(entryA.startedAt).toBe(a.startedAt);
    expect(entryA.originalStartedAt).toBeNull();
  });

  it("rejects restore-dates when endedAt is not after startedAt", async () => {
    const created = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: "Invalid restore range",
          startedAt: "2026-05-01T10:00:00.000Z",
          endedAt: "2026-05-01T11:00:00.000Z",
        }),
      })
    ).json();

    const restoreRes = await getWorkspace().app.request(
      "/api/time-entries/restore-dates",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entries: [
            {
              id: created.id,
              startedAt: "2026-05-01T12:00:00.000Z",
              endedAt: "2026-05-01T11:00:00.000Z",
              originalStartedAt: null,
            },
          ],
        }),
      },
    );
    expect(restoreRes.status).toBe(400);
  });

  it("splits a stopped entry at a clock time into two halves with recomputed amounts", async () => {
    const client = await createClient(getWorkspace().app, "Split Client", 60);
    const project = await createProject(getWorkspace().app, client.id, "Split Project");

    const created = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          startedAt: "2026-07-02T08:00:00.000Z",
          endedAt: "2026-07-02T10:00:00.000Z",
          description: "Long block",
          tags: ["Development"],
          billable: true,
        }),
      })
    ).json();

    expect(created.amount).toBe(120);
    expect(created.durationMinutes).toBe(120);

    const streamRes = await getWorkspace().app.request(
      "/api/events",
      withSessionCookie({}, getWorkspace().sessionCookie),
    );
    expect(streamRes.status).toBe(200);
    const reader = streamRes.body?.getReader();
    if (!reader) {
      throw new Error("Expected SSE response body");
    }

    const splitRes = await getWorkspace().app.request(
      `/api/time-entries/${created.id}/split`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ splitAt: "2026-07-02T09:00:00.000Z" }),
      },
    );
    expect(splitRes.status).toBe(200);
    const body = (await splitRes.json()) as {
      first: {
        id: string;
        startedAt: string;
        endedAt: string;
        description: string;
        tags: string[];
        billable: boolean;
        projectId: string;
        amount: number;
        durationMinutes: number;
      };
      second: {
        id: string;
        startedAt: string;
        endedAt: string;
        description: string;
        tags: string[];
        billable: boolean;
        projectId: string;
        amount: number;
        durationMinutes: number;
      };
    };

    expect(body.first).toMatchObject({
      id: created.id,
      projectId: project.id,
      startedAt: "2026-07-02T08:00:00.000Z",
      endedAt: "2026-07-02T09:00:00.000Z",
      description: "Long block",
      tags: ["Development"],
      billable: true,
      durationMinutes: 60,
      amount: 60,
    });
    expect(body.second).toMatchObject({
      projectId: project.id,
      startedAt: "2026-07-02T09:00:00.000Z",
      endedAt: "2026-07-02T10:00:00.000Z",
      description: "Long block",
      tags: ["Development"],
      billable: true,
      durationMinutes: 60,
      amount: 60,
    });
    expect(body.second.id).not.toBe(created.id);
    expect(body.first.durationMinutes + body.second.durationMinutes).toBe(120);

    const event = await readNextSseEvent(reader);
    expect(event.event).toBe("today-changed");
    await reader.cancel();

    const listRes = await getWorkspace().app.request("/api/time-entries?date=2026-07-02");
    const { entries } = (await listRes.json()) as {
      entries: { id: string; startedAt: string; endedAt: string | null }[];
    };
    const ids = entries.map((e) => e.id);
    expect(ids).toContain(body.first.id);
    expect(ids).toContain(body.second.id);
    expect(ids.filter((id) => id === created.id)).toHaveLength(1);
  });

  it("rejects split for Running Timer, Invoiced Entry, and boundary splitAt", async () => {
    const running = await (
      await getWorkspace().app.request("/api/time-entries/timer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: "Running" }),
      })
    ).json();

    const runningSplit = await getWorkspace().app.request(
      `/api/time-entries/${running.id}/split`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ splitAt: new Date().toISOString() }),
      },
    );
    expect(runningSplit.status).toBe(409);
    expect(await runningSplit.json()).toEqual({
      error: "Cannot split the Running Timer",
    });

    const client = await createClient(getWorkspace().app, "Invoiced Split", 60);
    const created = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startedAt: "2026-07-03T08:00:00.000Z",
          endedAt: "2026-07-03T10:00:00.000Z",
          description: "Invoiced block",
        }),
      })
    ).json();

    const startBoundary = await getWorkspace().app.request(
      `/api/time-entries/${created.id}/split`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ splitAt: "2026-07-03T08:00:00.000Z" }),
      },
    );
    expect(startBoundary.status).toBe(400);
    expect(await startBoundary.json()).toEqual({
      error: "splitAt must be strictly inside the Time Entry",
    });

    const endBoundary = await getWorkspace().app.request(
      `/api/time-entries/${created.id}/split`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ splitAt: "2026-07-03T10:00:00.000Z" }),
      },
    );
    expect(endBoundary.status).toBe(400);
    expect(await endBoundary.json()).toEqual({
      error: "splitAt must be strictly inside the Time Entry",
    });

    const outsideInterval = await getWorkspace().app.request(
      `/api/time-entries/${created.id}/split`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ splitAt: "2026-07-03T11:00:00.000Z" }),
      },
    );
    expect(outsideInterval.status).toBe(400);
    expect(await outsideInterval.json()).toEqual({
      error: "splitAt must be strictly inside the Time Entry",
    });

    const invoice = await getWorkspace().pool.query<{ id: string }>(
      `
        INSERT INTO invoices (
          workspace_id,
          client_id,
          invoice_number,
          period_start,
          period_end,
          invoice_date,
          due_date,
          total_amount,
          total_duration_minutes,
          status
        )
        VALUES ($1, $2, '2026099', '2026-07-01', '2026-07-31', '2026-07-31', '2026-08-14', 60, 60, 'issued')
        RETURNING id
      `,
      [DEFAULT_WORKSPACE_ID, client.id],
    );
    await getWorkspace().pool.query("UPDATE time_entries SET invoice_id = $1 WHERE id = $2", [
      invoice.rows[0]!.id,
      created.id,
    ]);

    const invoicedSplit = await getWorkspace().app.request(
      `/api/time-entries/${created.id}/split`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ splitAt: "2026-07-03T09:00:00.000Z" }),
      },
    );
    expect(invoicedSplit.status).toBe(409);
    expect(await invoicedSplit.json()).toEqual({
      error: "Invoiced Time Entry cannot be split",
    });
  });

  it("returns a Select overflow suggestion for a Client period without writing", async () => {
    const client = await createClient(getWorkspace().app, "Suggest Overflow", 60);
    await getWorkspace().app.request(`/api/clients/${client.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ monthlyHourCap: 5 }),
    });
    const project = await createProject(
      getWorkspace().app,
      client.id,
      "Suggest Project",
    );

    const design = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          description: "Design review",
          startedAt: "2026-11-26T13:00:00.000Z",
          endedAt: "2026-11-26T17:00:00.000Z",
        }),
      })
    ).json();
    const sprint = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          description: "Sprint planning",
          startedAt: "2026-11-27T09:00:00.000Z",
          endedAt: "2026-11-27T11:00:00.000Z",
        }),
      })
    ).json();
    const bug = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          description: "Bug fixes",
          startedAt: "2026-11-28T10:00:00.000Z",
          endedAt: "2026-11-28T13:00:00.000Z",
        }),
      })
    ).json();

    const before = await getWorkspace().app.request(
      "/api/time-entries?limit=50",
    );
    const beforeCount = ((await before.json()) as { entries: unknown[] }).entries
      .length;

    const res = await getWorkspace().app.request(
      `/api/time-entries/overflow-suggestion?clientId=${client.id}&from=2026-11-01&to=2026-11-30&overCapByHours=6.5`,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.selectedEntryIds).toEqual([bug.id, sprint.id, design.id]);
    expect(body.plannedSplit).toEqual({
      entryId: design.id,
      splitAt: "2026-11-26T15:30:00.000Z",
      moveHours: 1.5,
    });
    expect(body.moveHours).toBe(6.5);

    const after = await getWorkspace().app.request("/api/time-entries?limit=50");
    const afterCount = ((await after.json()) as { entries: unknown[] }).entries
      .length;
    expect(afterCount).toBe(beforeCount);
  });

  it("atomically splits a planned boundary entry then moves overflow with remerge Undo", async () => {
    const client = await createClient(getWorkspace().app, "Overflow Cap", 60);
    const project = await createProject(
      getWorkspace().app,
      client.id,
      "Overflow Project",
    );

    const design = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          description: "Design review",
          startedAt: "2026-11-26T13:00:00.000Z",
          endedAt: "2026-11-26T17:00:00.000Z",
        }),
      })
    ).json();

    const sprint = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          description: "Sprint planning",
          startedAt: "2026-11-27T09:00:00.000Z",
          endedAt: "2026-11-27T11:00:00.000Z",
        }),
      })
    ).json();

    const moveRes = await getWorkspace().app.request(
      "/api/time-entries/move-to-next-period",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entryIds: [sprint.id, design.id],
          plannedSplit: {
            entryId: design.id,
            splitAt: "2026-11-26T15:30:00.000Z",
          },
        }),
      },
    );
    expect(moveRes.status).toBe(200);
    const moveBody = await moveRes.json();

    expect(moveBody.split).toMatchObject({
      stayId: design.id,
      description: "Design review",
      splitAt: "2026-11-26T15:30:00.000Z",
    });
    expect(moveBody.split.moveId).not.toBe(design.id);
    expect(moveBody.moves).toHaveLength(2);
    expect(moveBody.moves.map((m: { id: string }) => m.id).sort()).toEqual(
      [sprint.id, moveBody.split.moveId].sort(),
    );

    const stayAfter = moveBody.entries.find(
      (e: { id: string }) => e.id === design.id,
    );
    expect(stayAfter).toMatchObject({
      startedAt: "2026-11-26T13:00:00.000Z",
      endedAt: "2026-11-26T15:30:00.000Z",
    });

    const movedHalf = moveBody.entries.find(
      (e: { id: string }) => e.id === moveBody.split.moveId,
    );
    expect(movedHalf.startedAt).not.toBe("2026-11-26T15:30:00.000Z");
    expect(movedHalf.originalStartedAt).toBe("2026-11-26T15:30:00.000Z");

    const undoRes = await getWorkspace().app.request(
      "/api/time-entries/restore-dates",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entries: moveBody.moves.map(
            (m: {
              id: string;
              previousStartedAt: string;
              previousEndedAt: string;
              previousOriginalStartedAt: string | null;
            }) => ({
              id: m.id,
              startedAt: m.previousStartedAt,
              endedAt: m.previousEndedAt,
              originalStartedAt: m.previousOriginalStartedAt,
            }),
          ),
          remerge: {
            stayId: moveBody.split.stayId,
            moveId: moveBody.split.moveId,
          },
        }),
      },
    );
    expect(undoRes.status).toBe(200);
    const undoBody = await undoRes.json();
    expect(undoBody.remerged).toBe(true);

    const listRes = await getWorkspace().app.request(
      "/api/time-entries?date=2026-11-26",
    );
    const { entries } = (await listRes.json()) as {
      entries: { id: string; startedAt: string; endedAt: string | null }[];
    };
    expect(entries.map((e) => e.id)).toContain(design.id);
    expect(entries.map((e) => e.id)).not.toContain(moveBody.split.moveId);
    const restored = entries.find((e) => e.id === design.id)!;
    expect(restored).toMatchObject({
      startedAt: "2026-11-26T13:00:00.000Z",
      endedAt: "2026-11-26T17:00:00.000Z",
    });
  });

  it("does not remerge Split halves on Undo after a half was edited", async () => {
    const client = await createClient(getWorkspace().app, "Edited Half", 60);
    const project = await createProject(
      getWorkspace().app,
      client.id,
      "Edited Project",
    );

    const design = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          description: "Design review",
          startedAt: "2026-11-26T13:00:00.000Z",
          endedAt: "2026-11-26T17:00:00.000Z",
        }),
      })
    ).json();

    const moveRes = await getWorkspace().app.request(
      "/api/time-entries/move-to-next-period",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entryIds: [design.id],
          plannedSplit: {
            entryId: design.id,
            splitAt: "2026-11-26T15:30:00.000Z",
          },
        }),
      },
    );
    expect(moveRes.status).toBe(200);
    const moveBody = await moveRes.json();

    const editRes = await getWorkspace().app.request(
      `/api/time-entries/${moveBody.split.stayId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: "Edited stay half" }),
      },
    );
    expect(editRes.status).toBe(200);

    const undoRes = await getWorkspace().app.request(
      "/api/time-entries/restore-dates",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entries: moveBody.moves.map(
            (m: {
              id: string;
              previousStartedAt: string;
              previousEndedAt: string;
              previousOriginalStartedAt: string | null;
            }) => ({
              id: m.id,
              startedAt: m.previousStartedAt,
              endedAt: m.previousEndedAt,
              originalStartedAt: m.previousOriginalStartedAt,
            }),
          ),
          remerge: {
            stayId: moveBody.split.stayId,
            moveId: moveBody.split.moveId,
          },
        }),
      },
    );
    expect(undoRes.status).toBe(200);
    const undoBody = await undoRes.json();
    expect(undoBody.remerged).toBe(false);

    const listRes = await getWorkspace().app.request(
      "/api/time-entries?limit=50",
    );
    const { entries } = (await listRes.json()) as { entries: { id: string }[] };
    expect(entries.map((e) => e.id)).toContain(moveBody.split.stayId);
    expect(entries.map((e) => e.id)).toContain(moveBody.split.moveId);
  });
});
