export type BillableDurationEntry = {
  startedAt: string;
  endedAt: string | null;
  billable: boolean;
};

export type MonthlyHourCapStatus = {
  monthlyHourCap: number;
  trackedHours: number;
  /** Null when tracked hours are at or under the Monthly Hour Cap. */
  overCapByHours: number | null;
};

function roundHours(hours: number): number {
  return Math.round(hours * 10) / 10;
}

/** Sum duration (hours) of billable stopped Time Entries. */
export function sumBillableTrackedHours(
  entries: BillableDurationEntry[],
): number {
  let ms = 0;
  for (const entry of entries) {
    if (!entry.billable || entry.endedAt === null) continue;
    const started = Date.parse(entry.startedAt);
    const ended = Date.parse(entry.endedAt);
    if (!Number.isFinite(started) || !Number.isFinite(ended) || ended <= started) {
      continue;
    }
    ms += ended - started;
  }
  return roundHours(ms / 3_600_000);
}

/**
 * Compare billable tracked hours in a Billing Period against an optional
 * Monthly Hour Cap. Null cap → null (no warning).
 */
export function computeMonthlyHourCapStatus(
  monthlyHourCap: number | null,
  entries: BillableDurationEntry[],
): MonthlyHourCapStatus | null {
  if (monthlyHourCap === null) return null;

  const trackedHours = sumBillableTrackedHours(entries);
  const over = roundHours(trackedHours - monthlyHourCap);

  return {
    monthlyHourCap,
    trackedHours,
    overCapByHours: over > 0 ? over : null,
  };
}
