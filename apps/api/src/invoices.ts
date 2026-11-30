import {
  generateInvoicePdf,
  type InvoiceOperator,
} from "@hourden/domain/invoice-pdf";
import type { InvoiceIssuanceSnapshot } from "@hourden/domain/invoice-issuance-snapshot";
import type { GroupedReportLine, InvoiceBlockerCode, InvoiceNumberingStrategy } from "@hourden/domain";
import {
  computeMonthlyHourCapStatus,
  isValidInvoiceNumber,
  isValidInvoicePrefix,
  isValidPrefixedInvoiceNumber,
  isValidAnyInvoiceNumber,
  normalizeInvoicePrefix,
  suggestClientBillingPeriods,
  summarizeMonthReadiness,
} from "@hourden/domain";
import { Hono } from "hono";
import type { Pool } from "pg";
import {
  findInvoiceOverlappingPeriod,
  findInvoiceForPeriod,
  getClientForInvoice,
  getIssuedInvoiceById,
  getInvoiceNumberingPreview,
  invoiceNumberExistsInWorkspace,
  listInvoiceableEntriesForClient,
  listInvoicesForMonthReadiness,
  listIssuedInvoiceDetails,
  listIssuedInvoices,
  hasStoppedEntriesWithoutProjectInPeriod,
  hasStoppedEntriesMissingDescriptionForClientInPeriod,
  peekNextInvoiceNumber,
  resolveInvoicePrefix,
  rowsToGroupedInvoiceLines,
  type IssuedInvoiceDetail,
} from "./db/invoices.js";
import {
  createInvoice,
  markInvoiceSent,
  updateIssuedInvoice,
  voidInvoice,
} from "./db/invoice-writes.js";
import { buildIssuedInvoicesZip } from "./invoice-export.js";
import { invoiceFilename } from "./invoice-path.js";
import { getClientById, listClients } from "./db/clients.js";
import { listMonthReadinessEntriesForRange } from "./db/time-entries.js";
import {
  getWorkspaceCalendarTimezone,
  getWorkspaceInvoiceOperator,
  getWorkspaceInvoiceSenderStatus,
} from "./db/workspaces.js";
import { getCurrentWorkspaceId } from "./workspace.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type InvoiceRequestBody = {
  clientId?: string;
  from?: string;
  to?: string;
  invoiceNumber?: string;
  invoicePrefix?: string;
  numberingStrategy?: InvoiceNumberingStrategy;
  usePrefix?: boolean;
  invoiceNumberSeqBeforeYear?: boolean;
  usesSmallBusinessRule?: boolean;
};

type InvoiceClient = {
  id: string;
  name: string;
  legalName: string;
  addressLine1: string;
  addressLine2: string;
  invoicePrefix: string | null;
  invoiceNumberSeqBeforeYear: boolean;
};

type PreparedInvoice = {
  workspaceId: string;
  client: InvoiceClient;
  range: { from: string; to: string };
  lines: GroupedReportLine[];
  totalAmount: number;
  totalDurationMinutes: number;
  invoiceYear: number;
  invoiceDate: string;
  dueDate: string;
  operator: InvoiceOperator;
  snapshot: InvoiceIssuanceSnapshot;
  entryIds: string[];
};

type PrepareInvoiceError = {
  error: string;
  code?: InvoiceBlockerCode;
  status: 400 | 404 | 409;
};

function parseDateRange(
  from: string | undefined,
  to: string | undefined,
): { from: string; to: string } | "invalid" {
  if (!from || !to || !DATE_RE.test(from) || !DATE_RE.test(to)) {
    return "invalid";
  }
  if (from > to) {
    return "invalid";
  }
  return { from, to };
}

/** Explicit override when both present; null when both absent (per-Client periods). */
function parseOptionalDateRange(
  from: string | undefined,
  to: string | undefined,
): { from: string; to: string } | null | "invalid" {
  if (!from && !to) return null;
  return parseDateRange(from, to);
}

function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

