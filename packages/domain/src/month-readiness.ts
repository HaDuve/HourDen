import { toLocalDateKey } from "./clockify-csv.js";
import { computeMonthlyHourCapStatus } from "./monthly-hour-cap.js";

export type MonthReadinessEntry = {
  id: string;
  clientId: string | null;
  startedAt: string;
  endedAt: string | null;
  amount: number | null;
  /** Defaults to true when omitted (legacy fixtures). */
  billable?: boolean;
  billableComplete: boolean;
  invoiced: boolean;
  description: string | null;
};

export type MonthReadinessClient = {
  id: string;
  name: string;
  hasRecipient: boolean;
  /** Suggested or override Billing Period for this Client. */
  from: string;
  to: string;
  /** Optional hours-per-Billing-Period cap; null/omitted = no cap. */
  monthlyHourCap?: number | null;
};

export type MonthReadinessInvoice = {
  clientId: string;
  status: "issued" | "sent";
  periodStart: string;
  periodEnd: string;
};

export type IncompleteReadinessEntry = {
  id: string;
  description: string | null;
  startedAt: string;
};

export type ClientMonthReadiness = {
  clientId: string;
  clientName: string;
  from: string;
  to: string;
  billableCompleteCount: number;
  stoppedEntryCount: number;
  unbilledAmount: number;
  invoiceStatus: "none" | "issued" | "sent";
  incompleteEntries: IncompleteReadinessEntry[];
  missingRecipient: boolean;
  monthlyHourCap: number | null;
  trackedHours: number | null;
  overCapByHours: number | null;
};

export type MonthReadinessSummary = {
  /** Shared override range when every Client uses the same period; null when mixed. */
  from: string | null;
  to: string | null;
  invoiceSenderConfigured: boolean;
  monthClosed: boolean;
  clients: ClientMonthReadiness[];
};

type MonthReadinessInput = {
  entries: MonthReadinessEntry[];
  clients: MonthReadinessClient[];
  invoices: MonthReadinessInvoice[];
  invoiceSenderConfigured: boolean;
};

function roundAmount(value: number): number {
  return Math.round(value * 100) / 100;
}

function periodsOverlap(
  aFrom: string,
  aTo: string,
  bFrom: string,
  bTo: string,
): boolean {
  return aFrom <= bTo && aTo >= bFrom;
}

function invoiceStatusForPeriod(
  clientId: string,
  from: string,
  to: string,
  invoices: MonthReadinessInvoice[],
): "none" | "issued" | "sent" {
  let status: "none" | "issued" | "sent" = "none";
  for (const invoice of invoices) {
    if (invoice.clientId !== clientId) continue;
    if (!periodsOverlap(from, to, invoice.periodStart, invoice.periodEnd)) {
      continue;
    }
    if (invoice.status === "sent") return "sent";
    if (invoice.status === "issued") status = "issued";
  }
  return status;
}

function sortPriority(row: ClientMonthReadiness): number {
  const hasBlockers =
    row.missingRecipient || row.incompleteEntries.length > 0;
  if (hasBlockers) return 0;
  if (row.invoiceStatus === "none" && row.billableCompleteCount > 0) return 1;
  if (row.invoiceStatus === "none") return 2;
  return 3;
}

/**
 * Per-Client invoice readiness for each Client's Billing Period: text counts,
 * unbilled amount, existing Invoice status (by period overlap), and in-place
 * fix targets. Entries counted by local date within that Client's [from, to].
 */
export function summarizeMonthReadiness(
  input: MonthReadinessInput,
  options: { timeZone: string },
): MonthReadinessSummary {
  const clientById = new Map(input.clients.map((c) => [c.id, c]));

  type Acc = {
    billableCompleteCount: number;
    stoppedEntryCount: number;
    unbilledAmount: number;
    incompleteEntries: IncompleteReadinessEntry[];
    hourCapEntries: {
      startedAt: string;
      endedAt: string | null;
      billable: boolean;
    }[];
  };

  const byClient = new Map<string, Acc>();

  for (const entry of input.entries) {
    if (!entry.clientId) continue;

    const client = clientById.get(entry.clientId);
    if (!client) continue;

    const dateKey = toLocalDateKey(new Date(entry.startedAt), options.timeZone);
    if (dateKey < client.from || dateKey > client.to) continue;

    if (entry.endedAt === null) continue;

    let acc = byClient.get(entry.clientId);
    if (!acc) {
      acc = {
        billableCompleteCount: 0,
        stoppedEntryCount: 0,
        unbilledAmount: 0,
        incompleteEntries: [],
        hourCapEntries: [],
      };
      byClient.set(entry.clientId, acc);
    }

    acc.hourCapEntries.push({
      startedAt: entry.startedAt,
      endedAt: entry.endedAt,
      billable: entry.billable ?? true,
    });

    acc.stoppedEntryCount += 1;

    if (entry.billableComplete) {
      acc.billableCompleteCount += 1;
      if (!entry.invoiced) {
        acc.unbilledAmount += entry.amount ?? 0;
      }
      continue;
    }

    if (!entry.invoiced) {
      acc.incompleteEntries.push({
        id: entry.id,
        description: entry.description,
        startedAt: entry.startedAt,
      });
    }
  }

  const clients: ClientMonthReadiness[] = [...byClient.entries()].map(
    ([clientId, acc]) => {
      const client = clientById.get(clientId)!;
      const cap = client.monthlyHourCap ?? null;
      const hourCap = computeMonthlyHourCapStatus(cap, acc.hourCapEntries);
      return {
        clientId,
        clientName: client.name,
        from: client.from,
        to: client.to,
        billableCompleteCount: acc.billableCompleteCount,
        stoppedEntryCount: acc.stoppedEntryCount,
        unbilledAmount: roundAmount(acc.unbilledAmount),
        invoiceStatus: invoiceStatusForPeriod(
          clientId,
          client.from,
          client.to,
          input.invoices,
        ),
        incompleteEntries: acc.incompleteEntries,
        missingRecipient: !client.hasRecipient,
        monthlyHourCap: hourCap?.monthlyHourCap ?? null,
        trackedHours: hourCap?.trackedHours ?? null,
        overCapByHours: hourCap?.overCapByHours ?? null,
      };
    },
  );

  clients.sort((a, b) => {
    const priorityCmp = sortPriority(a) - sortPriority(b);
    if (priorityCmp !== 0) return priorityCmp;
    return a.clientName.localeCompare(b.clientName);
  });

  const monthClosed = clients
    .filter((row) => row.billableCompleteCount > 0)
    .every((row) => row.invoiceStatus === "issued" || row.invoiceStatus === "sent");

  const sharedFrom = input.clients[0]?.from ?? null;
  const sharedTo = input.clients[0]?.to ?? null;
  const allSamePeriod =
    sharedFrom !== null &&
    sharedTo !== null &&
    input.clients.every((c) => c.from === sharedFrom && c.to === sharedTo);

  return {
    from: allSamePeriod ? sharedFrom : null,
    to: allSamePeriod ? sharedTo : null,
    invoiceSenderConfigured: input.invoiceSenderConfigured,
    monthClosed,
    clients,
  };
}
