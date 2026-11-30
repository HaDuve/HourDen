import type {
  PlannedOverflowSplit,
  SkippedInvoice,
  SupportedLocale,
  TimeEntry,
} from "@hourden/domain";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useTranslation } from "react-i18next";
import { formatEntryTime } from "./formatEntryTime.js";
import { formatSkippedInvoicesSummary } from "./formatMoveSkipSummary.js";
import type { PlannedMoveRow } from "./MoveToNextPeriodDialog.js";

const MOVE_UNDO_MS = 6000;

type MoveUndoSnapshot = {
  entries: Array<{
    id: string;
    startedAt: string;
    endedAt: string;
    originalStartedAt: string | null;
  }>;
  remerge?: { stayId: string; moveId: string } | null;
  toastMessage?: string | null;
};

type UseTrackerBatchMoveOptions = {
  entries: TimeEntry[];
  setEntries: Dispatch<SetStateAction<TimeEntry[]>>;
  setSaving: (saving: boolean) => void;
  setError: (message: string | null) => void;
  refreshUnbilled: () => void;
  refreshEntries: () => Promise<void>;
  formatIsoDate: (isoDate: string) => string;
  formatDate: (date: Date) => string;
  locale: SupportedLocale;
};

export function useTrackerBatchMove({
  entries,
  setEntries,
  setSaving,
  setError,
  refreshUnbilled,
  refreshEntries,
  formatIsoDate,
  formatDate,
  locale,
}: UseTrackerBatchMoveOptions) {
  const { t } = useTranslation();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [plannedSplit, setPlannedSplit] = useState<PlannedOverflowSplit | null>(
    null,
  );
  const [plannedSplitTargetStartedAt, setPlannedSplitTargetStartedAt] = useState<
    string | null
  >(null);
  const [movePreview, setMovePreview] = useState<PlannedMoveRow[] | null>(null);
  const [pendingMoveUndo, setPendingMoveUndo] = useState<MoveUndoSnapshot | null>(
    null,
  );
  const moveUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearMoveUndoTimer = useCallback(() => {
    if (moveUndoTimerRef.current !== null) {
      clearTimeout(moveUndoTimerRef.current);
      moveUndoTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearMoveUndoTimer(), [clearMoveUndoTimer]);

  const selectedEntries = useMemo(
    () => entries.filter((entry) => selectedIds.has(entry.id)),
    [entries, selectedIds],
  );
  const selectedDurationMinutes = useMemo(() => {
    let total = 0;
    for (const entry of selectedEntries) {
      if (plannedSplit && entry.id === plannedSplit.entryId) {
        total += Math.round(plannedSplit.moveHours * 60);
      } else {
        total += entry.durationMinutes;
      }
    }
    return total;
  }, [selectedEntries, plannedSplit]);

  const toggleSelected = useCallback((entryId: string, selected: boolean) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (selected) next.add(entryId);
      else next.delete(entryId);
      return next;
    });
    if (!selected) {
      setPlannedSplit((current) =>
        current?.entryId === entryId ? null : current,
      );
    }
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setPlannedSplit(null);
    setPlannedSplitTargetStartedAt(null);
  }, []);

  const applyOverflowSuggestion = useCallback(
    (input: {
      selectedEntryIds: string[];
      plannedSplit: PlannedOverflowSplit | null;
      entries: TimeEntry[];
    }) => {
      setEntries((current) => {
        const byId = new Map(current.map((entry) => [entry.id, entry]));
        for (const entry of input.entries) {
          byId.set(entry.id, entry);
        }
        return [...byId.values()].sort(
          (a, b) =>
            new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
        );
      });
      setSelectedIds(new Set(input.selectedEntryIds));
      setPlannedSplit(input.plannedSplit);
    },
    [setEntries],
  );

  const formatPeriodLabel = useCallback(
    (period: { from: string; to: string }) =>
      `${formatIsoDate(period.from)} – ${formatIsoDate(period.to)}`,
    [formatIsoDate],
  );

  const formatSkippedSummary = useCallback(
    (skipped: SkippedInvoice[]) =>
      formatSkippedInvoicesSummary(skipped, (yearMonth) => {
        const [year, month] = yearMonth.split("-").map(Number);
        return formatDate(new Date(Date.UTC(year!, month! - 1, 1)));
      }, {
        alreadyInvoiced: (months, numbers) =>
          t("tracker.moveAlreadyInvoiced", { months, numbers }),
      }),
    [formatDate, t],
  );

  const openMovePreview = async () => {
    if (selectedEntries.length === 0) return;
    setSaving(true);
    setError(null);
    try {
      const previewIds = selectedEntries
        .filter((entry) => entry.id !== plannedSplit?.entryId)
        .map((entry) => entry.id);

      const idsToPreview = plannedSplit
        ? [...previewIds, plannedSplit.entryId]
        : previewIds;
      let moves: PlannedMoveRow[] = [];
      let splitTargetToStartedAt: string | null = null;
      if (idsToPreview.length > 0) {
        const res = await fetch("/api/time-entries/move-to-next-period/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entryIds: idsToPreview }),
        });
        if (!res.ok) {
          throw new Error(`Preview failed (${res.status})`);
        }
        const data = (await res.json()) as {
          moves: Array<{
            id: string;
            fromStartedAt: string;
            toStartedAt: string;
            targetPeriod: { from: string; to: string };
            skippedInvoices: SkippedInvoice[];
          }>;
        };
        const byId = new Map(selectedEntries.map((entry) => [entry.id, entry]));
        for (const move of data.moves) {
          if (plannedSplit && move.id === plannedSplit.entryId) {
            splitTargetToStartedAt = move.toStartedAt;
            continue;
          }
          moves.push({
            id: move.id,
            description: byId.get(move.id)?.description ?? null,
            fromStartedAt: move.fromStartedAt,
            toStartedAt: move.toStartedAt,
            targetPeriod: move.targetPeriod,
            skippedInvoices: move.skippedInvoices,
          });
        }
      }
      setMovePreview(moves);
      setPlannedSplitTargetStartedAt(splitTargetToStartedAt);
    } catch {
      setError(t("tracker.moveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const confirmMove = async () => {
    if (movePreview === null) return;
    if (movePreview.length === 0 && !plannedSplit) return;
    setSaving(true);
    setError(null);
    const entryIds = [
      ...movePreview.map((move) => move.id),
      ...(plannedSplit ? [plannedSplit.entryId] : []),
    ];
    const activeSplit = plannedSplit;
    try {
      const res = await fetch("/api/time-entries/move-to-next-period", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entryIds,
          plannedSplit: activeSplit
            ? { entryId: activeSplit.entryId, splitAt: activeSplit.splitAt }
            : null,
        }),
      });
      if (!res.ok) {
        throw new Error(`Move failed (${res.status})`);
      }
      const data = (await res.json()) as {
        entries: TimeEntry[];
        split: {
          stayId: string;
          moveId: string;
          description: string | null;
          splitAt: string;
        } | null;
        moves: Array<{
          id: string;
          previousStartedAt: string;
          previousEndedAt: string;
          previousOriginalStartedAt: string | null;
          targetPeriod: { from: string; to: string };
        }>;
      };
      const updatedById = new Map(data.entries.map((entry) => [entry.id, entry]));
      setEntries((current) => {
        const next = current.map((entry) => updatedById.get(entry.id) ?? entry);
        for (const entry of data.entries) {
          if (!next.some((row) => row.id === entry.id)) {
            next.push(entry);
          }
        }
        return next;
      });
      const moveHours = Math.round((selectedDurationMinutes / 60) * 10) / 10;
      const targetPeriod = data.moves[0]?.targetPeriod;
      const periodMonth = targetPeriod
        ? new Date(
            Date.UTC(
              Number(targetPeriod.from.slice(0, 4)),
              Number(targetPeriod.from.slice(5, 7)) - 1,
              1,
            ),
          ).toLocaleDateString(locale, { month: "long", timeZone: "UTC" })
        : "";
      const toastMessage = data.split
        ? t("tracker.entriesMovedWithSplit", {
            hours: moveHours,
            period: periodMonth,
            description:
              data.split.description?.trim() || t("tracker.noDescription"),
            splitAt: formatEntryTime(data.split.splitAt, locale),
          })
        : null;
      setSelectedIds(new Set());
      setPlannedSplit(null);
      setPlannedSplitTargetStartedAt(null);
      setMovePreview(null);
      clearMoveUndoTimer();
      setPendingMoveUndo({
        entries: data.moves.map((move) => ({
          id: move.id,
          startedAt: move.previousStartedAt,
          endedAt: move.previousEndedAt,
          originalStartedAt: move.previousOriginalStartedAt,
        })),
        remerge: data.split
          ? { stayId: data.split.stayId, moveId: data.split.moveId }
          : null,
        toastMessage,
      });
      moveUndoTimerRef.current = setTimeout(() => {
        setPendingMoveUndo(null);
        moveUndoTimerRef.current = null;
      }, MOVE_UNDO_MS);
      refreshUnbilled();
    } catch {
      setError(t("tracker.moveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const handleUndoMove = async () => {
    if (!pendingMoveUndo) return;
    const snapshot = pendingMoveUndo;
    clearMoveUndoTimer();
    setPendingMoveUndo(null);
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/time-entries/restore-dates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entries: snapshot.entries,
          remerge: snapshot.remerge ?? null,
        }),
      });
      if (!res.ok) {
        throw new Error(`Undo failed (${res.status})`);
      }
      await refreshEntries();
      refreshUnbilled();
    } catch {
      setError(t("tracker.moveUndoFailed"));
    } finally {
      setSaving(false);
    }
  };

  const handleMoveBack = async (entry: TimeEntry) => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/time-entries/move-back", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryIds: [entry.id] }),
      });
      if (!res.ok) {
        throw new Error(`Move back failed (${res.status})`);
      }
      const data = (await res.json()) as { entries: TimeEntry[] };
      const restored = data.entries[0];
      if (restored) {
        setEntries((current) =>
          current.map((item) => (item.id === restored.id ? restored : item)),
        );
      }
      refreshUnbilled();
    } catch {
      setError(t("tracker.moveBackFailed"));
    } finally {
      setSaving(false);
    }
  };

  const cancelMovePreview = useCallback(() => {
    setMovePreview(null);
    setPlannedSplitTargetStartedAt(null);
  }, []);

  return {
    selectedIds,
    selectedEntries,
    selectedDurationMinutes,
    toggleSelected,
    clearSelection,
    plannedSplit,
    plannedSplitTargetStartedAt,
    applyOverflowSuggestion,
    movePreview,
    openMovePreview,
    confirmMove,
    cancelMovePreview,
    pendingMoveUndo,
    handleUndoMove,
    handleMoveBack,
    formatPeriodLabel,
    formatSkippedSummary,
  };
}