async function prepareInvoice(
  pool: Pool,
  body: InvoiceRequestBody,
  options?: { excludeInvoiceId?: string },
): Promise<PreparedInvoice | PrepareInvoiceError> {
  const range = parseDateRange(body.from, body.to);
  if (range === "invalid") {
    return {
      error: "from and to are required (YYYY-MM-DD) with from <= to",
      status: 400,
    };
  }

  if (!body.clientId) {
    return { error: "clientId is required", status: 400 };
  }

  const workspaceId = getCurrentWorkspaceId();
  const client = await getClientForInvoice(pool, workspaceId, body.clientId);
  if (!client) {
    return { error: "Client not found", status: 404 };
  }

  if (!client.legalName || !client.addressLine1 || !client.addressLine2) {
    return {
      error: "Client Recipient fields are required before invoicing",
      code: "MISSING_RECIPIENT",
      status: 400,
    };
  }

  const exclude = options?.excludeInvoiceId
    ? { excludeInvoiceId: options.excludeInvoiceId }
    : undefined;

  const existingPeriod = await findInvoiceForPeriod(
    pool,
    client.id,
    range.from,
    range.to,
    exclude,
  );
  if (existingPeriod) {
    return {
      error: invoiceConflictMessage("duplicate_period"),
      status: 409,
    };
  }

  const overlapping = await findInvoiceOverlappingPeriod(
    pool,
    client.id,
    range.from,
    range.to,
    exclude,
  );
  if (overlapping) {
    return {
      error: invoiceOverlapConflictMessage(overlapping),
      status: 409,
    };
  }

  const timeZone = await getWorkspaceCalendarTimezone(pool, workspaceId);
  const entryRows = await listInvoiceableEntriesForClient(
    pool,
    workspaceId,
    client.id,
    range.from,
    range.to,
    timeZone,
    options?.excludeInvoiceId
      ? { includeInvoiceId: options.excludeInvoiceId }
      : undefined,
  );

  if (entryRows.length === 0) {
    if (
      await hasStoppedEntriesWithoutProjectInPeriod(
        pool,
        workspaceId,
        range.from,
        range.to,
        timeZone,
      )
    ) {
      return {
        error: "Time Entries in this Billing Period are not assigned to a Project",
        code: "ENTRIES_WITHOUT_PROJECT",
        status: 400,
      };
    }

    if (
      await hasStoppedEntriesMissingDescriptionForClientInPeriod(
        pool,
        workspaceId,
        client.id,
        range.from,
        range.to,
        timeZone,
      )
    ) {
      return {
        error: "Time Entries in this Billing Period need a Description before invoicing",
        code: "ENTRIES_MISSING_DESCRIPTION",
        status: 400,
      };
    }

    return {
      error: "No billable Time Entries in this Billing Period",
      code: "NO_BILLABLE_ENTRIES",
      status: 400,
    };
  }

  const lines = rowsToGroupedInvoiceLines(entryRows, timeZone);
  const totalAmount = lines.reduce((sum, line) => sum + line.amount, 0);
  const totalDurationMinutes = lines.reduce(
    (sum, line) => sum + line.durationMinutes,
    0,
  );

  const invoiceYear = Number(range.to.slice(0, 4));
  const invoiceDate = range.to;
  const dueDate = addDays(invoiceDate, 14);
  const operator = await getWorkspaceInvoiceOperator(pool, workspaceId);

  return {
    workspaceId,
    client: {
      id: client.id,
      name: client.name,
      legalName: client.legalName,
      addressLine1: client.addressLine1,
      addressLine2: client.addressLine2,
      invoicePrefix: client.invoicePrefix,
      invoiceNumberSeqBeforeYear: client.invoiceNumberSeqBeforeYear,
    },
    range,
    lines,
    totalAmount,
    totalDurationMinutes,
    invoiceYear,
    invoiceDate,
    dueDate,
    operator,
    snapshot: {
      recipient: {
        legalName: client.legalName,
        addressLine1: client.addressLine1,
        addressLine2: client.addressLine2,
      },
      operator,
      lines,
      totals: {
        totalAmount,
        totalDurationMinutes,
      },
    },
    entryIds: entryRows.map((row) => row.id),
  };
}

