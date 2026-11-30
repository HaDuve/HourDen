import type { SkippedInvoice, TimeEntry } from "@hourden/domain";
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
};

type UseTrackerBatchMoveOptions = {
  entries: TimeEntry[];
  setEntries: Dispatch<SetStateAction<TimeEntry[]>>;
  setSaving: (saving: boolean) => void;
  setError: (message: string | null) => void;
  refreshUnbilled: () => void;
  formatIsoDate: (isoDate: string) => string;
  formatDate: (date: Date) => string;
};

export function useTrackerBatchMove({
  entries,
  setEntries,
  setSaving,
  setError,
  refreshUnbilled,
  formatIsoDate,
  formatDate,
}: UseTrackerBatchMoveOptions) {
  const { t } = useTranslation();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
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
  const selectedDurationMinutes = useMemo(
    () => selectedEntries.reduce((sum, entry) => sum + entry.durationMinutes, 0),
    [selectedEntries],
  );

  const toggleSelected = useCallback((entryId: string, selected: boolean) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (selected) next.add(entryId);
      else next.delete(entryId);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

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
      const res = await fetch("/api/time-entries/move-to-next-period/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entryIds: selectedEntries.map((entry) => entry.id),
        }),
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
      setMovePreview(
        data.moves.map((move) => ({
          id: move.id,
          description: byId.get(move.id)?.description ?? null,
          fromStartedAt: move.fromStartedAt,
          toStartedAt: move.toStartedAt,
          targetPeriod: move.targetPeriod,
          skippedInvoices: move.skippedInvoices,
        })),
      );
    } catch {
      setError(t("tracker.moveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const confirmMove = async () => {
    if (!movePreview || movePreview.length === 0) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/time-entries/move-to-next-period", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entryIds: movePreview.map((move) => move.id),
        }),
      });
      if (!res.ok) {
        throw new Error(`Move failed (${res.status})`);
      }
      const data = (await res.json()) as {
        entries: TimeEntry[];
        moves: Array<{
          id: string;
          previousStartedAt: string;
          previousEndedAt: string;
          previousOriginalStartedAt: string | null;
        }>;
      };
      const updatedById = new Map(data.entries.map((entry) => [entry.id, entry]));
      setEntries((current) =>
        current.map((entry) => updatedById.get(entry.id) ?? entry),
      );
      setSelectedIds(new Set());
      setMovePreview(null);
      clearMoveUndoTimer();
      setPendingMoveUndo({
        entries: data.moves.map((move) => ({
          id: move.id,
          startedAt: move.previousStartedAt,
          endedAt: move.previousEndedAt,
          originalStartedAt: move.previousOriginalStartedAt,
        })),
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
        body: JSON.stringify({ entries: snapshot.entries }),
      });
      if (!res.ok) {
        throw new Error(`Undo failed (${res.status})`);
      }
      const data = (await res.json()) as { entries: TimeEntry[] };
      const updatedById = new Map(data.entries.map((entry) => [entry.id, entry]));
      setEntries((current) =>
        current.map((entry) => updatedById.get(entry.id) ?? entry),
      );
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

  return {
    selectedIds,
    selectedEntries,
    selectedDurationMinutes,
    toggleSelected,
    clearSelection,
    movePreview,
    openMovePreview,
    confirmMove,
    cancelMovePreview: () => setMovePreview(null),
    pendingMoveUndo,
    handleUndoMove,
    handleMoveBack,
    formatPeriodLabel,
    formatSkippedSummary,
  };
}
