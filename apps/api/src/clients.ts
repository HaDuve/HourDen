import type { CreateClientInput, UpdateClientInput } from "@hourden/domain";
import { Hono } from "hono";
import type { Pool } from "pg";
import { createClient, deleteClient, getClientById, listClients, updateClient } from "./db/clients.js";
import { getCurrentWorkspaceId } from "./workspace.js";

async function readJsonBody<T>(
  c: { req: { json: () => Promise<T> }; json: (data: unknown, status?: number) => Response },
): Promise<T | Response> {
  try {
    return await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
}

/** Null/undefined = omit; otherwise must be a finite positive number. */
function isInvalidMonthlyHourCap(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  return typeof value !== "number" || !(value > 0) || !Number.isFinite(value);
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Undefined = omit; otherwise `{ from, to }` ISO dates with from <= to. */
function isInvalidBillingCycle(value: unknown): boolean {
  if (value === undefined) return false;
  if (value === null || typeof value !== "object") return true;
  const cycle = value as { from?: unknown; to?: unknown };
  if (
    typeof cycle.from !== "string" ||
    typeof cycle.to !== "string" ||
    !ISO_DATE_RE.test(cycle.from) ||
    !ISO_DATE_RE.test(cycle.to)
  ) {
    return true;
  }
  return cycle.from > cycle.to;
}

export function createClientsRouter(pool: Pool) {
  const router = new Hono();

  router.get("/", async (c) => {
    const clients = await listClients(pool, getCurrentWorkspaceId());
    return c.json({ clients });
  });

  router.post("/", async (c) => {
    const body = await readJsonBody<CreateClientInput>(c);
    if (body instanceof Response) return body;

    if (!body.name?.trim()) {
      return c.json({ error: "name is required" }, 400);
    }
    if (typeof body.defaultRate !== "number" || body.defaultRate < 0) {
      return c.json({ error: "defaultRate must be a non-negative number" }, 400);
    }
    if (isInvalidMonthlyHourCap(body.monthlyHourCap)) {
      return c.json(
        { error: "monthlyHourCap must be a positive number or null" },
        400,
      );
    }

    const client = await createClient(pool, getCurrentWorkspaceId(), {
      name: body.name.trim(),
      defaultRate: body.defaultRate,
      legalName: body.legalName ?? null,
      addressLine1: body.addressLine1 ?? null,
      addressLine2: body.addressLine2 ?? null,
      monthlyHourCap: body.monthlyHourCap ?? null,
    });

    return c.json(client, 201);
  });

  router.get("/:id", async (c) => {
    const client = await getClientById(
      pool,
      getCurrentWorkspaceId(),
      c.req.param("id"),
    );

    if (!client) {
      return c.json({ error: "Client not found" }, 404);
    }

    return c.json(client);
  });

  router.patch("/:id", async (c) => {
    const body = await readJsonBody<UpdateClientInput>(c);
    if (body instanceof Response) return body;

    if (body.name !== undefined && !body.name.trim()) {
      return c.json({ error: "name cannot be empty" }, 400);
    }
    if (
      body.defaultRate !== undefined &&
      (typeof body.defaultRate !== "number" || body.defaultRate < 0)
    ) {
      return c.json({ error: "defaultRate must be a non-negative number" }, 400);
    }
    if (isInvalidMonthlyHourCap(body.monthlyHourCap)) {
      return c.json(
        { error: "monthlyHourCap must be a positive number or null" },
        400,
      );
    }
    if (isInvalidBillingCycle(body.billingCycle)) {
      return c.json(
        {
          error:
            "billingCycle must be { from, to } as YYYY-MM-DD with from <= to",
        },
        400,
      );
    }

    const client = await updateClient(
      pool,
      getCurrentWorkspaceId(),
      c.req.param("id"),
      {
        ...body,
        name: body.name?.trim(),
      },
    );

    if (!client) {
      return c.json({ error: "Client not found" }, 404);
    }

    return c.json(client);
  });

  router.delete("/:id", async (c) => {
    const result = await deleteClient(
      pool,
      getCurrentWorkspaceId(),
      c.req.param("id"),
    );

    if (result === "not_found") {
      return c.json({ error: "Client not found" }, 404);
    }
    if (result === "has_projects") {
      return c.json(
        { error: "Cannot delete Client with existing Projects" },
        409,
      );
    }

    return c.body(null, 204);
  });

  return router;
}