function invoiceConflictMessage(
  reason: "duplicate_period" | "duplicate_number" | "overlapping_period",
): string {
  if (reason === "duplicate_number") {
    return "Invoice Number already exists in this Workspace";
  }
  if (reason === "overlapping_period") {
    return "Billing Period overlaps an existing Invoice for this Client";
  }
  return "Invoice already exists for this Client and Billing Period";
}

function invoiceOverlapConflictMessage(invoice: {
  invoice_number: string;
  period_start: string;
  period_end: string;
}): string {
  return `Billing Period overlaps Invoice ${invoice.invoice_number} (${invoice.period_start} – ${invoice.period_end})`;
}

function parseUsePrefix(value: unknown): boolean {
  return value !== false;
}

function resolveInvoiceNumberSeqBeforeYear(
  body: InvoiceRequestBody,
  client: { invoiceNumberSeqBeforeYear: boolean },
): boolean {
  if (body.invoiceNumberSeqBeforeYear === true) {
    return true;
  }
  if (body.invoiceNumberSeqBeforeYear === false) {
    return false;
  }
  return client.invoiceNumberSeqBeforeYear;
}

function parseUsesSmallBusinessRule(value: unknown): boolean {
  return value !== false;
}

function withInvoiceOptions(
  prepared: PreparedInvoice,
  body: InvoiceRequestBody,
): PreparedInvoice {
  return {
    ...prepared,
    snapshot: {
      ...prepared.snapshot,
      usesSmallBusinessRule: parseUsesSmallBusinessRule(body.usesSmallBusinessRule),
    },
  };
}

function parseNumberingStrategy(
  value: string | undefined,
): InvoiceNumberingStrategy | "invalid" {
  if (value === undefined) {
    return "invalid";
  }
  if (value === "sequential" || value === "from_last") {
    return value;
  }
  return "invalid";
}

function invalidInvoiceNumberMessage(
  prefix: string,
  year: number,
): string {
  return `Invoice Number must match ${prefix}${year}### or ${year}### (plain), with optional hyphen separators`;
}

function isValidIssuedInvoiceNumber(
  invoiceNumber: string,
  year: number,
): boolean {
  return isValidAnyInvoiceNumber(invoiceNumber, year);
}

function resolveRequestInvoicePrefix(
  body: InvoiceRequestBody,
  client: { name: string; invoicePrefix: string | null },
): string {
  if (body.invoicePrefix) {
    return normalizeInvoicePrefix(body.invoicePrefix);
  }
  return resolveInvoicePrefix(client);
}

async function renderInvoicePdf(
  prepared: PreparedInvoice,
  invoiceNumber: string,
): Promise<Buffer> {
  return generateInvoicePdf({
    invoiceNumber,
    invoiceDate: prepared.invoiceDate,
    periodStart: prepared.range.from,
    periodEnd: prepared.range.to,
    dueDate: prepared.dueDate,
    recipient: prepared.snapshot.recipient,
    lines: prepared.snapshot.lines,
    operator: prepared.snapshot.operator,
    usesSmallBusinessRule: prepared.snapshot.usesSmallBusinessRule,
  });
}

async function renderInvoicePdfFromSnapshot(
  invoice: IssuedInvoiceDetail,
): Promise<Buffer> {
  return generateInvoicePdf({
    invoiceNumber: invoice.invoiceNumber,
    invoiceDate: invoice.invoiceDate,
    periodStart: invoice.periodStart,
    periodEnd: invoice.periodEnd,
    dueDate: invoice.dueDate,
    recipient: invoice.snapshot.recipient,
    lines: invoice.snapshot.lines,
    operator: invoice.snapshot.operator,
    usesSmallBusinessRule: invoice.snapshot.usesSmallBusinessRule,
  });
}

