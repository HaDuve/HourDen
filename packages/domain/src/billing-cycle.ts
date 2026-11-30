import { toLocalDateKey } from "./clockify-csv.js";

export type BillingPeriod = {
  from: string;
  to: string;
};

/** Last-used Billing Period for a Client; null means calendar-month default. */
export type BillingCycle = BillingPeriod | null;

export type InvoicePeriodRef = {
  periodStart: string;
  periodEnd: string;
  status: string;
};

export type ClientBillingCycleInput = {
  id: string;
  billingCycle: BillingCycle;
};

export type ClientInvoicePeriodRef = InvoicePeriodRef & {
  clientId: string;
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function toIsoDate(year: number, monthIndex: number, day: number): string {
  return `${year}-${pad2(monthIndex + 1)}-${pad2(day)}`;
}

function parseIsoDate(iso: string): { year: number; monthIndex: number; day: number } {
  const [year, month, day] = iso.split("-").map(Number);
  return { year: year!, monthIndex: month! - 1, day: day! };
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function isLastDayOfMonth(iso: string): boolean {
  const { year, monthIndex, day } = parseIsoDate(iso);
  return day === daysInMonth(year, monthIndex);
}

function addCalendarDays(iso: string, deltaDays: number): string {
  const { year, monthIndex, day } = parseIsoDate(iso);
  const date = new Date(Date.UTC(year, monthIndex, day + deltaDays));
  return toIsoDate(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/** Same day-of-month + deltaMonths; clamps; EOM stays EOM. */
function addMonthsPreservingEnd(iso: string, deltaMonths: number): string {
  const { year, monthIndex, day } = parseIsoDate(iso);
  const endOfMonth = isLastDayOfMonth(iso);
  const target = new Date(year, monthIndex + deltaMonths, 1);
  const targetYear = target.getFullYear();
  const targetMonthIndex = target.getMonth();
  const maxDay = daysInMonth(targetYear, targetMonthIndex);
  const targetDay = endOfMonth ? maxDay : Math.min(day, maxDay);
  return toIsoDate(targetYear, targetMonthIndex, targetDay);
}

export function calendarMonthPeriod(reference = new Date()): BillingPeriod {
  const year = reference.getFullYear();
  const monthIndex = reference.getMonth();
  return {
    from: toIsoDate(year, monthIndex, 1),
    to: toIsoDate(year, monthIndex, daysInMonth(year, monthIndex)),
  };
}

/** Date whose local Y/M/D match an ISO date key (for `calendarMonthPeriod`). */
export function referenceDateFromLocalDateKey(dateKey: string): Date {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(year!, month! - 1, day!);
}

/**
 * Suggest a Billing Period using the Workspace Calendar Timezone for the
 * null-cycle (calendar month) path.
 */
export function suggestBillingPeriodForTimeZone(
  cycle: BillingCycle,
  invoices: InvoicePeriodRef[],
  timeZone: string,
  now = new Date(),
): BillingPeriod {
  return suggestBillingPeriod(
    cycle,
    invoices,
    referenceDateFromLocalDateKey(toLocalDateKey(now, timeZone)),
  );
}

/** Per-Client suggested periods for Close the Month / Unbilled. */
export function suggestClientBillingPeriods(
  clients: ClientBillingCycleInput[],
  invoices: ClientInvoicePeriodRef[],
  timeZone: string,
  now = new Date(),
): Array<{ clientId: string; from: string; to: string }> {
  return clients.map((client) => {
    const period = suggestBillingPeriodForTimeZone(
      client.billingCycle,
      invoices.filter((invoice) => invoice.clientId === client.id),
      timeZone,
      now,
    );
    return { clientId: client.id, from: period.from, to: period.to };
  });
}

function periodCoveredByNonVoidedInvoice(
  period: BillingPeriod,
  invoices: InvoicePeriodRef[],
): boolean {
  return invoices.some(
    (invoice) =>
      invoice.status !== "voided" &&
      invoice.periodStart === period.from &&
      invoice.periodEnd === period.to,
  );
}

export function nextBillingPeriod(period: BillingPeriod): BillingPeriod {
  return {
    from: addCalendarDays(period.to, 1),
    to: addMonthsPreservingEnd(period.to, 1),
  };
}

export function previousBillingPeriod(period: BillingPeriod): BillingPeriod {
  return {
    from: addMonthsPreservingEnd(period.from, -1),
    to: addCalendarDays(period.from, -1),
  };
}

export function shiftBillingPeriod(
  period: BillingPeriod,
  deltaCycles: number,
): BillingPeriod {
  let current = period;
  if (deltaCycles > 0) {
    for (let i = 0; i < deltaCycles; i += 1) {
      current = nextBillingPeriod(current);
    }
  } else if (deltaCycles < 0) {
    for (let i = 0; i < -deltaCycles; i += 1) {
      current = previousBillingPeriod(current);
    }
  }
  return current;
}

/**
 * Suggested Billing Period for the Invoices screen from the Client's saved
 * Billing Cycle and its Invoices. Null cycle → calendar month. If the saved
 * period has no non-voided Invoice, suggest it again; otherwise suggest the next.
 */
export function suggestBillingPeriod(
  cycle: BillingCycle,
  invoices: InvoicePeriodRef[],
  reference = new Date(),
): BillingPeriod {
  if (cycle === null) {
    return calendarMonthPeriod(reference);
  }
  if (!periodCoveredByNonVoidedInvoice(cycle, invoices)) {
    return cycle;
  }
  return nextBillingPeriod(cycle);
}
