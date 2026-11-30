export type OverflowEntryCandidate = {
  id: string;
  startedAt: string;
  endedAt: string;
};

export type PlannedOverflowSplit = {
  entryId: string;
  splitAt: string;
  moveHours: number;
};

export type OverflowSelection = {
  selectedEntryIds: string[];
  plannedSplit: PlannedOverflowSplit | null;
  moveHours: number;
};

function durationHours(startedAt: string, endedAt: string): number {
  const ms = Date.parse(endedAt) - Date.parse(startedAt);
  return ms / 3_600_000;
}

function roundHours(hours: number): number {
  return Math.round(hours * 10) / 10;
}

/**
 * Suggest which billable Time Entries to Move to clear an over-cap remainder.
 * Walks newest-first: whole entries until the remainder is smaller than the
 * next entry; that boundary entry gets a planned split so the later part
 * (exactly the remaining overflow) moves.
 */
export function suggestOverflowSelection(input: {
  overCapByHours: number;
  entries: OverflowEntryCandidate[];
}): OverflowSelection {
  const overCap = roundHours(input.overCapByHours);
  if (!(overCap > 0)) {
    return { selectedEntryIds: [], plannedSplit: null, moveHours: 0 };
  }

  const newestFirst = [...input.entries].sort(
    (a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt),
  );

  const selectedEntryIds: string[] = [];
  let remaining = overCap;
  let plannedSplit: PlannedOverflowSplit | null = null;
  let moved = 0;

  for (const entry of newestFirst) {
    if (!(remaining > 0)) break;

    const hours = durationHours(entry.startedAt, entry.endedAt);
    if (!(hours > 0) || !Number.isFinite(hours)) continue;

    if (hours <= remaining + 1e-9) {
      selectedEntryIds.push(entry.id);
      remaining = roundHours(remaining - hours);
      moved = roundHours(moved + hours);
      continue;
    }

    const moveHours = roundHours(remaining);
    const endMs = Date.parse(entry.endedAt);
    const splitAt = new Date(endMs - moveHours * 3_600_000).toISOString();
    selectedEntryIds.push(entry.id);
    plannedSplit = {
      entryId: entry.id,
      splitAt,
      moveHours,
    };
    moved = roundHours(moved + moveHours);
    remaining = 0;
  }

  return {
    selectedEntryIds,
    plannedSplit,
    moveHours: moved,
  };
}

export type RemergeHalf = {
  id: string;
  projectId: string | null;
  description: string | null;
  tags: string[];
  billable: boolean;
  startedAt: string;
  endedAt: string;
};

function sameTags(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((tag, i) => tag === sortedB[i]);
}

/**
 * True when two Split halves can be re-merged on Undo: same Project,
 * Description, Tags, and billable flag, and still contiguous in time.
 * Tag comparison is order-insensitive; empty/missing tags normalize to [].
 */
export function canRemergeSplitHalves(
  stay: RemergeHalf,
  moved: RemergeHalf,
): boolean {
  if (!stay.endedAt || !moved.startedAt || !moved.endedAt) return false;
  if (stay.endedAt !== moved.startedAt) return false;
  if (new Date(moved.endedAt).getTime() <= new Date(moved.startedAt).getTime()) {
    return false;
  }
  if (stay.projectId !== moved.projectId) return false;
  if ((stay.description ?? null) !== (moved.description ?? null)) return false;
  if (stay.billable !== moved.billable) return false;
  if (!sameTags(stay.tags ?? [], moved.tags ?? [])) return false;
  return true;
}
