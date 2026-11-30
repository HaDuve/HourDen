import JSZip from "jszip";
import { PDFParse } from "pdf-parse";
import type { Pool } from "pg";
import { expect, it } from "vitest";
import {
  calendarMonthPeriod,
  DEFAULT_WORKSPACE_ID,
  referenceDateFromLocalDateKey,
  toLocalDateKey,
} from "@hourden/domain";
import { DEFAULT_INVOICE_OPERATOR } from "@hourden/domain/invoice-pdf";
import { normalizeInvoicePdfText } from "@hourden/domain/invoice-pdf-snapshot";
import type { InvoiceIssuanceSnapshot } from "@hourden/domain/invoice-issuance-snapshot";
import { createApp } from "./app.js";
import {
  getWorkspaceCalendarTimezone,
  workspaceRowToInvoiceOperator,
} from "./db/workspaces.js";
import { describeWithAuthenticatedWorkspace } from "./test/describe-with-live-api.js";

async function expectedInvoiceOperator(pool: Pool) {
  const row = await pool.query<{
    sender_name: string | null;
    sender_street: string | null;
    sender_city: string | null;
    sender_tax_number: string | null;
    sender_email: string | null;
    sender_phone: string | null;
    sender_bank_name: string | null;
    sender_iban: string | null;
    sender_bic: string | null;
    calendar_timezone: string | null;
  }>(
    `
      SELECT
        sender_name,
        sender_street,
        sender_city,
        sender_tax_number,
        sender_email,
        sender_phone,
        sender_bank_name,
        sender_iban,
        sender_bic,
        calendar_timezone
      FROM workspaces
      WHERE id = $1
    `,
    [DEFAULT_WORKSPACE_ID],
  );
  return workspaceRowToInvoiceOperator(row.rows[0] ?? null);
}

async function pdfText(body: ArrayBuffer): Promise<string> {
  const parser = new PDFParse({ data: Buffer.from(body) });
  const result = await parser.getText();
  await parser.destroy();
  return result.text;
}

async function createClient(
  app: ReturnType<typeof createApp>,
  input: {
    name: string;
    defaultRate?: number;
    legalName?: string;
    addressLine1?: string;
    addressLine2?: string;
  },
) {
  const res = await app.request("/api/clients", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      defaultRate: 60,
      ...input,
    }),
  });
  return res.json() as Promise<{
    id: string;
    name: string;
    legalName: string | null;
    addressLine1: string | null;
    addressLine2: string | null;
    billingCycle: { from: string; to: string } | null;
  }>;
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
  return res.json() as Promise<{ id: string }>;
}

