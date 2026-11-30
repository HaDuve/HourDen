import {
  calendarMonthPeriod,
  nextBillingPeriod,
  previousBillingPeriod,
  referenceDateFromLocalDateKey,
  type BillingCycle,
  type BillingPeriod,
} from "./billing-cycle.js";
import { addCalendarDays, instantAtLocal } from "./day-ribbon.js";
import { toLocalDateKey } from "./clockify-csv.js";

export type MoveInvoiceRef = {
  invoiceNumber: string;
  periodStart: string;
  periodEnd: string;
  status: string;
};

export type SkippedInvoice = {
  invoiceNumber: string;
  periodStart: string;
  periodEnd: string;
};

export type MovePeriodPlan = {
  targetDateKey: string;
  targetPeriod: BillingPeriod;
  skippedInvoices: SkippedInvoice[];
};

function periodsOverlap(
  aFrom: string,
  aTo: string,
  bFrom: string,
  bTo: string,
): boolean {
  return aFrom <= bTo && aTo >= bFrom;
}

function dayOffset(fromKey: string, toKey: string): number {
  const [fy, fm, fd] = fromKey.split("-").map(Number);
  const [ty, tm, td] = toKey.split("-").map(Number);
  const fromUtc = Date.UTC(fy!, fm! - 1, fd!);
  const toUtc = Date.UTC(ty!, tm! - 1, td!);
  return Math.round((toUtc - fromUtc) / 86_400_000);
}

/** Billing Period that contains `dateKey` for the Client's Billing Cycle shape. */
export function periodContainingDate(
  dateKey: string,
  billingCycle: BillingCycle,
): BillingPeriod {
  if (billingCycle === null) {
    return calendarMonthPeriod(referenceDateFromLocalDateKey(dateKey));
  }
  let period = billingCycle;
  while (dateKey < period.from) {
    period = previousBillingPeriod(period);
  }
  while (dateKey > period.to) {
    period = nextBillingPeriod(period);
  }
  return period;
}

function dateAtDayOfPeriod(period: BillingPeriod, offsetDays: number): string {
  const candidate = addCalendarDays(period.from, offsetDays);
  return candidate > period.to ? period.to : candidate;
}

function overlappingNonVoided(
  period: BillingPeriod,
  invoices: MoveInvoiceRef[],
): MoveInvoiceRef[] {
  return invoices.filter(
    (invoice) =>
      invoice.status !== "voided" &&
      periodsOverlap(
        period.from,
        period.to,
        invoice.periodStart,
        invoice.periodEnd,
      ),
  );
}

/**
 * Plan a forward Move to next period: same day-of-period (clamped), skipping
 * periods overlapped by non-voided Invoices.
 */
export function planMoveToNextPeriod(input: {
  localDateKey: string;
  billingCycle: BillingCycle;
  invoices: MoveInvoiceRef[];
}): MovePeriodPlan {
  const current = periodContainingDate(input.localDateKey, input.billingCycle);
  const offsetDays = dayOffset(current.from, input.localDateKey);

  let targetPeriod = nextBillingPeriod(current);
  const skippedInvoices: SkippedInvoice[] = [];

  for (;;) {
    const overlapping = overlappingNonVoided(targetPeriod, input.invoices);
    if (overlapping.length === 0) break;
    for (const invoice of overlapping) {
      if (
        !skippedInvoices.some((s) => s.invoiceNumber === invoice.invoiceNumber)
      ) {
        skippedInvoices.push({
          invoiceNumber: invoice.invoiceNumber,
          periodStart: invoice.periodStart,
          periodEnd: invoice.periodEnd,
        });
      }
    }
    targetPeriod = nextBillingPeriod(targetPeriod);
  }

  return {
    targetDateKey: dateAtDayOfPeriod(targetPeriod, offsetDays),
    targetPeriod,
    skippedInvoices,
  };
}

function getZonedParts(
  date: Date,
  timeZone: string,
): {
  hour: number;
  minute: number;
  second: number;
} {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = formatter.formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? "0");
  return {
    hour: read("hour"),
    minute: read("minute"),
    second: read("second"),
  };
}

function remapInstantToDateKey(
  iso: string,
  targetDateKey: string,
  timeZone: string,
): string {
  const parts = getZonedParts(new Date(iso), timeZone);
  return new Date(
    instantAtLocal(
      targetDateKey,
      parts.hour,
      parts.minute,
      parts.second,
      timeZone,
    ),
  ).toISOString();
}

/** Remap start/end onto a new local start date, preserving clock time and span. */
export function shiftEntryInstantsToDate(input: {
  startedAt: string;
  endedAt: string;
  fromDateKey: string;
  toDateKey: string;
  timeZone: string;
}): { startedAt: string; endedAt: string } {
  const deltaDays = dayOffset(input.fromDateKey, input.toDateKey);
  const endDateKey = toLocalDateKey(new Date(input.endedAt), input.timeZone);
  const targetEndDateKey = addCalendarDays(endDateKey, deltaDays);
  return {
    startedAt: remapInstantToDateKey(
      input.startedAt,
      input.toDateKey,
      input.timeZone,
    ),
    endedAt: remapInstantToDateKey(
      input.endedAt,
      targetEndDateKey,
      input.timeZone,
    ),
  };
}
