import {
  computeLiveEarnings,
  groupTrackerEntriesByMonth,
  type Client,
  type PlannedOverflowSplit,
  type Project,
  type TimeEntry,
  type UpdateTimeEntryInput,
} from "@hourden/domain";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageMain } from "./layout/PageMain.js";
import { ResponsiveOverlay } from "./layout/ResponsiveOverlay.js";
import {
  emptyStateClass,
  errorBannerClass,
  listPanelClass,
  metaTextClass,
  mutedOutlineButtonClass,
  numericMetaValueClass,
  numericValueClass,
  pageSubtitleClass,
  pageTitleLargeClass,
  primaryButtonClass,
  selectClass,
} from "./layout/ui-classes.js";
import { useIsMobile } from "./layout/use-is-mobile.js";
import { useLocaleFormat } from "./locale/use-locale-format.js";
import {
  readStoredTrackerEntryLimit,
  TRACKER_ENTRY_LIMITS,
  storeTrackerEntryLimit,
  type TrackerEntryLimit,
} from "./tracker-entry-limit.js";
import {
  DayRibbon,
  type DayRibbonCreateInput,
  type DayRibbonResizeInput,
} from "./tracker/DayRibbon.js";
import { formatEntryTime } from "./tracker/formatEntryTime.js";
import { groupProjectsByClient } from "./tracker/groupProjectsByClient.js";
import { MoveToNextPeriodDialog } from "./tracker/MoveToNextPeriodDialog.js";
import {
  TrackerEntryEditForm,
  entryToEditForm,
  toEditPatch,
  type TrackerEntryEditFormData,
} from "./tracker/TrackerEntryEditForm.js";
import { TrackerEntryRow } from "./tracker/TrackerEntryRow.js";
import { TrackerListSkeleton } from "./tracker/TrackerListSkeleton.js";
import { TrackerTimerBar } from "./tracker/TrackerTimerBar.js";
import { useLiveCounter } from "./tracker/useLiveCounter.js";
import { useTrackerBatchMove } from "./tracker/useTrackerBatchMove.js";
import { useUndoableDelete } from "./tracker/useUndoableDelete.js";
import { localDateValue, localDatetimeValue } from "./tracker/localDatetimeValue.js";
import {
  isTrackerOrganizeMode,
  organizeTrackerHref,
} from "./tracker/organizeTrackerHref.js";
import { todayDateInTimeZone } from "./today-date.js";
import { useRunningTimer } from "./running-timer/RunningTimerContext.js";
import { useWorkspaceEvents } from "./useWorkspaceEvents.js";

const DAY_RIBBON_HIGHLIGHT_MS = 2000;

type UnbilledThisMonth = {
  totalAmount: number;
  incompleteCount: number;
};

function sumEntryAmounts(entries: TimeEntry[]): number | null {
  let total = 0;
  let hasAmount = false;
  for (const entry of entries) {
    if (entry.amount !== null) {
      total += entry.amount;
      hasAmount = true;
    }
  }
  return hasAmount ? total : null;
}

type EditFormData = TrackerEntryEditFormData;

function durationFromEditForm(form: EditFormData): number {
  const start = new Date(form.startedAt).getTime();
  const end = new Date(form.endedAt).getTime();
  if (end <= start) {
    return 0;
  }
  return Math.round((end - start) / 60_000);
}

type BarFormData = {
  description: string;
  projectId: string;
  startedAt: string;
  endedAt: string;
};

function emptyBarForm(): BarFormData {
  return {
    description: "",
    projectId: "",
    startedAt: "",
    endedAt: "",
  };
}

async function fetchTrackerEntries(limit: TrackerEntryLimit): Promise<TimeEntry[]> {
  const res = await fetch(`/api/time-entries?limit=${limit}`);
  if (!res.ok) {
    throw new Error(`Failed to load entries (${res.status})`);
  }
  const data = (await res.json()) as { entries: TimeEntry[] };
  return data.entries;
}

