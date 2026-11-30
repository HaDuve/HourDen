export type SplitTimeEntryInput = {
  splitAt: string;
};

export type SplitRejection = "running" | "invoiced" | "invalid_split_at";

/** Midpoint instant between start and end (floored to whole milliseconds). */
export function defaultSplitAt(startedAt: string, endedAt: string): string {
  const start = new Date(startedAt).getTime();
  const end = new Date(endedAt).getTime();
  return new Date(Math.floor((start + end) / 2)).toISOString();
}

/** True when splitAt is a valid instant strictly inside [startedAt, endedAt]. */
export function isValidSplitAt(
  startedAt: string,
  endedAt: string,
  splitAt: string,
): boolean {
  const start = new Date(startedAt).getTime();
  const end = new Date(endedAt).getTime();
  const split = new Date(splitAt).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || Number.isNaN(split)) {
    return false;
  }
  return split > start && split < end;
}

type SplitCandidate = {
  isRunning: boolean;
  invoiced: boolean;
  startedAt: string;
  endedAt: string | null;
  splitAt: string;
};

/** Why a Split cannot proceed, or null when allowed. */
export function splitRejectionReason(entry: SplitCandidate): SplitRejection | null {
  if (entry.isRunning || entry.endedAt === null) {
    return "running";
  }
  if (entry.invoiced) {
    return "invoiced";
  }
  if (!isValidSplitAt(entry.startedAt, entry.endedAt, entry.splitAt)) {
    return "invalid_split_at";
  }
  return null;
}