function invoicePdfHeadersFromSnapshot(
  invoice: IssuedInvoiceDetail,
): Record<string, string> {
  const pathInput = {
    invoiceNumber: invoice.invoiceNumber,
    periodEnd: invoice.periodEnd,
    senderName: invoice.snapshot.operator.name,
    clientName: invoice.clientName,
  };
  const filename = invoiceFilename(pathInput);

  return {
    "Content-Type": "application/pdf",
    "Content-Disposition": `inline; filename="${filename}"`,
    "X-Invoice-Number": invoice.invoiceNumber,
  };
}

function invoicePdfHeaders(
  invoiceNumber: string,
  prepared: PreparedInvoice,
): Record<string, string> {
  const pathInput = {
    invoiceNumber,
    periodEnd: prepared.range.to,
    senderName: prepared.operator.name,
    clientName: prepared.client.name,
  };
  const filename = invoiceFilename(pathInput);

  return {
    "Content-Type": "application/pdf",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "X-Invoice-Number": invoiceNumber,
  };
}

async function parseInvoiceBody(
  c: { req: { json: () => Promise<unknown> } },
): Promise<InvoiceRequestBody | "invalid_json"> {
  try {
    return (await c.req.json()) as InvoiceRequestBody;
  } catch {
    return "invalid_json";
  }
}

function parseExportFilters(
  clientId: string | undefined,
  year: string | undefined,
): { clientId?: string; year?: number } | "invalid_year" | "invalid_client" {
  const filters: { clientId?: string; year?: number } = {};

  if (clientId) {
    if (!UUID_RE.test(clientId)) {
      return "invalid_client";
    }
    filters.clientId = clientId;
  }

  if (year !== undefined) {
    if (!/^\d{4}$/.test(year)) {
      return "invalid_year";
    }
    filters.year = Number(year);
  }

  return filters;
}