async function fetchCalendarTimezone(): Promise<string> {
  const res = await fetch("/api/auth/me", { credentials: "include" });
  if (!res.ok) {
    throw new Error(`Failed to load session (${res.status})`);
  }
  const data = (await res.json()) as { calendarTimezone: string };
  return data.calendarTimezone;
}

async function fetchProjects(): Promise<Project[]> {
  const res = await fetch("/api/projects");
  if (!res.ok) {
    throw new Error(`Failed to load projects (${res.status})`);
  }
  const data = (await res.json()) as { projects: Project[] };
  return data.projects;
}

async function fetchClients(): Promise<Client[]> {
  const res = await fetch("/api/clients");
  if (!res.ok) {
    throw new Error(`Failed to load clients (${res.status})`);
  }
  const data = (await res.json()) as { clients: Client[] };
  return data.clients;
}

async function fetchUnbilledThisMonth(): Promise<UnbilledThisMonth> {
  const res = await fetch("/api/time-entries/unbilled-this-month");
  if (!res.ok) {
    throw new Error(`Failed to load unbilled summary (${res.status})`);
  }
  return res.json() as Promise<UnbilledThisMonth>;
}

function billableRateForProject(
  projectId: string | null | undefined,
  projects: Project[],
  clients: Client[],
): number | null {
  if (!projectId) {
    return null;
  }
  const project = projects.find((entry) => entry.id === projectId);
  if (!project) {
    return null;
  }
  const client = clients.find((entry) => entry.id === project.clientId);
  return client?.defaultRate ?? null;
}