describeWithAuthenticatedWorkspace("Invoice API", (getWorkspace) => {
  it("generates an invoice PDF for a Client and Billing Period with grouped totals", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "App Development",
        startedAt: "2026-06-18T14:33:00.000Z",
        endedAt: "2026-06-18T15:39:00.000Z",
      }),
    });

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "App Development",
        startedAt: "2026-06-18T09:43:00.000Z",
        endedAt: "2026-06-18T09:51:00.000Z",
      }),
    });

    const res = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-18",
        to: "2026-06-30",
      }),
    });

    expect(res.status).toBe(201);
    expect(res.headers.get("content-type")).toContain("application/pdf");
    expect(res.headers.get("X-Invoice-Export-Path")).toBeNull();

    const body = await res.arrayBuffer();
    expect(body.byteLength).toBeGreaterThan(0);
    expect(Buffer.from(body).subarray(0, 4).toString()).toBe("%PDF");

    const text = await pdfText(body);
    expect(text).toContain("Rechnung / Invoice");
    expect(text).toContain("BANDAO Guidance GmbH");
    expect(text).toContain("Schloßbergstraße 1");
    expect(text).toContain("82319 Starnberg");
    expect(text).toContain("74.00 EUR");
    expect(text).toContain("Gemäß § 19 UStG");
    expect(text).toContain("DE74 120300001060924758");
  });

  it("rejects issue when Invoice Number is overridden without numberingStrategy", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    const first = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });
    const second = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({
      error: "Invoice already exists for this Client and Billing Period",
    });
  });

  it("allows two non-overlapping Invoices for one Client ending in the same calendar month", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Early June work",
        startedAt: "2026-06-10T10:00:00.000Z",
        endedAt: "2026-06-10T11:00:00.000Z",
      }),
    });
    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Late June work",
        startedAt: "2026-06-20T10:00:00.000Z",
        endedAt: "2026-06-20T11:00:00.000Z",
      }),
    });

    const first = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-15",
      }),
    });
    const second = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-16",
        to: "2026-06-30",
      }),
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
  });

  it("rejects Preview and Issue when Billing Period overlaps a non-voided Invoice", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Early window",
        startedAt: "2026-10-28T10:00:00.000Z",
        endedAt: "2026-10-28T11:00:00.000Z",
      }),
    });
    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Overlap window",
        startedAt: "2026-11-10T10:00:00.000Z",
        endedAt: "2026-11-10T11:00:00.000Z",
      }),
    });

    const first = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-10-25",
        to: "2026-11-21",
      }),
    });
    expect(first.status).toBe(201);

    const firstNumber = (
      await getWorkspace().pool.query<{ invoice_number: string }>(
        `
          SELECT invoice_number
          FROM invoices
          WHERE workspace_id = $1
          ORDER BY created_at DESC
          LIMIT 1
        `,
        [DEFAULT_WORKSPACE_ID],
      )
    ).rows[0]!.invoice_number;

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-11-10",
        to: "2026-12-07",
      }),
    });
    expect(preview.status).toBe(409);
    expect(await preview.json()).toEqual({
      error: `Billing Period overlaps Invoice ${firstNumber} (2026-10-25 – 2026-11-21)`,
    });

    const issue = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-11-10",
        to: "2026-12-07",
      }),
    });
    expect(issue.status).toBe(409);
    expect(await issue.json()).toEqual({
      error: `Billing Period overlaps Invoice ${firstNumber} (2026-10-25 – 2026-11-21)`,
    });
  });

  it("allows contiguous Billing Periods that share no days", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "First cycle",
        startedAt: "2026-10-28T10:00:00.000Z",
        endedAt: "2026-10-28T11:00:00.000Z",
      }),
    });
    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Second cycle",
        startedAt: "2026-11-25T10:00:00.000Z",
        endedAt: "2026-11-25T11:00:00.000Z",
      }),
    });

    const first = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-10-25",
        to: "2026-11-21",
      }),
    });
    const second = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-11-22",
        to: "2026-12-19",
      }),
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
  });

  it("saves the issued Billing Period as the Client Billing Cycle", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    expect(bandao.billingCycle).toBeNull();

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Cycle work",
        startedAt: "2026-10-28T10:00:00.000Z",
        endedAt: "2026-10-28T11:00:00.000Z",
      }),
    });

    const issued = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-10-25",
        to: "2026-11-21",
      }),
    });
    expect(issued.status).toBe(201);

    const clientRes = await getWorkspace().app.request(`/api/clients/${bandao.id}`);
    expect(clientRes.status).toBe(200);
    expect(await clientRes.json()).toMatchObject({
      id: bandao.id,
      billingCycle: { from: "2026-10-25", to: "2026-11-21" },
    });
  });

  it("rejects editing an issued Invoice Billing Period that overlaps another", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Period A",
        startedAt: "2026-06-05T10:00:00.000Z",
        endedAt: "2026-06-05T11:00:00.000Z",
      }),
    });
    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Period B",
        startedAt: "2026-06-25T10:00:00.000Z",
        endedAt: "2026-06-25T11:00:00.000Z",
      }),
    });

    expect(
      (
        await getWorkspace().app.request("/api/invoices", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clientId: bandao.id,
            from: "2026-06-01",
            to: "2026-06-15",
          }),
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await getWorkspace().app.request("/api/invoices", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clientId: bandao.id,
            from: "2026-06-16",
            to: "2026-06-30",
          }),
        })
      ).status,
    ).toBe(201);

    const secondId = (
      await getWorkspace().pool.query<{ id: string; invoice_number: string }>(
        `
          SELECT id, invoice_number
          FROM invoices
          WHERE workspace_id = $1
          ORDER BY created_at DESC
          LIMIT 1
        `,
        [DEFAULT_WORKSPACE_ID],
      )
    ).rows[0]!;

    const firstNumber = (
      await getWorkspace().pool.query<{ invoice_number: string }>(
        `
          SELECT invoice_number
          FROM invoices
          WHERE workspace_id = $1
            AND id <> $2
          ORDER BY created_at ASC
          LIMIT 1
        `,
        [DEFAULT_WORKSPACE_ID, secondId.id],
      )
    ).rows[0]!.invoice_number;

    const patched = await getWorkspace().app.request(
      `/api/invoices/${secondId.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: bandao.id,
          from: "2026-06-10",
          to: "2026-06-30",
        }),
      },
    );
    expect(patched.status).toBe(409);
    expect(await patched.json()).toEqual({
      error: `Billing Period overlaps Invoice ${firstNumber} (2026-06-01 – 2026-06-15)`,
    });

    const selfEdit = await getWorkspace().app.request(
      `/api/invoices/${secondId.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: bandao.id,
          from: "2026-06-16",
          to: "2026-06-30",
        }),
      },
    );
    expect(selfEdit.status).toBe(200);
  });

  it("links covered Time Entries on Issue; locks them only after Sent", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    const created = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: ondojo.id,
          description: "Billable work",
          startedAt: "2026-06-18T10:00:00.000Z",
          endedAt: "2026-06-18T11:00:00.000Z",
        }),
      })
    ).json();

    await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    const listed = await (
      await getWorkspace().app.request("/api/time-entries?date=2026-06-18")
    ).json();
    expect(listed.entries[0].invoiced).toBe(true);
    expect(listed.entries[0].locked).toBe(false);

    const patchWhileIssued = await getWorkspace().app.request(
      `/api/time-entries/${created.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: "Changed while issued" }),
      },
    );
    expect(patchWhileIssued.status).toBe(200);
    const patchedWhileIssued = await patchWhileIssued.json();
    expect(patchedWhileIssued.description).toBe("Changed while issued");
    expect(patchedWhileIssued.locked).toBe(false);

    const invoiceId = (
      await getWorkspace().pool.query<{ id: string }>(
        `
          SELECT id FROM invoices
          WHERE workspace_id = $1
          ORDER BY created_at DESC
          LIMIT 1
        `,
        [DEFAULT_WORKSPACE_ID],
      )
    ).rows[0]!.id;

    const markSent = await getWorkspace().app.request(
      `/api/invoices/${invoiceId}/mark-sent`,
      {
        method: "POST",
      },
    );
    expect(markSent.status).toBe(200);
    expect(await markSent.json()).toMatchObject({ id: invoiceId, status: "sent" });

    const listedAfterSent = await (
      await getWorkspace().app.request("/api/time-entries?date=2026-06-18")
    ).json();
    expect(listedAfterSent.entries[0].invoiced).toBe(true);
    expect(listedAfterSent.entries[0].locked).toBe(true);

    const patchAfterSent = await getWorkspace().app.request(
      `/api/time-entries/${created.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: "Changed after sent" }),
      },
    );
    expect(patchAfterSent.status).toBe(409);
    expect(await patchAfterSent.json()).toEqual({
      error: "Invoiced Time Entry is read-only",
    });
  });

  it("uses the same grouped totals as the Report for the Billing Period", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "App Development",
        startedAt: "2026-06-18T14:33:00.000Z",
        endedAt: "2026-06-18T15:39:00.000Z",
      }),
    });
    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "App Development",
        startedAt: "2026-06-18T09:43:00.000Z",
        endedAt: "2026-06-18T09:51:00.000Z",
      }),
    });

    const report = await (
      await getWorkspace().app.request("/api/reports?from=2026-06-18&to=2026-06-30")
    ).json();
    const invoice = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-18",
        to: "2026-06-30",
      }),
    });

    const text = await pdfText(await invoice.arrayBuffer());
    const clientReport = report.clients.find(
      (client: { clientName: string }) => client.clientName === "Bandao",
    );

    expect(clientReport.totalAmount).toBe(74);
    expect(clientReport.totalDurationMinutes).toBe(74);
    expect(text).toContain("74.00 EUR");
    expect(text).toContain("74");
  });

  it("stores a verbatim issuance snapshot when issuing an Invoice", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "App Development",
        startedAt: "2026-06-18T14:33:00.000Z",
        endedAt: "2026-06-18T15:39:00.000Z",
      }),
    });

    const res = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-18",
        to: "2026-06-30",
      }),
    });

    expect(res.status).toBe(201);

    const row = await getWorkspace().pool.query<{
      snapshot: InvoiceIssuanceSnapshot;
      status: string;
    }>(
      "SELECT snapshot, status FROM invoices WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1",
      [DEFAULT_WORKSPACE_ID],
    );

    expect(row.rows).toHaveLength(1);
    expect(row.rows[0]!.status).toBe("issued");
    expect(row.rows[0]!.snapshot).toEqual({
      recipient: {
        legalName: "BANDAO Guidance GmbH",
        addressLine1: "Schloßbergstraße 1",
        addressLine2: "82319 Starnberg",
      },
      operator: await expectedInvoiceOperator(getWorkspace().pool),
      lines: [
        {
          date: "2026-06-18",
          description: "App Development",
          durationMinutes: 66,
          amount: 66,
        },
      ],
      totals: {
        totalAmount: 66,
        totalDurationMinutes: 66,
      },
      usesSmallBusinessRule: true,
    });
  });

  it("omits §19 UStG text when Kleinunternehmerregelung is declined", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "App Development",
        startedAt: "2026-06-18T14:33:00.000Z",
        endedAt: "2026-06-18T15:39:00.000Z",
      }),
    });

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-18",
        to: "2026-06-30",
        usesSmallBusinessRule: false,
      }),
    });

    expect(preview.status).toBe(200);
    const previewText = await pdfText(await preview.arrayBuffer());
    expect(previewText).not.toContain("Gemäß § 19 UStG");

    const issued = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-18",
        to: "2026-06-30",
        usesSmallBusinessRule: false,
      }),
    });

    expect(issued.status).toBe(201);

    const row = await getWorkspace().pool.query<{ snapshot: InvoiceIssuanceSnapshot; id: string }>(
      "SELECT id, snapshot FROM invoices WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1",
      [DEFAULT_WORKSPACE_ID],
    );
    expect(row.rows[0]!.snapshot.usesSmallBusinessRule).toBe(false);

    const reconstructed = await getWorkspace().app.request(
      `/api/invoices/${row.rows[0]!.id}/pdf`,
    );
    const reconstructedText = await pdfText(await reconstructed.arrayBuffer());
    expect(reconstructedText).not.toContain("Gemäß § 19 UStG");
  });

  it("captures Workspace Invoice Sender in issuance snapshot, not process env", async () => {
    const originalOperatorName = process.env.HOURDEN_OPERATOR_NAME;
    process.env.HOURDEN_OPERATOR_NAME = "Env Operator Name";

    const workspaceBefore = await getWorkspace().pool.query<{ sender_name: string | null }>(
      "SELECT sender_name FROM workspaces WHERE id = $1",
      [DEFAULT_WORKSPACE_ID],
    );
    const previousSenderName = workspaceBefore.rows[0]!.sender_name;

    try {
      await getWorkspace().pool.query(
        "UPDATE workspaces SET sender_name = $2 WHERE id = $1",
        [DEFAULT_WORKSPACE_ID, "Workspace Sender Name"],
      );

      const bandao = await createClient(getWorkspace().app, {
        name: "Bandao",
        legalName: "BANDAO Guidance GmbH",
        addressLine1: "Schloßbergstraße 1",
        addressLine2: "82319 Starnberg",
      });
      const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: ondojo.id,
          description: "Billable work",
          startedAt: "2026-06-18T10:00:00.000Z",
          endedAt: "2026-06-18T11:00:00.000Z",
        }),
      });

      const res = await getWorkspace().app.request("/api/invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: bandao.id,
          from: "2026-06-01",
          to: "2026-06-30",
        }),
      });

      expect(res.status).toBe(201);

      const row = await getWorkspace().pool.query<{ snapshot: InvoiceIssuanceSnapshot }>(
        "SELECT snapshot FROM invoices WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1",
        [DEFAULT_WORKSPACE_ID],
      );

      expect(row.rows[0]!.snapshot.operator.name).toBe("Workspace Sender Name");
      expect(row.rows[0]!.snapshot.operator.name).not.toBe("Env Operator Name");
    } finally {
      await getWorkspace().pool.query(
        "UPDATE workspaces SET sender_name = $2 WHERE id = $1",
        [DEFAULT_WORKSPACE_ID, previousSenderName],
      );
      if (originalOperatorName === undefined) {
        delete process.env.HOURDEN_OPERATOR_NAME;
      } else {
        process.env.HOURDEN_OPERATOR_NAME = originalOperatorName;
      }
    }
  });

  it("returns ENTRIES_MISSING_DESCRIPTION when stopped Client time in the period has no Description", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    expect(preview.status).toBe(400);
    expect(await preview.json()).toEqual({
      error: "Time Entries in this Billing Period need a Description before invoicing",
      code: "ENTRIES_MISSING_DESCRIPTION",
    });
  });

  it("returns NO_BILLABLE_ENTRIES when there is no invoiceable time for the Client in the period", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    expect(preview.status).toBe(400);
    expect(await preview.json()).toEqual({
      error: "No billable Time Entries in this Billing Period",
      code: "NO_BILLABLE_ENTRIES",
    });
  });

  it("returns ENTRIES_WITHOUT_PROJECT when stopped time in the period has no Project", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        description: "Unassigned work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    expect(preview.status).toBe(400);
    expect(await preview.json()).toEqual({
      error: "Time Entries in this Billing Period are not assigned to a Project",
      code: "ENTRIES_WITHOUT_PROJECT",
    });
  });

  it("returns ENTRIES_WITHOUT_PROJECT when both orphan time and missing-description Client time exist", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        startedAt: "2026-06-18T09:00:00.000Z",
        endedAt: "2026-06-18T10:00:00.000Z",
      }),
    });

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        description: "Unassigned work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    expect(preview.status).toBe(400);
    expect(await preview.json()).toEqual({
      error: "Time Entries in this Billing Period are not assigned to a Project",
      code: "ENTRIES_WITHOUT_PROJECT",
    });
  });

  it("returns MISSING_RECIPIENT when previewing a Client without Recipient fields", async () => {
    const hannah = await createClient(getWorkspace().app, { name: "Hannah", defaultRate: 80 });

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: hannah.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    expect(preview.status).toBe(400);
    expect(await preview.json()).toEqual({
      error: "Client Recipient fields are required before invoicing",
      code: "MISSING_RECIPIENT",
    });
  });

  it("preview renders a PDF with the next Invoice Number without committing", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    expect(preview.status).toBe(200);
    expect(preview.headers.get("content-type")).toContain("application/pdf");
    expect(preview.headers.get("x-invoice-number")).toBe("BAN2026001");

    const invoices = await getWorkspace().pool.query(
      "SELECT id, snapshot FROM invoices WHERE workspace_id = $1",
      [DEFAULT_WORKSPACE_ID],
    );
    expect(invoices.rows).toHaveLength(0);

    const listed = await (
      await getWorkspace().app.request("/api/time-entries?date=2026-06-18")
    ).json();
    expect(listed.entries[0].invoiced).toBe(false);

    const previewAgain = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });
    expect(previewAgain.headers.get("x-invoice-number")).toBe("BAN2026001");
  });

  it("preview and issue render identical PDF content for the same inputs", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "App Development",
        startedAt: "2026-06-18T14:33:00.000Z",
        endedAt: "2026-06-18T15:39:00.000Z",
      }),
    });
    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "App Development",
        startedAt: "2026-06-18T09:43:00.000Z",
        endedAt: "2026-06-18T09:51:00.000Z",
      }),
    });

    const requestBody = {
      clientId: bandao.id,
      from: "2026-06-18",
      to: "2026-06-30",
    };

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
    });
    const issued = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
    });

    expect(preview.headers.get("x-invoice-number")).toBe("BAN2026001");
    expect(issued.headers.get("x-invoice-number")).toBe("BAN2026001");

    const previewText = normalizeInvoicePdfText(await pdfText(await preview.arrayBuffer()), {
      invoiceNumber: "BAN2026001",
      legalName: "BANDAO Guidance GmbH",
    });
    const issuedText = normalizeInvoicePdfText(await pdfText(await issued.arrayBuffer()), {
      invoiceNumber: "BAN2026001",
      legalName: "BANDAO Guidance GmbH",
    });

    expect(issuedText).toBe(previewText);
  });

  it("reconstructs an issued Invoice PDF from its snapshot after Client Recipient fields change", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "App Development",
        startedAt: "2026-06-18T14:33:00.000Z",
        endedAt: "2026-06-18T15:39:00.000Z",
      }),
    });

    const issued = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-18",
        to: "2026-06-30",
      }),
    });

    expect(issued.status).toBe(201);
    const invoiceNumber = issued.headers.get("x-invoice-number")!;
    const originalText = normalizeInvoicePdfText(await pdfText(await issued.arrayBuffer()), {
      invoiceNumber,
      legalName: "BANDAO Guidance GmbH",
    });

    const row = await getWorkspace().pool.query<{ id: string }>(
      "SELECT id FROM invoices WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1",
      [DEFAULT_WORKSPACE_ID],
    );
    const invoiceId = row.rows[0]!.id;

    const patched = await getWorkspace().app.request(`/api/clients/${bandao.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        legalName: "Mutated Legal Name GmbH",
        addressLine1: "New Street 99",
        addressLine2: "99999 Elsewhere",
      }),
    });
    expect(patched.status).toBe(200);

    const reconstructed = await getWorkspace().app.request(`/api/invoices/${invoiceId}/pdf`);
    expect(reconstructed.status).toBe(200);
    expect(reconstructed.headers.get("content-type")).toContain("application/pdf");
    expect(reconstructed.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(reconstructed.headers.get("content-disposition")).toContain('filename="');

    const reconstructedBody = await reconstructed.arrayBuffer();
    const reconstructedText = normalizeInvoicePdfText(await pdfText(reconstructedBody), {
      invoiceNumber,
      legalName: "BANDAO Guidance GmbH",
    });

    expect(reconstructedText).toBe(originalText);

    const rawReconstructedText = await pdfText(reconstructedBody);
    expect(rawReconstructedText).toContain("BANDAO Guidance GmbH");
    expect(rawReconstructedText).not.toContain("Mutated Legal Name GmbH");
  });

  it("reconstructs an issued Invoice PDF from its snapshot after Workspace sender changes", async () => {
    const workspaceBefore = await getWorkspace().pool.query<{ sender_name: string | null }>(
      "SELECT sender_name FROM workspaces WHERE id = $1",
      [DEFAULT_WORKSPACE_ID],
    );
    const previousSenderName = workspaceBefore.rows[0]!.sender_name;
    const operatorName = previousSenderName ?? DEFAULT_INVOICE_OPERATOR.name;

    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    const issued = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    expect(issued.status).toBe(201);
    const invoiceNumber = issued.headers.get("x-invoice-number")!;
    const originalText = normalizeInvoicePdfText(await pdfText(await issued.arrayBuffer()), {
      invoiceNumber,
      legalName: "BANDAO Guidance GmbH",
    });

    const row = await getWorkspace().pool.query<{ id: string }>(
      "SELECT id FROM invoices WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1",
      [DEFAULT_WORKSPACE_ID],
    );
    const invoiceId = row.rows[0]!.id;

    try {
      await getWorkspace().pool.query(
        "UPDATE workspaces SET sender_name = $2 WHERE id = $1",
        [DEFAULT_WORKSPACE_ID, "Mutated Operator Name"],
      );

      const reconstructed = await getWorkspace().app.request(`/api/invoices/${invoiceId}/pdf`);
      expect(reconstructed.status).toBe(200);

      const reconstructedBody = await reconstructed.arrayBuffer();
      const reconstructedText = normalizeInvoicePdfText(await pdfText(reconstructedBody), {
        invoiceNumber,
        legalName: "BANDAO Guidance GmbH",
      });

      expect(reconstructedText).toBe(originalText);

      const rawReconstructedText = await pdfText(reconstructedBody);
      expect(rawReconstructedText).toContain(operatorName);
      expect(rawReconstructedText).not.toContain("Mutated Operator Name");
    } finally {
      await getWorkspace().pool.query(
        "UPDATE workspaces SET sender_name = $2 WHERE id = $1",
        [DEFAULT_WORKSPACE_ID, previousSenderName],
      );
    }
  });

  it("lists issued Invoices with Recipient, Invoice Number, Billing Period, and total", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    const res = await getWorkspace().app.request("/api/invoices");
    expect(res.status).toBe(200);

    const data = (await res.json()) as {
      invoices: Array<{
        id: string;
        recipient: string;
        invoiceNumber: string;
        periodStart: string;
        periodEnd: string;
        totalAmount: number;
      }>;
    };

    expect(data.invoices).toHaveLength(1);
    expect(data.invoices[0]).toMatchObject({
      recipient: "BANDAO Guidance GmbH",
      invoiceNumber: "BAN2026001",
      periodStart: "2026-06-01",
      periodEnd: "2026-06-30",
      totalAmount: 60,
    });
    expect(data.invoices[0]!.id).toBeTruthy();
  });

  it("excludes voided Invoices from the list and PDF reconstruction", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    const row = await getWorkspace().pool.query<{ id: string }>(
      "SELECT id FROM invoices WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1",
      [DEFAULT_WORKSPACE_ID],
    );
    const invoiceId = row.rows[0]!.id;

    await getWorkspace().pool.query("UPDATE invoices SET status = 'voided' WHERE id = $1", [
      invoiceId,
    ]);

    const list = await getWorkspace().app.request("/api/invoices");
    expect((await list.json()).invoices).toHaveLength(0);

    const pdf = await getWorkspace().app.request(`/api/invoices/${invoiceId}/pdf`);
    expect(pdf.status).toBe(404);
  });

  it("exports sent invoices as Outgoing.zip with recipient/year tree layout", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    const issuedOnly = await getWorkspace().app.request("/api/invoices/export.zip");
    expect(issuedOnly.status).toBe(200);
    const issuedZip = await JSZip.loadAsync(await issuedOnly.arrayBuffer());
    expect(
      Object.keys(issuedZip.files).filter((path) => !issuedZip.files[path]!.dir),
    ).toEqual([]);

    const invoiceId = (
      await getWorkspace().pool.query<{ id: string }>(
        `
          SELECT id FROM invoices
          WHERE workspace_id = $1
          ORDER BY created_at DESC
          LIMIT 1
        `,
        [DEFAULT_WORKSPACE_ID],
      )
    ).rows[0]!.id;
    await getWorkspace().app.request(`/api/invoices/${invoiceId}/mark-sent`, {
      method: "POST",
    });

    const res = await getWorkspace().app.request("/api/invoices/export.zip");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/zip");
    expect(res.headers.get("content-disposition")).toContain('filename="Outgoing.zip"');

    const zip = await JSZip.loadAsync(await res.arrayBuffer());
    const paths = Object.keys(zip.files).filter((path) => !zip.files[path]!.dir);
    expect(paths).toEqual([
      "BANDAO/2026/BAN2026001_30_06_26_Invoice_Hannes_Duve_Bandao.pdf",
    ]);

    const pdf = await zip.file(paths[0]!)!.async("nodebuffer");
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");

    const text = await pdfText(
      pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer,
    );
    expect(text).toContain("BANDAO Guidance GmbH");
  });

  it("filters export.zip by client and year query parameters", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const acme = await createClient(getWorkspace().app, {
      name: "Acme Corp",
      legalName: "Acme Corporation",
      addressLine1: "Main Street 1",
      addressLine2: "10115 Berlin",
    });
    const bandaoProject = await createProject(getWorkspace().app, bandao.id, "Ondojo");
    const acmeProject = await createProject(getWorkspace().app, acme.id, "Website");

    const createEntry = (
      projectId: string,
      startedAt: string,
      endedAt: string,
    ) =>
      getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          description: "Billable work",
          startedAt,
          endedAt,
        }),
      });

    await createEntry(
      bandaoProject.id,
      "2026-05-01T10:00:00.000Z",
      "2026-05-01T11:00:00.000Z",
    );
    await createEntry(
      bandaoProject.id,
      "2026-06-01T10:00:00.000Z",
      "2026-06-01T11:00:00.000Z",
    );
    await createEntry(
      acmeProject.id,
      "2026-06-01T10:00:00.000Z",
      "2026-06-01T11:00:00.000Z",
    );

    await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-05-01",
        to: "2026-05-31",
      }),
    });
    await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });
    await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: acme.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    const toSend = await getWorkspace().pool.query<{ id: string }>(
      "SELECT id FROM invoices WHERE workspace_id = $1",
      [DEFAULT_WORKSPACE_ID],
    );
    for (const row of toSend.rows) {
      await getWorkspace().app.request(`/api/invoices/${row.id}/mark-sent`, {
        method: "POST",
      });
    }

    const clientFiltered = await getWorkspace().app.request(
      `/api/invoices/export.zip?client=${bandao.id}`,
    );
    const clientZip = await JSZip.loadAsync(await clientFiltered.arrayBuffer());
    const clientPaths = Object.keys(clientZip.files).filter(
      (path) => !clientZip.files[path]!.dir,
    );
    expect(clientPaths).toEqual([
      "BANDAO/2026/BAN2026001_31_05_26_Invoice_Hannes_Duve_Bandao.pdf",
      "BANDAO/2026/BAN2026002_30_06_26_Invoice_Hannes_Duve_Bandao.pdf",
    ]);

    const yearFiltered = await getWorkspace().app.request("/api/invoices/export.zip?year=2026");
    const yearZip = await JSZip.loadAsync(await yearFiltered.arrayBuffer());
    const yearPaths = Object.keys(yearZip.files).filter(
      (path) => !yearZip.files[path]!.dir,
    );
    expect(yearPaths).toHaveLength(3);
    expect(yearPaths).toContain(
      "ACMECORP/2026/ACM2026001_30_06_26_Invoice_Hannes_Duve_Acme Corp.pdf",
    );

    const bothFiltered = await getWorkspace().app.request(
      `/api/invoices/export.zip?client=${acme.id}&year=2026`,
    );
    const bothZip = await JSZip.loadAsync(await bothFiltered.arrayBuffer());
    const bothPaths = Object.keys(bothZip.files).filter(
      (path) => !bothZip.files[path]!.dir,
    );
    expect(bothPaths).toEqual([
      "ACMECORP/2026/ACM2026001_30_06_26_Invoice_Hannes_Duve_Acme Corp.pdf",
    ]);
  });

  it("rejects invalid export.zip query filters with 400", async () => {
    const invalidYear = await getWorkspace().app.request("/api/invoices/export.zip?year=abc");
    expect(invalidYear.status).toBe(400);
    expect(await invalidYear.json()).toEqual({
      error: "year must be a four-digit calendar year",
    });

    const invalidClient = await getWorkspace().app.request(
      "/api/invoices/export.zip?client=not-a-uuid",
    );
    expect(invalidClient.status).toBe(400);
    expect(await invalidClient.json()).toEqual({
      error: "client must be a valid client id",
    });
  });

  it("excludes voided and missing-snapshot invoices from export.zip", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    const row = await getWorkspace().pool.query<{ id: string }>(
      "SELECT id FROM invoices WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1",
      [DEFAULT_WORKSPACE_ID],
    );
    const invoiceId = row.rows[0]!.id;

    await getWorkspace().app.request(`/api/invoices/${invoiceId}/mark-sent`, {
      method: "POST",
    });

    const sentExport = await getWorkspace().app.request("/api/invoices/export.zip");
    const sentZip = await JSZip.loadAsync(await sentExport.arrayBuffer());
    expect(
      Object.keys(sentZip.files).filter((path) => !sentZip.files[path]!.dir),
    ).toHaveLength(1);

    await getWorkspace().pool.query("UPDATE invoices SET status = 'voided' WHERE id = $1", [
      invoiceId,
    ]);

    const voidedExport = await getWorkspace().app.request("/api/invoices/export.zip");
    const voidedZip = await JSZip.loadAsync(await voidedExport.arrayBuffer());
    expect(
      Object.keys(voidedZip.files).filter((path) => !voidedZip.files[path]!.dir),
    ).toHaveLength(0);

    await getWorkspace().pool.query(
      "UPDATE invoices SET status = 'sent', snapshot = NULL WHERE id = $1",
      [invoiceId],
    );

    const missingSnapshotExport = await getWorkspace().app.request("/api/invoices/export.zip");
    const missingSnapshotZip = await JSZip.loadAsync(
      await missingSnapshotExport.arrayBuffer(),
    );
    expect(
      Object.keys(missingSnapshotZip.files).filter(
        (path) => !missingSnapshotZip.files[path]!.dir,
      ),
    ).toHaveLength(0);
  });

  it("excludes Invoices with a missing snapshot from the list and PDF reconstruction", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    const row = await getWorkspace().pool.query<{ id: string }>(
      "SELECT id FROM invoices WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1",
      [DEFAULT_WORKSPACE_ID],
    );
    const invoiceId = row.rows[0]!.id;

    await getWorkspace().pool.query("UPDATE invoices SET snapshot = NULL WHERE id = $1", [invoiceId]);

    const list = await getWorkspace().app.request("/api/invoices");
    expect((await list.json()).invoices).toHaveLength(0);

    const pdf = await getWorkspace().app.request(`/api/invoices/${invoiceId}/pdf`);
    expect(pdf.status).toBe(404);
  });

  it("preview accepts a custom Invoice Number and reports whether it already exists", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        invoiceNumber: "2026010",
      }),
    });

    expect(preview.status).toBe(200);
    expect(preview.headers.get("x-invoice-number")).toBe("2026010");
    expect(preview.headers.get("x-suggested-invoice-number")).toBe("BAN2026001");
    expect(preview.headers.get("x-invoice-number-exists")).toBe("false");

    const text = await pdfText(await preview.arrayBuffer());
    expect(text).toContain("2026010");

    await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        invoiceNumber: "2026010",
        numberingStrategy: "from_last",
      }),
    });

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "More work",
        startedAt: "2026-07-18T10:00:00.000Z",
        endedAt: "2026-07-18T11:00:00.000Z",
      }),
    });

    const duplicatePreview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-07-01",
        to: "2026-07-31",
        invoiceNumber: "2026010",
      }),
    });

    expect(duplicatePreview.headers.get("x-invoice-number-exists")).toBe("true");
  });

  it("preview and issue accept a hyphen-separated Invoice Number", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        invoiceNumber: "BAN-2026-010",
      }),
    });

    expect(preview.status).toBe(200);
    expect(preview.headers.get("x-invoice-number")).toBe("BAN-2026-010");
    expect(preview.headers.get("x-suggested-invoice-number")).toBe("BAN2026001");

    const numberingPreview = await getWorkspace().app.request(
      `/api/invoices/numbering-preview?clientId=${bandao.id}&invoiceNumber=BAN-2026-010&year=2026`,
    );
    expect(numberingPreview.status).toBe(200);
    const numbering = (await numberingPreview.json()) as {
      nextIfIssued: { sequential: string; fromLast: string };
    };
    expect(numbering.nextIfIssued).toEqual({
      sequential: "BAN-2026-002",
      fromLast: "BAN-2026-011",
    });

    const issued = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        invoiceNumber: "BAN-2026-010",
        numberingStrategy: "from_last",
      }),
    });

    expect(issued.status).toBe(201);
    expect(issued.headers.get("x-invoice-number")).toBe("BAN-2026-010");
  });

  it("numbering-preview handles a hyphen-separated plain Invoice Number", async () => {
    const hannah = await createClient(getWorkspace().app, {
      name: "Hannah",
      legalName: "Hannah Coaching",
      addressLine1: "Main Street 1",
      addressLine2: "10115 Berlin",
    });
    const coaching = await createProject(getWorkspace().app, hannah.id, "Coaching");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: coaching.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    const numberingPreview = await getWorkspace().app.request(
      `/api/invoices/numbering-preview?clientId=${hannah.id}&invoiceNumber=2026-010&year=2026&usePrefix=false`,
    );
    expect(numberingPreview.status).toBe(200);
    const numbering = (await numberingPreview.json()) as {
      nextIfIssued: { sequential: string; fromLast: string };
    };
    expect(numbering.nextIfIssued).toEqual({
      sequential: "2026-002",
      fromLast: "2026-011",
    });
  });

  it("suggests sequence-before-year Invoice Numbers and persists the Client preference", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        invoiceNumberSeqBeforeYear: true,
      }),
    });

    expect(preview.status).toBe(200);
    expect(preview.headers.get("x-suggested-invoice-number")).toBe("BAN-001-2026");
    expect(preview.headers.get("x-invoice-number")).toBe("BAN-001-2026");

    const issued = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        invoiceNumberSeqBeforeYear: true,
      }),
    });

    expect(issued.status).toBe(201);
    expect(issued.headers.get("x-invoice-number")).toBe("BAN-001-2026");

    const client = await getWorkspace().app.request(`/api/clients/${bandao.id}`);
    expect((await client.json()).invoiceNumberSeqBeforeYear).toBe(true);

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "More work",
        startedAt: "2026-07-18T10:00:00.000Z",
        endedAt: "2026-07-18T11:00:00.000Z",
      }),
    });

    const nextPreview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-07-01",
        to: "2026-07-31",
      }),
    });

    expect(nextPreview.headers.get("x-suggested-invoice-number")).toBe("BAN-002-2026");
  });

  it("follows hyphenated year-first format from the Client's last issued Invoice Number", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    const issued = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        invoiceNumber: "BAN-2026-010",
        numberingStrategy: "from_last",
      }),
    });
    expect(issued.status).toBe(201);

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "More work",
        startedAt: "2026-07-18T10:00:00.000Z",
        endedAt: "2026-07-18T11:00:00.000Z",
      }),
    });

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-07-01",
        to: "2026-07-31",
      }),
    });

    expect(preview.headers.get("x-suggested-invoice-number")).toBe("BAN-2026-011");
  });

  it("accepts compact sequence-before-year Invoice Numbers and follows that format afterward", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        invoiceNumberSeqBeforeYear: true,
        invoiceNumber: "BAN0012026",
      }),
    });

    expect(preview.status).toBe(200);
    expect(preview.headers.get("x-invoice-number")).toBe("BAN0012026");

    const issued = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        invoiceNumberSeqBeforeYear: true,
        invoiceNumber: "BAN0012026",
        numberingStrategy: "sequential",
      }),
    });
    expect(issued.status).toBe(201);

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "More work",
        startedAt: "2026-07-18T10:00:00.000Z",
        endedAt: "2026-07-18T11:00:00.000Z",
      }),
    });

    const nextPreview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-07-01",
        to: "2026-07-31",
        invoiceNumberSeqBeforeYear: true,
      }),
    });

    expect(nextPreview.headers.get("x-suggested-invoice-number")).toBe("BAN0022026");
  });

  it("preserves separator style when switching between year-first and sequence-before-year", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    const issued = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        invoiceNumber: "BAN2026010",
        numberingStrategy: "sequential",
      }),
    });
    expect(issued.status).toBe(201);

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "More work",
        startedAt: "2026-07-18T10:00:00.000Z",
        endedAt: "2026-07-18T11:00:00.000Z",
      }),
    });

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-07-01",
        to: "2026-07-31",
        invoiceNumberSeqBeforeYear: true,
      }),
    });

    expect(preview.headers.get("x-suggested-invoice-number")).toBe("BAN0022026");
  });

  it("issues with an edited Invoice Number and persists the chosen numbering strategy", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    const createEntry = (from: string, to: string) =>
      getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: ondojo.id,
          description: "Work",
          startedAt: `${from}T10:00:00.000Z`,
          endedAt: `${to}T11:00:00.000Z`,
        }),
      });

    await createEntry("2026-05-01", "2026-05-01");
    await createEntry("2026-06-01", "2026-06-01");
    await createEntry("2026-07-01", "2026-07-01");

    const may = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-05-01",
        to: "2026-05-31",
        invoiceNumber: "2026010",
        numberingStrategy: "sequential",
      }),
    });
    expect(may.status).toBe(201);
    expect(may.headers.get("x-invoice-number")).toBe("2026010");

    const june = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });
    expect(june.headers.get("x-invoice-number")).toBe("BAN2026002");

    await createEntry("2026-08-01", "2026-08-01");

    const august = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-08-01",
        to: "2026-08-31",
        invoiceNumber: "2026020",
        numberingStrategy: "from_last",
      }),
    });
    expect(august.headers.get("x-invoice-number")).toBe("2026020");

    await createEntry("2026-09-01", "2026-09-01");

    const september = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-09-01",
        to: "2026-09-30",
      }),
    });
    expect(september.headers.get("x-invoice-number")).toBe("BAN2026003");
  });

  it("returns numbering previews for an edited Invoice Number", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });

    const res = await getWorkspace().app.request(
      `/api/invoices/numbering-preview?clientId=${bandao.id}&invoiceNumber=2026010&year=2026`,
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      exists: false,
      suggestedNumber: "BAN2026001",
      nextIfIssued: {
        sequential: "BAN2026002",
        fromLast: "BAN2026001",
      },
    });
  });

  it("rejects issue when Invoice Number is overridden without numberingStrategy", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    const res = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        invoiceNumber: "2026010",
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "numberingStrategy is required when overriding Invoice Number",
    });
  });

  it("rejects preview when the Client name yields no valid Invoice Prefix", async () => {
    const numeric = await createClient(getWorkspace().app, {
      name: "123",
      legalName: "Numeric Corp",
      addressLine1: "Main Street 1",
      addressLine2: "10115 Berlin",
    });
    const project = await createProject(getWorkspace().app, numeric.id, "Work");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: project.id,
        description: "Billable work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });

    const preview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: numeric.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    expect(preview.status).toBe(400);
    expect(await preview.json()).toEqual({
      error: "invoicePrefix must be 1-6 letters or digits",
    });
  });

  it("suggests prefixed Invoice Numbers per Client (Bandao BAN, Hannah HAN)", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const hannah = await createClient(getWorkspace().app, {
      name: "Hannah",
      legalName: "Hannah Coaching",
      addressLine1: "Main Street 1",
      addressLine2: "10115 Berlin",
    });
    const bandaoProject = await createProject(getWorkspace().app, bandao.id, "Ondojo");
    const hannahProject = await createProject(getWorkspace().app, hannah.id, "Coaching");

    const createEntry = (projectId: string, from: string, to: string) =>
      getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          description: "Work",
          startedAt: `${from}T10:00:00.000Z`,
          endedAt: `${to}T11:00:00.000Z`,
        }),
      });

    await createEntry(bandaoProject.id, "2026-06-01", "2026-06-01");
    await createEntry(hannahProject.id, "2026-06-01", "2026-06-01");

    const bandaoInvoice = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });
    const hannahInvoice = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: hannah.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    expect(bandaoInvoice.headers.get("x-invoice-number")).toBe("BAN2026001");
    expect(hannahInvoice.headers.get("x-invoice-number")).toBe("HAN2026001");
  });

  it("rejects workspace-wide duplicate Invoice Numbers across Clients", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const hannah = await createClient(getWorkspace().app, {
      name: "Hannah",
      legalName: "Hannah Coaching",
      addressLine1: "Main Street 1",
      addressLine2: "10115 Berlin",
    });
    const bandaoProject = await createProject(getWorkspace().app, bandao.id, "Ondojo");
    const hannahProject = await createProject(getWorkspace().app, hannah.id, "Coaching");

    const createEntry = (projectId: string, from: string, to: string) =>
      getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          description: "Work",
          startedAt: `${from}T10:00:00.000Z`,
          endedAt: `${to}T11:00:00.000Z`,
        }),
      });

    await createEntry(bandaoProject.id, "2026-06-01", "2026-06-01");
    await createEntry(hannahProject.id, "2026-07-01", "2026-07-01");

    const bandaoIssued = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });
    expect(bandaoIssued.status).toBe(201);
    expect(bandaoIssued.headers.get("x-invoice-number")).toBe("BAN2026001");

    const hannahDuplicate = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: hannah.id,
        from: "2026-07-01",
        to: "2026-07-31",
        invoiceNumber: "BAN2026001",
        numberingStrategy: "sequential",
      }),
    });

    expect(hannahDuplicate.status).toBe(409);
    expect(await hannahDuplicate.json()).toEqual({
      error: "Invoice Number already exists in this Workspace",
    });
  });

  it("increments the per-Client prefixed counter across multiple invoices", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    const createEntry = (from: string, to: string) =>
      getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: ondojo.id,
          description: "Work",
          startedAt: `${from}T10:00:00.000Z`,
          endedAt: `${to}T11:00:00.000Z`,
        }),
      });

    await createEntry("2026-05-01", "2026-05-01");
    await createEntry("2026-06-01", "2026-06-01");

    const may = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-05-01",
        to: "2026-05-31",
      }),
    });
    const june = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    expect(may.headers.get("x-invoice-number")).toBe("BAN2026001");
    expect(june.headers.get("x-invoice-number")).toBe("BAN2026002");
  });

  it("uses the workspace-global plain pool when usePrefix is false", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const hannah = await createClient(getWorkspace().app, {
      name: "Hannah",
      legalName: "Hannah Coaching",
      addressLine1: "Main Street 1",
      addressLine2: "10115 Berlin",
    });
    const bandaoProject = await createProject(getWorkspace().app, bandao.id, "Ondojo");
    const hannahProject = await createProject(getWorkspace().app, hannah.id, "Coaching");

    const createEntry = (projectId: string, from: string, to: string) =>
      getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          description: "Work",
          startedAt: `${from}T10:00:00.000Z`,
          endedAt: `${to}T11:00:00.000Z`,
        }),
      });

    await createEntry(bandaoProject.id, "2026-06-01", "2026-06-01");
    await createEntry(hannahProject.id, "2026-06-01", "2026-06-01");

    const bandaoPrefixed = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });
    const hannahPrefixed = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: hannah.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    expect(bandaoPrefixed.headers.get("x-invoice-number")).toBe("BAN2026001");
    expect(hannahPrefixed.headers.get("x-invoice-number")).toBe("HAN2026001");

    await createEntry(bandaoProject.id, "2026-07-01", "2026-07-01");

    const bandaoPlainPreview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-07-01",
        to: "2026-07-31",
        usePrefix: false,
      }),
    });
    expect(bandaoPlainPreview.status).toBe(200);
    expect(bandaoPlainPreview.headers.get("x-suggested-invoice-number")).toBe(
      "2026001",
    );

    const bandaoPlain = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-07-01",
        to: "2026-07-31",
        usePrefix: false,
      }),
    });
    expect(bandaoPlain.status).toBe(201);
    expect(bandaoPlain.headers.get("x-invoice-number")).toBe("2026001");

    const bandaoClient = await (
      await getWorkspace().app.request(`/api/clients/${bandao.id}`)
    ).json();
    expect(bandaoClient.invoicePrefix).toBe("BAN");

    await createEntry(hannahProject.id, "2026-07-01", "2026-07-01");

    const hannahPlainPreview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: hannah.id,
        from: "2026-07-01",
        to: "2026-07-31",
        usePrefix: false,
      }),
    });
    expect(hannahPlainPreview.headers.get("x-suggested-invoice-number")).toBe(
      "2026002",
    );

    const hannahPlain = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: hannah.id,
        from: "2026-07-01",
        to: "2026-07-31",
        usePrefix: false,
      }),
    });
    expect(hannahPlain.headers.get("x-invoice-number")).toBe("2026002");

    await createEntry(hannahProject.id, "2026-08-01", "2026-08-01");

    const hannahPrefixedPreview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: hannah.id,
        from: "2026-08-01",
        to: "2026-08-31",
      }),
    });
    expect(hannahPrefixedPreview.headers.get("x-suggested-invoice-number")).toBe(
      "HAN2026003",
    );
  });

  it("rejects workspace-wide duplicate plain Invoice Numbers across Clients", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const hannah = await createClient(getWorkspace().app, {
      name: "Hannah",
      legalName: "Hannah Coaching",
      addressLine1: "Main Street 1",
      addressLine2: "10115 Berlin",
    });
    const bandaoProject = await createProject(getWorkspace().app, bandao.id, "Ondojo");
    const hannahProject = await createProject(getWorkspace().app, hannah.id, "Coaching");

    const createEntry = (projectId: string, from: string, to: string) =>
      getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          description: "Work",
          startedAt: `${from}T10:00:00.000Z`,
          endedAt: `${to}T11:00:00.000Z`,
        }),
      });

    await createEntry(bandaoProject.id, "2026-06-01", "2026-06-01");
    await createEntry(hannahProject.id, "2026-07-01", "2026-07-01");

    const bandaoPlain = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        usePrefix: false,
      }),
    });
    expect(bandaoPlain.status).toBe(201);
    expect(bandaoPlain.headers.get("x-invoice-number")).toBe("2026001");

    const hannahDuplicate = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: hannah.id,
        from: "2026-07-01",
        to: "2026-07-31",
        usePrefix: false,
        invoiceNumber: "2026001",
        numberingStrategy: "sequential",
      }),
    });

    expect(hannahDuplicate.status).toBe(409);
    expect(await hannahDuplicate.json()).toEqual({
      error: "Invoice Number already exists in this Workspace",
    });
  });

  it("returns plain numbering previews when usePrefix is false", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const hannah = await createClient(getWorkspace().app, {
      name: "Hannah",
      legalName: "Hannah Coaching",
      addressLine1: "Main Street 1",
      addressLine2: "10115 Berlin",
    });
    const bandaoProject = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: bandaoProject.id,
        description: "Work",
        startedAt: "2026-06-01T10:00:00.000Z",
        endedAt: "2026-06-01T11:00:00.000Z",
      }),
    });

    await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        usePrefix: false,
      }),
    });

    const res = await getWorkspace().app.request(
      `/api/invoices/numbering-preview?clientId=${hannah.id}&invoiceNumber=2026010&year=2026&usePrefix=false`,
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      exists: false,
      suggestedNumber: "2026002",
      nextIfIssued: {
        sequential: "2026003",
        fromLast: "2026011",
      },
    });
  });

  it("persists plain numbering strategy to the workspace pool when usePrefix is false", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    const createEntry = (from: string, to: string) =>
      getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: ondojo.id,
          description: "Work",
          startedAt: `${from}T10:00:00.000Z`,
          endedAt: `${to}T11:00:00.000Z`,
        }),
      });

    await createEntry("2026-05-01", "2026-05-01");
    await createEntry("2026-06-01", "2026-06-01");
    await createEntry("2026-07-01", "2026-07-01");
    await createEntry("2026-08-01", "2026-08-01");

    const may = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-05-01",
        to: "2026-05-31",
        usePrefix: false,
        invoiceNumber: "2026010",
        numberingStrategy: "sequential",
      }),
    });
    expect(may.status).toBe(201);
    expect(may.headers.get("x-invoice-number")).toBe("2026010");

    const june = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        usePrefix: false,
      }),
    });
    expect(june.headers.get("x-invoice-number")).toBe("2026002");

    await createEntry("2026-09-01", "2026-09-01");

    const august = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-08-01",
        to: "2026-08-31",
        usePrefix: false,
        invoiceNumber: "2026020",
        numberingStrategy: "from_last",
      }),
    });
    expect(august.headers.get("x-invoice-number")).toBe("2026020");

    await createEntry("2026-10-01", "2026-10-01");

    const september = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-09-01",
        to: "2026-09-30",
        usePrefix: false,
      }),
    });
    expect(september.headers.get("x-invoice-number")).toBe("2026021");
  });

  it("does not let a prefixed override on one Client affect another Client's prefixed sequence", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const hannah = await createClient(getWorkspace().app, {
      name: "Hannah",
      legalName: "Hannah Coaching",
      addressLine1: "Main Street 1",
      addressLine2: "10115 Berlin",
    });
    const bandaoProject = await createProject(getWorkspace().app, bandao.id, "Ondojo");
    const hannahProject = await createProject(getWorkspace().app, hannah.id, "Coaching");

    const createEntry = (projectId: string, from: string, to: string) =>
      getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          description: "Work",
          startedAt: `${from}T10:00:00.000Z`,
          endedAt: `${to}T11:00:00.000Z`,
        }),
      });

    await createEntry(bandaoProject.id, "2026-06-01", "2026-06-01");
    await createEntry(hannahProject.id, "2026-06-01", "2026-06-01");

    const bandaoOverride = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        invoiceNumber: "2026010",
        numberingStrategy: "from_last",
      }),
    });
    expect(bandaoOverride.status).toBe(201);
    expect(bandaoOverride.headers.get("x-invoice-number")).toBe("2026010");

    await createEntry(hannahProject.id, "2026-07-01", "2026-07-01");

    const hannahIssue = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: hannah.id,
        from: "2026-07-01",
        to: "2026-07-31",
      }),
    });
    expect(hannahIssue.status).toBe(201);
    expect(hannahIssue.headers.get("x-invoice-number")).toBe("HAN2026001");
  });

  it("applies a plain override workspace-wide for subsequent plain suggestions", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const hannah = await createClient(getWorkspace().app, {
      name: "Hannah",
      legalName: "Hannah Coaching",
      addressLine1: "Main Street 1",
      addressLine2: "10115 Berlin",
    });
    const bandaoProject = await createProject(getWorkspace().app, bandao.id, "Ondojo");
    const hannahProject = await createProject(getWorkspace().app, hannah.id, "Coaching");

    const createEntry = (projectId: string, from: string, to: string) =>
      getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          description: "Work",
          startedAt: `${from}T10:00:00.000Z`,
          endedAt: `${to}T11:00:00.000Z`,
        }),
      });

    await createEntry(bandaoProject.id, "2026-06-01", "2026-06-01");
    await createEntry(hannahProject.id, "2026-06-01", "2026-06-01");

    const bandaoOverride = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        usePrefix: false,
        invoiceNumber: "2026010",
        numberingStrategy: "sequential",
      }),
    });
    expect(bandaoOverride.status).toBe(201);
    expect(bandaoOverride.headers.get("x-invoice-number")).toBe("2026010");

    await createEntry(hannahProject.id, "2026-07-01", "2026-07-01");

    const hannahPreview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: hannah.id,
        from: "2026-07-01",
        to: "2026-07-31",
        usePrefix: false,
      }),
    });
    expect(hannahPreview.headers.get("x-suggested-invoice-number")).toBe(
      "2026002",
    );

    const hannahIssue = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: hannah.id,
        from: "2026-07-01",
        to: "2026-07-31",
        usePrefix: false,
      }),
    });
    expect(hannahIssue.headers.get("x-invoice-number")).toBe("2026002");
  });

  it("applies a plain from_last override workspace-wide for subsequent plain suggestions", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const hannah = await createClient(getWorkspace().app, {
      name: "Hannah",
      legalName: "Hannah Coaching",
      addressLine1: "Main Street 1",
      addressLine2: "10115 Berlin",
    });
    const bandaoProject = await createProject(getWorkspace().app, bandao.id, "Ondojo");
    const hannahProject = await createProject(getWorkspace().app, hannah.id, "Coaching");

    const createEntry = (projectId: string, from: string, to: string) =>
      getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          description: "Work",
          startedAt: `${from}T10:00:00.000Z`,
          endedAt: `${to}T11:00:00.000Z`,
        }),
      });

    await createEntry(bandaoProject.id, "2026-06-01", "2026-06-01");
    await createEntry(hannahProject.id, "2026-06-01", "2026-06-01");

    const bandaoOverride = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        usePrefix: false,
        invoiceNumber: "2026010",
        numberingStrategy: "from_last",
      }),
    });
    expect(bandaoOverride.status).toBe(201);
    expect(bandaoOverride.headers.get("x-invoice-number")).toBe("2026010");

    await createEntry(hannahProject.id, "2026-07-01", "2026-07-01");

    const hannahPreview = await getWorkspace().app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: hannah.id,
        from: "2026-07-01",
        to: "2026-07-31",
        usePrefix: false,
      }),
    });
    expect(hannahPreview.headers.get("x-suggested-invoice-number")).toBe(
      "2026011",
    );

    const hannahIssue = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: hannah.id,
        from: "2026-07-01",
        to: "2026-07-31",
        usePrefix: false,
      }),
    });
    expect(hannahIssue.headers.get("x-invoice-number")).toBe("2026011");
  });

  it("rejects plain issue when Invoice Number is overridden without numberingStrategy", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Work",
        startedAt: "2026-06-01T10:00:00.000Z",
        endedAt: "2026-06-01T11:00:00.000Z",
      }),
    });

    const res = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        usePrefix: false,
        invoiceNumber: "2026010",
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "numberingStrategy is required when overriding Invoice Number",
    });
  });

  it("persists Invoice Prefix to the Client on issue", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Work",
        startedAt: "2026-06-01T10:00:00.000Z",
        endedAt: "2026-06-01T11:00:00.000Z",
      }),
    });

    const issued = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
        invoicePrefix: "BD",
      }),
    });
    expect(issued.status).toBe(201);
    expect(issued.headers.get("x-invoice-number")).toBe("BD2026001");

    const client = await (
      await getWorkspace().app.request(`/api/clients/${bandao.id}`)
    ).json();
    expect(client.invoicePrefix).toBe("BD");
  });

  it("lists issued and sent invoices with status; PDF works for both", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "June work",
        startedAt: "2026-06-18T10:00:00.000Z",
        endedAt: "2026-06-18T11:00:00.000Z",
      }),
    });
    await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "May work",
        startedAt: "2026-05-10T10:00:00.000Z",
        endedAt: "2026-05-10T11:00:00.000Z",
      }),
    });
    await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-05-01",
        to: "2026-05-31",
      }),
    });

    const mayId = (
      await getWorkspace().pool.query<{ id: string }>(
        `SELECT id FROM invoices WHERE workspace_id = $1 AND period_end = '2026-05-31'`,
        [DEFAULT_WORKSPACE_ID],
      )
    ).rows[0]!.id;
    await getWorkspace().app.request(`/api/invoices/${mayId}/mark-sent`, { method: "POST" });

    const list = await (
      await getWorkspace().app.request("/api/invoices")
    ).json();
    expect(list.invoices).toHaveLength(2);
    const byPeriod = Object.fromEntries(
      list.invoices.map((inv: { periodEnd: string; status: string }) => [
        inv.periodEnd,
        inv.status,
      ]),
    );
    expect(byPeriod["2026-06-30"]).toBe("issued");
    expect(byPeriod["2026-05-31"]).toBe("sent");

    const juneId = list.invoices.find(
      (inv: { periodEnd: string }) => inv.periodEnd === "2026-06-30",
    )!.id;
    expect((await getWorkspace().app.request(`/api/invoices/${juneId}/pdf`)).status).toBe(
      200,
    );
    expect((await getWorkspace().app.request(`/api/invoices/${mayId}/pdf`)).status).toBe(
      200,
    );
  });

  it("rewrites the issuance snapshot while issued and rejects edits after Sent", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "First line",
        startedAt: "2026-06-10T10:00:00.000Z",
        endedAt: "2026-06-10T11:00:00.000Z",
      }),
    });
    await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    await getWorkspace().app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Second line",
        startedAt: "2026-06-20T10:00:00.000Z",
        endedAt: "2026-06-20T12:00:00.000Z",
      }),
    });

    const invoiceId = (
      await getWorkspace().pool.query<{ id: string }>(
        `
          SELECT id FROM invoices
          WHERE workspace_id = $1
          ORDER BY created_at DESC
          LIMIT 1
        `,
        [DEFAULT_WORKSPACE_ID],
      )
    ).rows[0]!.id;

    const patched = await getWorkspace().app.request(`/api/invoices/${invoiceId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });
    expect(patched.status).toBe(200);

    const row = await getWorkspace().pool.query<{
      snapshot: InvoiceIssuanceSnapshot;
      total_amount: string;
    }>("SELECT snapshot, total_amount::text FROM invoices WHERE id = $1", [invoiceId]);
    expect(row.rows[0]!.snapshot.lines).toHaveLength(2);
    expect(Number(row.rows[0]!.total_amount)).toBe(180);

    await getWorkspace().app.request(`/api/invoices/${invoiceId}/mark-sent`, {
      method: "POST",
    });

    const afterSent = await getWorkspace().app.request(`/api/invoices/${invoiceId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });
    expect(afterSent.status).toBe(409);
  });

  it("voids a sent invoice, frees entries, and allows reissue for the same billing month", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(getWorkspace().app, bandao.id, "Ondojo");

    const entry = await (
      await getWorkspace().app.request("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: ondojo.id,
          description: "Billable work",
          startedAt: "2026-06-18T10:00:00.000Z",
          endedAt: "2026-06-18T11:00:00.000Z",
        }),
      })
    ).json();

    await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });

    const firstId = (
      await getWorkspace().pool.query<{ id: string; invoice_number: string }>(
        `
          SELECT id, invoice_number
          FROM invoices
          WHERE workspace_id = $1
          ORDER BY created_at DESC
          LIMIT 1
        `,
        [DEFAULT_WORKSPACE_ID],
      )
    ).rows[0]!;

    const markSent = await getWorkspace().app.request(
      `/api/invoices/${firstId.id}/mark-sent`,
      { method: "POST" },
    );
    expect(markSent.status).toBe(200);

    const voided = await getWorkspace().app.request(
      `/api/invoices/${firstId.id}/mark-void`,
      { method: "POST" },
    );
    expect(voided.status).toBe(200);
    expect(await voided.json()).toMatchObject({
      id: firstId.id,
      status: "voided",
    });

    const listed = await (
      await getWorkspace().app.request("/api/time-entries?date=2026-06-18")
    ).json();
    expect(listed.entries[0].invoiced).toBe(false);

    const patch = await getWorkspace().app.request(`/api/time-entries/${entry.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ description: "After void" }),
    });
    expect(patch.status).toBe(200);

    const reissue = await getWorkspace().app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-06-01",
        to: "2026-06-30",
      }),
    });
    expect(reissue.status).toBe(201);
    expect(reissue.headers.get("x-invoice-number")).not.toBe(firstId.invoice_number);

    const list = await (await getWorkspace().app.request("/api/invoices")).json();
    expect(list.invoices).toHaveLength(1);
    expect(list.invoices[0].status).toBe("issued");
  });

  it("stores Recipient email, greeting, and email templates on Client and Workspace", async () => {
    const bandao = await createClient(getWorkspace().app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });

    const patchedClient = await getWorkspace().app.request(`/api/clients/${bandao.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientEmail: "billing@bandao.example",
        emailGreetingName: "Anna",
        invoiceEmailSubject: "Invoice {{invoiceNumber}}",
        invoiceEmailBody: "Hallo {{greetingName}},",
      }),
    });
    expect(patchedClient.status).toBe(200);
    expect(await patchedClient.json()).toMatchObject({
      recipientEmail: "billing@bandao.example",
      emailGreetingName: "Anna",
      invoiceEmailSubject: "Invoice {{invoiceNumber}}",
      invoiceEmailBody: "Hallo {{greetingName}},",
    });

    const workspace = await getWorkspace().app.request("/api/workspace/invoice-email-template", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        invoiceEmailSubject: "Workspace subject {{invoiceNumber}}",
        invoiceEmailBody: "Workspace body",
      }),
    });
    expect(workspace.status).toBe(200);
    expect(await workspace.json()).toMatchObject({
      invoiceEmailSubject: "Workspace subject {{invoiceNumber}}",
      invoiceEmailBody: "Workspace body",
    });
  });

  it("summarizes per-Client month readiness with incomplete entries and blockers", async () => {
    const { app } = getWorkspace();
    const bandao = await createClient(app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const hannah = await createClient(app, {
      name: "Hannah",
    });
    const ondojo = await createProject(app, bandao.id, "Ondojo");
    const coaching = await createProject(app, hannah.id, "Coaching");

    await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "App Development",
        startedAt: "2026-10-05T10:00:00.000Z",
        endedAt: "2026-10-05T11:00:00.000Z",
      }),
    });
    const incompleteRes = await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "",
        startedAt: "2026-10-06T10:00:00.000Z",
        endedAt: "2026-10-06T11:00:00.000Z",
      }),
    });
    expect(incompleteRes.status).toBe(201);
    const incomplete = (await incompleteRes.json()) as { id: string };

    await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: coaching.id,
        description: "Session",
        startedAt: "2026-10-07T10:00:00.000Z",
        endedAt: "2026-10-07T12:00:00.000Z",
      }),
    });

    const res = await app.request(
      "/api/invoices/month-readiness?from=2026-10-01&to=2026-10-31",
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      from: string | null;
      to: string | null;
      monthClosed: boolean;
      invoiceSenderConfigured: boolean;
      clients: Array<{
        clientId: string;
        clientName: string;
        from: string;
        to: string;
        billableCompleteCount: number;
        stoppedEntryCount: number;
        unbilledAmount: number;
        invoiceStatus: string;
        missingRecipient: boolean;
        incompleteEntries: Array<{ id: string }>;
      }>;
    };

    expect(body.from).toBe("2026-10-01");
    expect(body.to).toBe("2026-10-31");
    expect(body.monthClosed).toBe(false);
    expect(body.invoiceSenderConfigured).toBe(true);
    expect(body.clients.map((c) => c.clientName)).toEqual(["Bandao", "Hannah"]);

    const bandaoRow = body.clients[0]!;
    expect(bandaoRow).toMatchObject({
      clientId: bandao.id,
      from: "2026-10-01",
      to: "2026-10-31",
      billableCompleteCount: 1,
      stoppedEntryCount: 2,
      missingRecipient: false,
      invoiceStatus: "none",
    });
    expect(bandaoRow.incompleteEntries).toEqual([
      expect.objectContaining({ id: incomplete.id }),
    ]);
    expect(bandaoRow.unbilledAmount).toBeGreaterThan(0);

    expect(body.clients[1]).toMatchObject({
      clientId: hannah.id,
      from: "2026-10-01",
      to: "2026-10-31",
      billableCompleteCount: 1,
      stoppedEntryCount: 1,
      missingRecipient: true,
      invoiceStatus: "none",
      incompleteEntries: [],
    });
  });

  it("counts cross-month period entries and matches Invoice by period overlap", async () => {
    const { app } = getWorkspace();
    const bandao = await createClient(app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    const ondojo = await createProject(app, bandao.id, "Ondojo");

    await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "October day",
        startedAt: "2026-10-27T10:00:00.000Z",
        endedAt: "2026-10-27T11:00:00.000Z",
      }),
    });
    await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "November day",
        startedAt: "2026-11-10T10:00:00.000Z",
        endedAt: "2026-11-10T11:00:00.000Z",
      }),
    });

    const beforeIssue = await app.request(
      "/api/invoices/month-readiness?from=2026-10-25&to=2026-11-21",
    );
    expect(beforeIssue.status).toBe(200);
    const beforeBody = (await beforeIssue.json()) as {
      clients: Array<{
        billableCompleteCount: number;
        unbilledAmount: number;
        invoiceStatus: string;
        from: string;
        to: string;
      }>;
    };
    expect(beforeBody.clients[0]).toMatchObject({
      from: "2026-10-25",
      to: "2026-11-21",
      billableCompleteCount: 2,
      invoiceStatus: "none",
    });
    expect(beforeBody.clients[0]!.unbilledAmount).toBeGreaterThan(0);

    const issued = await app.request("/api/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-10-25",
        to: "2026-11-21",
      }),
    });
    expect(issued.status).toBe(201);

    const afterIssue = await app.request(
      "/api/invoices/month-readiness?from=2026-10-25&to=2026-11-21",
    );
    const afterBody = (await afterIssue.json()) as {
      monthClosed: boolean;
      clients: Array<{ invoiceStatus: string }>;
    };
    expect(afterBody.clients[0]!.invoiceStatus).toBe("issued");
    expect(afterBody.monthClosed).toBe(true);
  });

  it("uses each Client's suggested Billing Period when from/to are omitted", async () => {
    const { app } = getWorkspace();
    const sliding = await createClient(app, {
      name: "Sliding Co",
      legalName: "Sliding GmbH",
      addressLine1: "Main 1",
      addressLine2: "80000 Munich",
    });
    const calendar = await createClient(app, {
      name: "Calendar Co",
      legalName: "Calendar GmbH",
      addressLine1: "Side 2",
      addressLine2: "80000 Munich",
    });
    const slidingProject = await createProject(app, sliding.id, "Slide");
    const calendarProject = await createProject(app, calendar.id, "Cal");

    // Establish sliding cycle via a prior issued period (Sep 25 – Oct 24)
    await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: slidingProject.id,
        description: "Prior cycle",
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

    // Current open sliding period: Oct 25 – Nov 24
    await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: slidingProject.id,
        description: "Open sliding Oct",
        startedAt: "2026-10-27T10:00:00.000Z",
        endedAt: "2026-10-27T11:00:00.000Z",
      }),
    });
    const timeZone = await getWorkspaceCalendarTimezone(
      getWorkspace().pool,
      DEFAULT_WORKSPACE_ID,
    );
    const expectedCalendar = calendarMonthPeriod(
      referenceDateFromLocalDateKey(toLocalDateKey(new Date(), timeZone)),
    );
    const midMonthDay = expectedCalendar.from.slice(0, 8) + "05";

    await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: calendarProject.id,
        description: "Calendar month work",
        startedAt: `${midMonthDay}T10:00:00.000Z`,
        endedAt: `${midMonthDay}T11:00:00.000Z`,
      }),
    });

    const res = await app.request("/api/invoices/month-readiness");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      from: string | null;
      to: string | null;
      clients: Array<{
        clientId: string;
        from: string;
        to: string;
        billableCompleteCount: number;
      }>;
    };

    expect(body.from).toBeNull();
    expect(body.to).toBeNull();

    const slidingRow = body.clients.find((c) => c.clientId === sliding.id)!;
    expect(slidingRow).toMatchObject({
      from: "2026-10-25",
      to: "2026-11-24",
      billableCompleteCount: 1,
    });

    const calendarRow = body.clients.find((c) => c.clientId === calendar.id)!;
    expect(calendarRow.from).toBe(expectedCalendar.from);
    expect(calendarRow.to).toBe(expectedCalendar.to);
    expect(calendarRow.billableCompleteCount).toBe(1);
  });

  it("reports over-cap hours on month-readiness for a Client Monthly Hour Cap", async () => {
    const { app } = getWorkspace();
    const bandao = await createClient(app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    await app.request(`/api/clients/${bandao.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ monthlyHourCap: 3 }),
    });
    const ondojo = await createProject(app, bandao.id, "Ondojo");

    await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Dev",
        startedAt: "2026-10-05T08:00:00.000Z",
        endedAt: "2026-10-05T12:00:00.000Z",
      }),
    });
    await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "",
        startedAt: "2026-10-06T08:00:00.000Z",
        endedAt: "2026-10-06T10:30:00.000Z",
      }),
    });

    const res = await app.request(
      "/api/invoices/month-readiness?from=2026-10-01&to=2026-10-31",
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      clients: Array<{
        clientId: string;
        monthlyHourCap: number | null;
        trackedHours: number | null;
        overCapByHours: number | null;
      }>;
    };

    expect(body.clients[0]).toMatchObject({
      clientId: bandao.id,
      monthlyHourCap: 3,
      trackedHours: 6.5,
      overCapByHours: 3.5,
    });
  });

  it("preview emits X-Over-Cap-Warning when over cap and omits when under, at, or uncapped", async () => {
    const { app } = getWorkspace();
    const bandao = await createClient(app, {
      name: "Bandao",
      legalName: "BANDAO Guidance GmbH",
      addressLine1: "Schloßbergstraße 1",
      addressLine2: "82319 Starnberg",
    });
    await app.request(`/api/clients/${bandao.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ monthlyHourCap: 3 }),
    });
    const ondojo = await createProject(app, bandao.id, "Ondojo");

    await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "Dev",
        startedAt: "2026-10-05T08:00:00.000Z",
        endedAt: "2026-10-05T12:00:00.000Z",
      }),
    });
    await app.request("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: ondojo.id,
        description: "More",
        startedAt: "2026-10-06T08:00:00.000Z",
        endedAt: "2026-10-06T10:30:00.000Z",
      }),
    });

    const overPreview = await app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-10-01",
        to: "2026-10-31",
      }),
    });
    expect(overPreview.status).toBe(200);
    expect(JSON.parse(overPreview.headers.get("X-Over-Cap-Warning")!)).toEqual({
      monthlyHourCap: 3,
      trackedHours: 6.5,
      overCapByHours: 3.5,
    });

    await app.request(`/api/clients/${bandao.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ monthlyHourCap: 6.5 }),
    });
    const atCapPreview = await app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-10-01",
        to: "2026-10-31",
      }),
    });
    expect(atCapPreview.status).toBe(200);
    expect(atCapPreview.headers.get("X-Over-Cap-Warning")).toBeNull();

    await app.request(`/api/clients/${bandao.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ monthlyHourCap: 10 }),
    });
    const underPreview = await app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-10-01",
        to: "2026-10-31",
      }),
    });
    expect(underPreview.status).toBe(200);
    expect(underPreview.headers.get("X-Over-Cap-Warning")).toBeNull();

    await app.request(`/api/clients/${bandao.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ monthlyHourCap: null }),
    });
    const uncappedPreview = await app.request("/api/invoices/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: bandao.id,
        from: "2026-10-01",
        to: "2026-10-31",
      }),
    });
    expect(uncappedPreview.status).toBe(200);
    expect(uncappedPreview.headers.get("X-Over-Cap-Warning")).toBeNull();
  });
});