export function createInvoicesRouter(pool: Pool) {
  const router = new Hono();

  router.get("/numbering-preview", async (c) => {
    const clientId = c.req.query("clientId");
    const invoiceNumber = c.req.query("invoiceNumber");
    const yearParam = c.req.query("year");
    const prefixParam = c.req.query("invoicePrefix");
    const usePrefix = c.req.query("usePrefix") !== "false";
    const invoiceNumberSeqBeforeYear =
      c.req.query("invoiceNumberSeqBeforeYear") === "true";

    if (!clientId || !UUID_RE.test(clientId)) {
      return c.json({ error: "clientId is required" }, 400);
    }
    if (!invoiceNumber) {
      return c.json({ error: "invoiceNumber is required" }, 400);
    }
    if (!yearParam || !/^\d{4}$/.test(yearParam)) {
      return c.json({ error: "year must be a four-digit calendar year" }, 400);
    }

    const year = Number(yearParam);
    const client = await getClientForInvoice(
      pool,
      getCurrentWorkspaceId(),
      clientId,
    );
    if (!client) {
      return c.json({ error: "Client not found" }, 404);
    }

    const prefix = prefixParam
      ? normalizeInvoicePrefix(prefixParam)
      : resolveInvoicePrefix(client);
    if (!isValidInvoicePrefix(prefix)) {
      return c.json({ error: "invoicePrefix must be 1-6 letters or digits" }, 400);
    }
    if (!isValidIssuedInvoiceNumber(invoiceNumber, year)) {
      return c.json({ error: invalidInvoiceNumberMessage(prefix, year) }, 400);
    }

    const preview = await getInvoiceNumberingPreview(
      pool,
      getCurrentWorkspaceId(),
      client,
      year,
      invoiceNumber,
      prefix,
      usePrefix,
      invoiceNumberSeqBeforeYear,
    );

    return c.json(preview);
  });

  router.get("/export.zip", async (c) => {
    const yearParam = c.req.query("year");
    const filters = parseExportFilters(c.req.query("client"), yearParam);
    if (filters === "invalid_year") {
      return c.json({ error: "year must be a four-digit calendar year" }, 400);
    }
    if (filters === "invalid_client") {
      return c.json({ error: "client must be a valid client id" }, 400);
    }

    const invoices = await listIssuedInvoiceDetails(
      pool,
      getCurrentWorkspaceId(),
      { ...filters, statuses: ["sent"] },
    );
    const zip = await buildIssuedInvoicesZip(invoices, renderInvoicePdfFromSnapshot);

    c.header("Content-Type", "application/zip");
    c.header("Content-Disposition", 'attachment; filename="Outgoing.zip"');
    return c.body(new Uint8Array(zip), 200);
  });

  router.get("/month-readiness", async (c) => {
    const range = parseOptionalDateRange(c.req.query("from"), c.req.query("to"));
    if (range === "invalid") {
      return c.json(
        {
          error:
            "from and to must both be omitted or both be YYYY-MM-DD with from <= to",
        },
        400,
      );
    }

    const workspaceId = getCurrentWorkspaceId();
    const timeZone = await getWorkspaceCalendarTimezone(pool, workspaceId);
    const [clients, invoices, senderStatus] = await Promise.all([
      listClients(pool, workspaceId),
      listInvoicesForMonthReadiness(pool, workspaceId),
      getWorkspaceInvoiceSenderStatus(pool, workspaceId),
    ]);

    const suggestedPeriods = range
      ? null
      : suggestClientBillingPeriods(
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
    const periodByClientId = new Map(
      (suggestedPeriods ?? []).map((period) => [period.clientId, period]),
    );

    const readinessClients = clients.map((client) => {
      const period = range ?? periodByClientId.get(client.id)!;
      return {
        id: client.id,
        name: client.name,
        hasRecipient: Boolean(
          client.legalName && client.addressLine1 && client.addressLine2,
        ),
        from: period.from,
        to: period.to,
        monthlyHourCap: client.monthlyHourCap,
      };
    });

    const entryFrom =
      range?.from ??
      readinessClients.reduce(
        (min, client) => (client.from < min ? client.from : min),
        readinessClients[0]?.from ?? "9999-12-31",
      );
    const entryTo =
      range?.to ??
      readinessClients.reduce(
        (max, client) => (client.to > max ? client.to : max),
        readinessClients[0]?.to ?? "0001-01-01",
      );

    const entries =
      readinessClients.length === 0
        ? []
        : await listMonthReadinessEntriesForRange(
            pool,
            workspaceId,
            entryFrom,
            entryTo,
            timeZone,
          );

    const summary = summarizeMonthReadiness(
      {
        entries,
        clients: readinessClients,
        invoices,
        invoiceSenderConfigured: senderStatus.configured,
      },
      { timeZone },
    );

    return c.json(summary);
  });

  router.get("/", async (c) => {
    const invoices = await listIssuedInvoices(pool, getCurrentWorkspaceId());
    return c.json({ invoices });
  });

  router.get("/:id/pdf", async (c) => {
    const invoice = await getIssuedInvoiceById(
      pool,
      getCurrentWorkspaceId(),
      c.req.param("id"),
    );
    if (!invoice) {
      return c.json({ error: "Invoice not found" }, 404);
    }

    const pdf = await renderInvoicePdfFromSnapshot(invoice);

    for (const [name, value] of Object.entries(
      invoicePdfHeadersFromSnapshot(invoice),
    )) {
      c.header(name, value);
    }

    return c.body(new Uint8Array(pdf), 200);
  });

  router.post("/:id/mark-sent", async (c) => {
    const result = await markInvoiceSent(
      pool,
      getCurrentWorkspaceId(),
      c.req.param("id"),
    );
    if (result === "not_found") {
      return c.json({ error: "Invoice not found" }, 404);
    }
    if (result === "not_issued") {
      return c.json({ error: "Only issued invoices can be marked Sent" }, 409);
    }
    return c.json({
      id: result.id,
      status: result.status,
      invoiceNumber: result.invoiceNumber,
    });
  });

  router.post("/:id/mark-void", async (c) => {
    const result = await voidInvoice(
      pool,
      getCurrentWorkspaceId(),
      c.req.param("id"),
    );
    if (result === "not_found") {
      return c.json({ error: "Invoice not found" }, 404);
    }
    if (result === "not_sent") {
      return c.json({ error: "Only sent invoices can be voided" }, 409);
    }
    return c.json({
      id: result.id,
      status: result.status,
      invoiceNumber: result.invoiceNumber,
    });
  });

  router.patch("/:id", async (c) => {
    const invoiceId = c.req.param("id");
    const body = await parseInvoiceBody(c);
    if (body === "invalid_json") {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const preparedOrError = await prepareInvoice(pool, body, {
      excludeInvoiceId: invoiceId,
    });
    if ("error" in preparedOrError) {
      return c.json(
        preparedOrError.code
          ? { error: preparedOrError.error, code: preparedOrError.code }
          : { error: preparedOrError.error },
        preparedOrError.status,
      );
    }

    const existing = await getIssuedInvoiceById(
      pool,
      getCurrentWorkspaceId(),
      invoiceId,
    );
    if (!existing) {
      return c.json({ error: "Invoice not found" }, 404);
    }
    if (existing.status !== "issued") {
      return c.json({ error: "Only issued invoices can be edited" }, 409);
    }

    const prepared = withInvoiceOptions(preparedOrError, body);
    const client = prepared.client;

    const usePrefix = parseUsePrefix(body.usePrefix);
    const invoiceNumberSeqBeforeYear = resolveInvoiceNumberSeqBeforeYear(
      body,
      client,
    );
    const prefix = usePrefix
      ? resolveRequestInvoicePrefix(body, client)
      : resolveInvoicePrefix(client);
    if (!isValidInvoicePrefix(prefix)) {
      return c.json({ error: "invoicePrefix must be 1-6 letters or digits" }, 400);
    }

    const invoiceNumber = body.invoiceNumber ?? existing.invoiceNumber;

    if (!isValidIssuedInvoiceNumber(invoiceNumber, prepared.invoiceYear)) {
      return c.json(
        { error: invalidInvoiceNumberMessage(prefix, prepared.invoiceYear) },
        400,
      );
    }

    const editedNumber = invoiceNumber !== existing.invoiceNumber;
    if (editedNumber && !body.numberingStrategy) {
      return c.json(
        { error: "numberingStrategy is required when overriding Invoice Number" },
        400,
      );
    }
    if (
      body.numberingStrategy &&
      parseNumberingStrategy(body.numberingStrategy) === "invalid"
    ) {
      return c.json({ error: "numberingStrategy must be sequential or from_last" }, 400);
    }

    const updated = await updateIssuedInvoice(pool, {
      workspaceId: prepared.workspaceId,
      invoiceId,
      clientId: prepared.client.id,
      client,
      invoiceYear: prepared.invoiceYear,
      periodStart: prepared.range.from,
      periodEnd: prepared.range.to,
      invoiceDate: prepared.invoiceDate,
      dueDate: prepared.dueDate,
      totalAmount: prepared.totalAmount,
      totalDurationMinutes: prepared.totalDurationMinutes,
      entryIds: prepared.entryIds,
      snapshot: prepared.snapshot,
      invoiceNumber,
      invoicePrefix: prefix,
      numberingStrategy: editedNumber ? body.numberingStrategy : undefined,
      usePrefix,
      invoiceNumberSeqBeforeYear,
    });

    if (updated === "not_found") {
      return c.json({ error: "Invoice not found" }, 404);
    }
    if (updated === "not_issued") {
      return c.json({ error: "Only issued invoices can be edited" }, 409);
    }
    if (updated === "client_not_found") {
      return c.json({ error: "Client not found" }, 404);
    }
    if (updated === "entries_unavailable") {
      return c.json(
        { error: "One or more Time Entries are unavailable for this Invoice" },
        409,
      );
    }
    if (updated === "duplicate_period") {
      return c.json({ error: invoiceConflictMessage("duplicate_period") }, 409);
    }
    if (updated === "duplicate_number") {
      return c.json({ error: invoiceConflictMessage("duplicate_number") }, 409);
    }
    if (updated === "overlapping_period") {
      return c.json({ error: invoiceConflictMessage("overlapping_period") }, 409);
    }
    if (updated === "invalid_prefix") {
      return c.json({ error: "invoicePrefix must be 1-6 letters or digits" }, 400);
    }

    return c.json({
      id: updated.id,
      status: updated.status,
      invoiceNumber: updated.invoiceNumber,
      totalAmount: updated.totalAmount,
    });
  });

  router.post("/preview", async (c) => {
    const body = await parseInvoiceBody(c);
    if (body === "invalid_json") {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const preparedOrError = await prepareInvoice(pool, body);
    if ("error" in preparedOrError) {
      return c.json(
        preparedOrError.code
          ? { error: preparedOrError.error, code: preparedOrError.code }
          : { error: preparedOrError.error },
        preparedOrError.status,
      );
    }

    const prepared = withInvoiceOptions(preparedOrError, body);

    const usePrefix = parseUsePrefix(body.usePrefix);
    const invoiceNumberSeqBeforeYear = resolveInvoiceNumberSeqBeforeYear(
      body,
      prepared.client,
    );
    const prefix = usePrefix ? resolveRequestInvoicePrefix(body, prepared.client) : "";
    if (usePrefix && !isValidInvoicePrefix(prefix)) {
      return c.json({ error: "invoicePrefix must be 1-6 letters or digits" }, 400);
    }

    const suggestedInvoiceNumber = await peekNextInvoiceNumber(
      pool,
      prepared.workspaceId,
      prepared.client,
      prepared.invoiceYear,
      usePrefix ? prefix : undefined,
      usePrefix,
      invoiceNumberSeqBeforeYear,
    );

    const invoiceNumber = body.invoiceNumber ?? suggestedInvoiceNumber;
    if (!isValidIssuedInvoiceNumber(invoiceNumber, prepared.invoiceYear)) {
      const messagePrefix = usePrefix
        ? prefix
        : resolveInvoicePrefix(prepared.client);
      return c.json(
        { error: invalidInvoiceNumberMessage(messagePrefix, prepared.invoiceYear) },
        400,
      );
    }

    const numberExists = await invoiceNumberExistsInWorkspace(
      pool,
      prepared.workspaceId,
      invoiceNumber,
    );
    const pdf = await renderInvoicePdf(prepared, invoiceNumber);

    for (const [name, value] of Object.entries(
      invoicePdfHeaders(invoiceNumber, prepared),
    )) {
      c.header(name, value);
    }
    c.header("X-Suggested-Invoice-Number", suggestedInvoiceNumber);
    if (usePrefix) {
      c.header("X-Suggested-Invoice-Prefix", prefix);
    }
    c.header("X-Invoice-Number-Exists", numberExists ? "true" : "false");

    const fullClient = await getClientById(
      pool,
      prepared.workspaceId,
      prepared.client.id,
    );
    if (fullClient?.monthlyHourCap != null) {
      const timeZone = await getWorkspaceCalendarTimezone(
        pool,
        prepared.workspaceId,
      );
      const hourEntries = await listMonthReadinessEntriesForRange(
        pool,
        prepared.workspaceId,
        prepared.range.from,
        prepared.range.to,
        timeZone,
      );
      const hourCap = computeMonthlyHourCapStatus(
        fullClient.monthlyHourCap,
        hourEntries
          .filter((entry) => entry.clientId === prepared.client.id)
          .map((entry) => ({
            startedAt: entry.startedAt,
            endedAt: entry.endedAt,
            billable: entry.billable,
          })),
      );
      if (hourCap?.overCapByHours != null) {
        c.header("X-Monthly-Hour-Cap", String(hourCap.monthlyHourCap));
        c.header("X-Tracked-Hours", String(hourCap.trackedHours));
        c.header("X-Over-Cap-By-Hours", String(hourCap.overCapByHours));
      }
    }

    return c.body(new Uint8Array(pdf), 200);
  });

  router.post("/", async (c) => {
    const body = await parseInvoiceBody(c);
    if (body === "invalid_json") {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const preparedOrError = await prepareInvoice(pool, body);
    if ("error" in preparedOrError) {
      return c.json(
        preparedOrError.code
          ? { error: preparedOrError.error, code: preparedOrError.code }
          : { error: preparedOrError.error },
        preparedOrError.status,
      );
    }

    const prepared = withInvoiceOptions(preparedOrError, body);

    const client = prepared.client;

    const usePrefix = parseUsePrefix(body.usePrefix);
    const invoiceNumberSeqBeforeYear = resolveInvoiceNumberSeqBeforeYear(
      body,
      client,
    );
    const prefix = usePrefix
      ? resolveRequestInvoicePrefix(body, client)
      : resolveInvoicePrefix(client);
    if (!isValidInvoicePrefix(prefix)) {
      return c.json({ error: "invoicePrefix must be 1-6 letters or digits" }, 400);
    }

    const suggestedInvoiceNumber = await peekNextInvoiceNumber(
      pool,
      prepared.workspaceId,
      client,
      prepared.invoiceYear,
      usePrefix ? prefix : undefined,
      usePrefix,
      invoiceNumberSeqBeforeYear,
    );
    const invoiceNumber = body.invoiceNumber ?? suggestedInvoiceNumber;

    if (!isValidIssuedInvoiceNumber(invoiceNumber, prepared.invoiceYear)) {
      return c.json(
        { error: invalidInvoiceNumberMessage(prefix, prepared.invoiceYear) },
        400,
      );
    }

    const editedNumber = invoiceNumber !== suggestedInvoiceNumber;
    if (editedNumber && !body.numberingStrategy) {
      return c.json(
        { error: "numberingStrategy is required when overriding Invoice Number" },
        400,
      );
    }
    if (
      body.numberingStrategy &&
      parseNumberingStrategy(body.numberingStrategy) === "invalid"
    ) {
      return c.json({ error: "numberingStrategy must be sequential or from_last" }, 400);
    }

    const created = await createInvoice(pool, {
      workspaceId: prepared.workspaceId,
      clientId: prepared.client.id,
      client,
      invoiceYear: prepared.invoiceYear,
      periodStart: prepared.range.from,
      periodEnd: prepared.range.to,
      invoiceDate: prepared.invoiceDate,
      dueDate: prepared.dueDate,
      totalAmount: prepared.totalAmount,
      totalDurationMinutes: prepared.totalDurationMinutes,
      entryIds: prepared.entryIds,
      snapshot: prepared.snapshot,
      invoiceNumber,
      invoicePrefix: prefix,
      numberingStrategy: editedNumber ? body.numberingStrategy : undefined,
      usePrefix,
      invoiceNumberSeqBeforeYear: resolveInvoiceNumberSeqBeforeYear(body, client),
    });

    if (created === "duplicate_period") {
      return c.json(
        { error: invoiceConflictMessage("duplicate_period") },
        409,
      );
    }
    if (created === "duplicate_number") {
      return c.json(
        { error: invoiceConflictMessage("duplicate_number") },
        409,
      );
    }
    if (created === "overlapping_period") {
      return c.json(
        { error: invoiceConflictMessage("overlapping_period") },
        409,
      );
    }
    if (created === "invalid_prefix") {
      return c.json(
        { error: "invoicePrefix must be 1-6 letters or digits" },
        400,
      );
    }

    const pdf = await renderInvoicePdf(prepared, created.invoice_number);

    for (const [name, value] of Object.entries(
      invoicePdfHeaders(created.invoice_number, prepared),
    )) {
      c.header(name, value);
    }

    return c.body(new Uint8Array(pdf), 201);
  });

  return router;
}