export default function TrackerPage() {
  const { t } = useTranslation();
  const { locale, formatCurrency, formatDurationMinutes, formatDate, formatIsoDate } =
    useLocaleFormat();
  const { running, refresh: refreshRunningTimer, replaceRunning, suppressRemoteStopNotice } = useRunningTimer();
  const [calendarTimezone, setCalendarTimezone] = useState<string | null>(null);
  const [entries, setEntries] = useState<TimeEntry[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [entryLimit, setEntryLimit] = useState<TrackerEntryLimit>(
    readStoredTrackerEntryLimit(),
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<TimeEntry | null>(null);
  const [editForm, setEditForm] = useState<EditFormData>({
    description: "",
    projectId: "",
    startedAt: "",
    endedAt: "",
  });
  const [barForm, setBarForm] = useState<BarFormData>(emptyBarForm);
  const [unbilled, setUnbilled] = useState<UnbilledThisMonth | null>(null);
  const [highlightedEntryId, setHighlightedEntryId] = useState<string | null>(
    null,
  );
  const [hoveredEntryId, setHoveredEntryId] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const organizeMode = isTrackerOrganizeMode(searchParams);
  const highlightTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const overflowAppliedRef = useRef(false);

  const liveCounter = useLiveCounter(running?.startedAt ?? null);

  const selectEntryFromRibbon = useCallback((entryId: string) => {
    const row = document.querySelector<HTMLElement>(
      `[data-entry-id="${entryId}"]`,
    );
    row?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    if (highlightTimeoutRef.current) {
      clearTimeout(highlightTimeoutRef.current);
    }
    setHighlightedEntryId(entryId);
    highlightTimeoutRef.current = setTimeout(() => {
      setHighlightedEntryId(null);
      highlightTimeoutRef.current = null;
    }, DAY_RIBBON_HIGHLIGHT_MS);
  }, []);

  const hoverEntry = useCallback((entryId: string | null) => {
    setHoveredEntryId(entryId);
  }, []);

  useEffect(() => {
    return () => {
      if (highlightTimeoutRef.current) {
        clearTimeout(highlightTimeoutRef.current);
      }
    };
  }, []);
  const projectGroups = useMemo(
    () => groupProjectsByClient(projects, clients),
    [projects, clients],
  );
  const runningBillableRate = useMemo(
    () => billableRateForProject(barForm.projectId || running?.projectId, projects, clients),
    [barForm.projectId, running?.projectId, projects, clients],
  );
  const liveEarningsLabel = useMemo(() => {
    if (!running || runningBillableRate === null) {
      return null;
    }
    return formatCurrency(
      computeLiveEarnings(liveCounter.elapsedSeconds, runningBillableRate),
    );
  }, [running, runningBillableRate, liveCounter.elapsedSeconds, formatCurrency]);
  const projectNameById = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );
  const projectColorById = useMemo(
    () => new Map(projects.map((project) => [project.id, project.color])),
    [projects],
  );

  const today =
    calendarTimezone === null ? null : todayDateInTimeZone(calendarTimezone);

  useEffect(() => {
    let cancelled = false;
    void fetchCalendarTimezone()
      .then((timeZone) => {
        if (!cancelled) {
          setCalendarTimezone(timeZone);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError(t("tracker.loadFailed"));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [t]);

  const load = useCallback(async () => {
    if (!calendarTimezone) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [loadedEntries, loadedProjects, loadedClients, loadedUnbilled] =
        await Promise.all([
          fetchTrackerEntries(entryLimit),
          fetchProjects(),
          fetchClients(),
          fetchUnbilledThisMonth().catch(() => null),
        ]);
      setEntries(loadedEntries);
      setProjects(loadedProjects);
      setClients(loadedClients);
      if (loadedUnbilled) {
        setUnbilled(loadedUnbilled);
      }
    } catch {
      setError(t("tracker.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [calendarTimezone, entryLimit, t]);

  const refreshUnbilled = useCallback(async () => {
    try {
      setUnbilled(await fetchUnbilledThisMonth());
    } catch {
      // Keep last known chip; list load errors surface via tracker.loadFailed.
    }
  }, []);

  const refreshEntries = useCallback(async () => {
    try {
      const [loadedEntries] = await Promise.all([
        fetchTrackerEntries(entryLimit),
        refreshUnbilled(),
      ]);
      setEntries(loadedEntries);
    } catch {
      setError(t("tracker.loadFailed"));
    }
  }, [entryLimit, refreshUnbilled, t]);

  useWorkspaceEvents({
    "timer-changed": () => {
      void refreshEntries();
    },
    "today-changed": () => {
      void refreshEntries();
    },
  });

  useEffect(() => {
    if (calendarTimezone) {
      void load();
    }
  }, [calendarTimezone, load]);

  const {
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
  } = useTrackerBatchMove({
    entries,
    setEntries,
    setSaving,
    setError,
    refreshUnbilled: () => {
      void refreshUnbilled();
    },
    refreshEntries,
    formatIsoDate,
    formatDate,
    locale,
  });

  useEffect(() => {
    if (loading || overflowAppliedRef.current) return;
    const clientId = searchParams.get("overflowClientId");
    const from = searchParams.get("overflowFrom");
    const to = searchParams.get("overflowTo");
    const overCapRaw = searchParams.get("overCapByHours");
    if (!clientId || !from || !to || !overCapRaw) return;

    overflowAppliedRef.current = true;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const applyOverflow = async () => {
      try {
        const res = await fetch(
          `/api/time-entries/overflow-suggestion?clientId=${encodeURIComponent(clientId)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&overCapByHours=${encodeURIComponent(overCapRaw)}`,
        );
        if (!res.ok) throw new Error(`overflow suggestion failed (${res.status})`);
        const data = (await res.json()) as {
          selectedEntryIds: string[];
          plannedSplit: PlannedOverflowSplit | null;
          moveHours: number;
          entries: TimeEntry[];
        };
        if (cancelled) return;
        applyOverflowSuggestion({
          selectedEntryIds: data.selectedEntryIds,
          plannedSplit: data.plannedSplit,
          entries: data.entries ?? [],
        });
        setSearchParams(
          (current) => {
            const next = new URLSearchParams(current);
            next.delete("overflowClientId");
            next.delete("overflowFrom");
            next.delete("overflowTo");
            next.delete("overCapByHours");
            return next;
          },
          { replace: true },
        );
      } catch {
        if (cancelled) return;
        // One automatic retry after fetch failure (deep-link race with list load).
        if (retryTimer === null) {
          retryTimer = setTimeout(() => {
            void applyOverflow();
          }, 400);
          return;
        }
        setError(t("tracker.selectOverflowFailed"));
      }
    };

    void applyOverflow();

    return () => {
      cancelled = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
    };
  }, [
    loading,
    searchParams,
    setSearchParams,
    applyOverflowSuggestion,
    t,
  ]);

  useEffect(() => {
    if (!running) {
      setBarForm((current) => {
        if (current.startedAt === "" && current.endedAt === "") {
          return current;
        }
        return { ...current, startedAt: "", endedAt: "" };
      });
      return;
    }

    setBarForm({
      description: running.description ?? "",
      projectId: running.projectId ?? "",
      startedAt: localDatetimeValue(new Date(running.startedAt)),
      endedAt: "",
    });
  }, [running?.id]);

  const patchEntry = async (entryId: string, patch: UpdateTimeEntryInput) => {
    setError(null);
    const res = await fetch(`/api/time-entries/${entryId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      const message = body?.error ?? t("tracker.saveFailed");
      setError(message);
      throw new Error(message);
    }
    const updated = (await res.json()) as TimeEntry;
    setEntries((current) => current.map((entry) => (entry.id === updated.id ? updated : entry)));
    void refreshUnbilled();
    return updated;
  };

  const splitEntry = async (entryId: string, splitAt: string) => {
    setError(null);
    const res = await fetch(`/api/time-entries/${entryId}/split`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ splitAt }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      const message = body?.error ?? t("tracker.splitFailed");
      setError(message);
      throw new Error(message);
    }
    await refreshEntries();
  };

  const createEntryFromRibbon = async (input: DayRibbonCreateInput) => {
    setError(null);
    const res = await fetch("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        description: input.description,
        startedAt: input.startedAt,
        endedAt: input.endedAt,
        projectId: input.projectId,
      }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as {
        error?: string;
      } | null;
      const message = body?.error ?? t("tracker.saveFailed");
      setError(message);
      throw new Error(message);
    }
    await load();
  };

  const resizeEntryFromRibbon = async (input: DayRibbonResizeInput) => {
    const patch: UpdateTimeEntryInput = {};
    if (input.startedAt !== undefined) patch.startedAt = input.startedAt;
    if (input.endedAt !== undefined) patch.endedAt = input.endedAt;
    await patchEntry(input.entryId, patch);
  };

  const patchRunningEntry = async (patch: {
    description?: string;
    projectId?: string | null;
  }) => {
    if (!running) return;

    setError(null);
    try {
      const body: { description?: string | null; projectId?: string | null } = {
        ...patch,
      };
      if (patch.projectId !== undefined && patch.description === undefined) {
        body.description = barForm.description.trim() || null;
      }

      const res = await fetch(`/api/time-entries/${running.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        throw new Error(`Update failed (${res.status})`);
      }
      const updated = (await res.json()) as TimeEntry;
      replaceRunning(updated);
      setBarForm((current) => ({
        description:
          patch.description !== undefined ? patch.description : current.description,
        projectId: updated.projectId ?? "",
        startedAt: current.startedAt,
        endedAt: current.endedAt,
      }));
    } catch {
      setError(t("tracker.saveFailed"));
    }
  };

  const handleLimitChange = (nextLimit: TrackerEntryLimit) => {
    setEntryLimit(nextLimit);
    storeTrackerEntryLimit(nextLimit);
  };

  const startTimer = async () => {
    if (barForm.endedAt && !barForm.startedAt) {
      setError(t("tracker.startRequired"));
      return;
    }

    setSaving(true);
    setError(null);
    suppressRemoteStopNotice();
    try {
      const body: {
        description: string | null;
        projectId: string | null;
        startedAt?: string;
      } = {
        description: barForm.description.trim() || null,
        projectId: barForm.projectId || null,
      };
      if (barForm.startedAt) {
        body.startedAt = new Date(barForm.startedAt).toISOString();
      }

      const res = await fetch("/api/time-entries/timer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        throw new Error(`Start failed (${res.status})`);
      }
      await load();
      await refreshRunningTimer();
    } catch {
      setError(t("tracker.startFailed"));
    } finally {
      setSaving(false);
    }
  };

  const stopTimer = async (endedAt?: string) => {
    if (!running) return;

    setSaving(true);
    setError(null);
    suppressRemoteStopNotice();
    try {
      const body: { description?: string; endedAt?: string } = {
        description: barForm.description.trim() || undefined,
      };
      if (endedAt) {
        body.endedAt = new Date(endedAt).toISOString();
      }

      const res = await fetch(`/api/time-entries/${running.id}/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const responseBody = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        const message = responseBody?.error ?? t("tracker.stopFailed");
        setError(message);
        throw new Error(message);
      }
      setBarForm(emptyBarForm());
      await load();
      await refreshRunningTimer();
    } catch {
      setError((current) => current ?? t("tracker.stopFailed"));
    } finally {
      setSaving(false);
    }
  };

  const saveManualEntry = async () => {
    setSaving(true);
    setError(null);

    try {
      const res = await fetch("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: barForm.description.trim(),
          startedAt: new Date(barForm.startedAt).toISOString(),
          endedAt: new Date(barForm.endedAt).toISOString(),
          projectId: barForm.projectId || null,
        }),
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        const message = body?.error ?? t("tracker.saveFailed");
        setError(message);
        throw new Error(message);
      }

      setBarForm(emptyBarForm());
      await load();
    } catch {
      // Error banner already set for API failures; network failures fall through.
      setError((current) => current ?? t("tracker.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const handleStartedAtChange = (startedAt: string) => {
    if (saving) return;
    setBarForm((current) => ({ ...current, startedAt }));
    if (running && startedAt) {
      void patchEntry(running.id, {
        startedAt: new Date(startedAt).toISOString(),
      }).then((updated) => {
        replaceRunning(updated);
      }).catch(() => {
        // Error banner already set by patchEntry.
      });
    }
  };

  const handleEndedAtChange = (endedAt: string) => {
    if (saving) return;
    setBarForm((current) => ({ ...current, endedAt }));
    if (running && endedAt) {
      if (new Date(endedAt).getTime() <= new Date(running.startedAt).getTime()) {
        setError(t("tracker.invalidRange"));
        return;
      }
      void stopTimer(endedAt);
    }
  };

  const openMobileEdit = (entry: TimeEntry) => {
    setEditing(entry);
    setEditForm(entryToEditForm(entry));
  };

  const saveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editing) return;

    setSaving(true);
    setError(null);
    try {
      await patchEntry(editing.id, toEditPatch(editForm, editing));
      setEditing(null);
    } catch {
      // Error banner already set by patchEntry.
    } finally {
      setSaving(false);
    }
  };

  const commitDelete = useCallback(async (entry: TimeEntry) => {
    const res = await fetch(`/api/time-entries/${entry.id}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      throw new Error(`Delete failed (${res.status})`);
    }
  }, []);

  const {
    pendingDelete,
    requestDelete,
    undo: undoDelete,
  } = useUndoableDelete<TimeEntry>({
    onCommit: commitDelete,
    onCommitError: (entry) => {
      setEntries((current) =>
        current.some((item) => item.id === entry.id)
          ? current
          : [...current, entry],
      );
      setError(t("tracker.deleteFailed"));
    },
  });

  const handleDelete = (entry: TimeEntry) => {
    setEntries((current) => current.filter((item) => item.id !== entry.id));
    requestDelete(entry);
  };

  const handleUndoDelete = () => {
    const restored = undoDelete();
    if (!restored) return;
    setEntries((current) =>
      current.some((item) => item.id === restored.id)
        ? current
        : [...current, restored],
    );
  };

  const isMobile = useIsMobile();
  const monthGroups =
    calendarTimezone && today
      ? groupTrackerEntriesByMonth(entries, {
          timeZone: calendarTimezone,
          today,
          locale,
        })
      : [];

  const renderDayEntries = (day: (typeof monthGroups)[number]["days"][number]) => (
    <ul className={listPanelClass}>
      {day.entries.map((entry) => (
          <TrackerEntryRow
            key={entry.id}
            entry={entry}
            projectName={
              entry.projectId
                ? (projectNameById.get(entry.projectId) ?? null)
                : null
            }
            projectColor={
              entry.projectId
                ? (projectColorById.get(entry.projectId) ?? null)
                : null
            }
            projectGroups={projectGroups}
            isMobile={isMobile}
            formatDurationMinutes={formatDurationMinutes}
            formatCurrency={formatCurrency}
            formatDateTime={(iso) => formatEntryTime(iso, locale)}
            formatMovedFromDate={(iso) =>
              formatIsoDate(localDateValue(new Date(iso)))
            }
            liveDuration={entry.isRunning ? liveCounter.text : null}
            highlighted={highlightedEntryId === entry.id}
            hovered={hoveredEntryId === entry.id}
            onHoverChange={hoverEntry}
            selected={selectedIds.has(entry.id)}
            onSelectedChange={
              organizeMode && !entry.isRunning && !entry.invoiced
                ? (selected) => toggleSelected(entry.id, selected)
                : undefined
            }
            plannedSplit={
              organizeMode && plannedSplit?.entryId === entry.id
                ? plannedSplit
                : null
            }
            allowSplit={organizeMode}
            saving={saving}
            onPatch={async (patch) => {
              await patchEntry(entry.id, patch);
            }}
            onSplit={async (splitAt) => {
              await splitEntry(entry.id, splitAt);
            }}
            onDelete={() => handleDelete(entry)}
            onMoveBack={
              entry.originalStartedAt && !entry.invoiced
                ? () => void handleMoveBack(entry)
                : undefined
            }
            onMobileEdit={() => openMobileEdit(entry)}
          />
        ))}
    </ul>
  );

  const renderDayHeader = (day: (typeof monthGroups)[number]["days"][number]) => {
    const dayAmount = sumEntryAmounts(day.entries);
    return (
      <div className="mb-1 border-b border-divider px-1 py-2">
        <h3 className="text-sm font-medium text-content">{day.dayLabel}</h3>
        <p className={`mt-0.5 ${numericMetaValueClass} text-left`}>
          {formatDurationMinutes(day.totalDurationMinutes)}
          {dayAmount !== null && (
            <span className={`ml-2 ${numericValueClass} text-sm`}>
              {formatCurrency(dayAmount)}
            </span>
          )}
        </p>
        {calendarTimezone && (
          <DayRibbon
            dateKey={day.date}
            timeZone={calendarTimezone}
            now={liveCounter.now}
            entries={day.entries.map((entry) => ({
              id: entry.id,
              startedAt: entry.startedAt,
              endedAt: entry.endedAt,
              description: entry.description,
              projectName: entry.projectId
                ? (projectNameById.get(entry.projectId) ?? null)
                : null,
              projectColor: entry.projectId
                ? (projectColorById.get(entry.projectId) ?? null)
                : null,
              locked: entry.locked,
            }))}
            formatTime={(iso) => formatEntryTime(iso, locale)}
            onSelectEntry={selectEntryFromRibbon}
            hoveredEntryId={hoveredEntryId}
            onHoverEntry={hoverEntry}
            projectGroups={projectGroups}
            onCreateEntry={createEntryFromRibbon}
            onResizeEntry={resizeEntryFromRibbon}
          />
        )}
      </div>
    );
  };

  return (
    <PageMain variant="flex" width="wide">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className={pageTitleLargeClass}>{t("tracker.title")}</h1>
          <p
            className={pageSubtitleClass}
            aria-live={organizeMode ? "polite" : undefined}
          >
            {organizeMode
              ? t("tracker.organizeModeHint")
              : t("tracker.subtitle")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {organizeMode ? (
            <button
              type="button"
              onClick={() => {
                clearSelection();
                setSearchParams(
                  (current) => {
                    const next = new URLSearchParams(current);
                    next.delete("organize");
                    return next;
                  },
                  { replace: true },
                );
              }}
              className={`${mutedOutlineButtonClass} px-3 py-1.5 text-sm`}
            >
              {t("tracker.organizeModeDone")}
            </button>
          ) : (
            <Link
              to={organizeTrackerHref()}
              className={`${mutedOutlineButtonClass} px-3 py-1.5 text-sm no-underline`}
            >
              {t("tracker.organizePeriods")}
            </Link>
          )}
          {unbilled && (
            <Link
              to="/close-the-month"
              className="rounded-md border border-divider px-3 py-2 text-sm text-content no-underline hover:bg-surface-hover"
              aria-label={t("tracker.unbilledAria", {
                amount: formatCurrency(unbilled.totalAmount),
              })}
            >
              <span className={metaTextClass}>{t("tracker.unbilled")}</span>
              <span className={`ml-2 ${numericValueClass} text-sm`}>
                {formatCurrency(unbilled.totalAmount)}
              </span>
              {unbilled.incompleteCount > 0 ? (
                <span className={`ml-2 ${metaTextClass}`}>
                  {t("tracker.unbilledIncomplete", {
                    count: unbilled.incompleteCount,
                  })}
                </span>
              ) : null}
            </Link>
          )}
        </div>
      </header>

      <TrackerTimerBar
        running={running}
        liveCounter={liveCounter.text}
        liveEarnings={liveEarningsLabel}
        description={barForm.description}
        projectId={barForm.projectId}
        projectGroups={projectGroups}
        saving={saving}
        startedAt={barForm.startedAt}
        endedAt={barForm.endedAt}
        onDescriptionChange={(description) =>
          setBarForm((current) => ({ ...current, description }))
        }
        onDescriptionSuggestionSelect={(suggestion) => {
          setBarForm((current) => ({
            ...current,
            description: suggestion.description,
            projectId: suggestion.projectId ?? "",
          }));
          if (running) {
            void patchRunningEntry({
              description: suggestion.description,
              projectId: suggestion.projectId,
            });
          }
        }}
        onProjectChange={(projectId) => {
          setBarForm((current) => ({ ...current, projectId }));
          if (running) {
            void patchRunningEntry({ projectId: projectId || null });
          }
        }}
        onStartedAtChange={handleStartedAtChange}
        onEndedAtChange={handleEndedAtChange}
        onStart={() => void startTimer()}
        onStop={() => void stopTimer()}
        onAddManual={() => void saveManualEntry()}
      />

      {error && <p className={errorBannerClass}>{error}</p>}

      {loading ? (
        <TrackerListSkeleton label={t("tracker.loading")} />
      ) : entries.length === 0 ? (
        <p className={emptyStateClass}>{t("tracker.empty")}</p>
      ) : (
        <div
          className="space-y-6"
          {...(!isMobile
            ? { role: "region", "aria-label": t("tracker.dayTimeline") }
            : {})}
        >
          {monthGroups.map((month) => {
            const monthAmount = sumEntryAmounts(
              month.days.flatMap((day) => day.entries),
            );
            return (
              <section key={month.monthKey} aria-label={month.monthLabel}>
                <div className="mb-2 px-1">
                  <h2 className="text-sm font-semibold text-content">
                    {month.monthLabel}
                  </h2>
                  <p className={`mt-0.5 ${numericMetaValueClass} text-left`}>
                    {formatDurationMinutes(month.totalDurationMinutes)}
                    {monthAmount !== null && (
                      <span className={`ml-2 ${numericValueClass} text-sm`}>
                        {formatCurrency(monthAmount)}
                      </span>
                    )}
                  </p>
                </div>

                <div className="space-y-4">
                  {month.days.map((day) => (
                    <div key={day.date}>
                      {renderDayHeader(day)}
                      {renderDayEntries(day)}
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {organizeMode && selectedEntries.length > 0 ? (
        <div
          role="region"
          aria-label={t("tracker.selectionBar")}
          className="pointer-events-auto fixed inset-x-0 bottom-20 z-40 flex justify-center px-4 md:bottom-6"
        >
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-divider bg-surface px-4 py-3 text-sm text-content shadow-lg">
            <span>
              {t("tracker.selectionSummary", {
                count: selectedEntries.length,
                duration: formatDurationMinutes(selectedDurationMinutes),
              })}
            </span>
            <button
              type="button"
              onClick={() => void openMovePreview()}
              disabled={saving}
              className={`${primaryButtonClass} px-3 py-1.5`}
            >
              {t("tracker.moveToNextPeriod")}
            </button>
            <button
              type="button"
              onClick={clearSelection}
              className={`${mutedOutlineButtonClass} px-3 py-1.5`}
            >
              {t("tracker.clearSelection")}
            </button>
          </div>
        </div>
      ) : null}

      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-20 z-40 flex justify-center px-4 md:bottom-6"
      >
        {pendingDelete && (
          <div className="pointer-events-auto flex items-center gap-3 rounded-lg border border-divider bg-surface px-4 py-3 text-sm text-content shadow-lg">
            <span>{t("tracker.entryDeleted")}</span>
            <button
              type="button"
              onClick={handleUndoDelete}
              className={`${primaryButtonClass} px-3 py-1.5`}
            >
              {t("common.undo")}
            </button>
          </div>
        )}
        {pendingMoveUndo && (
          <div className="pointer-events-auto flex items-center gap-3 rounded-lg border border-divider bg-surface px-4 py-3 text-sm text-content shadow-lg">
            <span>
              {pendingMoveUndo.toastMessage ?? t("tracker.entriesMoved")}
            </span>
            <button
              type="button"
              onClick={() => void handleUndoMove()}
              className={`${primaryButtonClass} px-3 py-1.5`}
            >
              {t("common.undo")}
            </button>
          </div>
        )}
      </div>

      {movePreview ? (
        <MoveToNextPeriodDialog
          moves={movePreview}
          plannedSplit={
            plannedSplit
              ? {
                  entryId: plannedSplit.entryId,
                  splitAt: plannedSplit.splitAt,
                  moveHours: plannedSplit.moveHours,
                  description:
                    entries.find((entry) => entry.id === plannedSplit.entryId)
                      ?.description ?? null,
                  startedAt:
                    entries.find((entry) => entry.id === plannedSplit.entryId)
                      ?.startedAt ?? "",
                  endedAt:
                    entries.find((entry) => entry.id === plannedSplit.entryId)
                      ?.endedAt ?? "",
                  moveTargetStartedAt: plannedSplitTargetStartedAt,
                }
              : null
          }
          saving={saving}
          formatDateTime={(iso) => formatEntryTime(iso, locale)}
          formatPeriod={formatPeriodLabel}
          formatSkippedSummary={formatSkippedSummary}
          formatIsoDate={formatIsoDate}
          onConfirm={() => void confirmMove()}
          onCancel={cancelMovePreview}
        />
      ) : null}

      <div className="flex items-center justify-end gap-2 pt-2">
        <label className={`flex items-center gap-2 ${metaTextClass}`}>
          <span>{t("tracker.showEntries")}</span>
          <select
            aria-label={t("tracker.showEntries")}
            value={entryLimit}
            onChange={(event) =>
              handleLimitChange(Number(event.target.value) as TrackerEntryLimit)
            }
            className={`${selectClass} px-2 py-1.5`}
          >
            {TRACKER_ENTRY_LIMITS.map((limit) => (
              <option key={limit} value={limit}>
                {limit}
              </option>
            ))}
          </select>
        </label>
      </div>

      {editing && isMobile && (
        <ResponsiveOverlay
          ariaLabel={t("tracker.editEntry")}
          onClose={() => setEditing(null)}
        >
          <TrackerEntryEditForm
            form={editForm}
            durationMinutes={durationFromEditForm(editForm)}
            projectGroups={projectGroups}
            saving={saving}
            formatDurationMinutes={formatDurationMinutes}
            onChange={setEditForm}
            onSubmit={saveEdit}
            onCancel={() => setEditing(null)}
          />
        </ResponsiveOverlay>
      )}

    </PageMain>
  );
}
