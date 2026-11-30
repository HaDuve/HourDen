import type { DescriptionSuggestion, TimeEntry, UpdateTimeEntryInput } from "@hourden/domain";
import Calendar from "lucide-react/icons/calendar";
import { useTranslation } from "react-i18next";
import { useId, useState } from "react";
import { DescriptionAutocomplete } from "../DescriptionAutocomplete.js";
import {
  inputClass,
  liveCounterClass,
  metaTextClass,
  mutedOutlineButtonClass,
  numericValueClass,
  selectClass,
} from "../layout/ui-classes.js";
import type { ProjectClientGroup } from "./groupProjectsByClient.js";
import { ProjectColorSwatch } from "./ProjectColorSwatch.js";
import { SplitEntryDialog } from "./SplitEntryDialog.js";
import {
  localDateAndTimeToIso,
  localDateValue,
  localTimeValue,
  shiftInstantByLocalDateDelta,
} from "./localDatetimeValue.js";

type EditableField = "description" | "project" | "start" | "end" | "date";

type TrackerEntryRowProps = {
  entry: TimeEntry;
  projectName: string | null;
  projectColor?: string | null;
  projectGroups: ProjectClientGroup[];
  isMobile: boolean;
  formatDurationMinutes: (minutes: number) => string;
  formatCurrency: (amount: number) => string;
  formatDateTime: (iso: string) => string;
  formatMovedFromDate?: (iso: string) => string;
  /** Live Counter digits when this row is the Running Timer. */
  liveDuration?: string | null;
  /** Brief Day Ribbon selection highlight. */
  highlighted?: boolean;
  /** Paired hover with the Day Ribbon block (quieter than click highlight). */
  hovered?: boolean;
  onHoverChange?: (entryId: string | null) => void;
  selected?: boolean;
  onSelectedChange?: (selected: boolean) => void;
  /** Planned auto-split for Select overflow (display only until Move). */
  plannedSplit?: { splitAt: string; moveHours: number } | null;
  /** Split entry row action — only in Tracker organize mode. */
  allowSplit?: boolean;
  saving: boolean;
  onPatch: (patch: UpdateTimeEntryInput) => Promise<void>;
  onSplit: (splitAt: string) => Promise<void>;
  onDelete: () => void;
  onMoveBack?: () => void;
  onMobileEdit: () => void;
};

const CALENDAR_ICON_SIZE = 14;
const CALENDAR_ICON_STROKE = 1.75;

function ProjectLabel({
  name,
  color,
}: {
  name: string;
  color: string | null;
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <ProjectColorSwatch color={color} />
      <span>{name}</span>
    </span>
  );
}

export function TrackerEntryRow({
  entry,
  projectName,
  projectColor = null,
  projectGroups,
  isMobile,
  formatDurationMinutes,
  formatCurrency,
  formatDateTime,
  formatMovedFromDate,
  liveDuration = null,
  highlighted = false,
  hovered = false,
  onHoverChange,
  selected = false,
  onSelectedChange,
  plannedSplit = null,
  allowSplit = false,
  saving,
  onPatch,
  onSplit,
  onDelete,
  onMoveBack,
  onMobileEdit,
}: TrackerEntryRowProps) {
  const { t } = useTranslation();
  const frozen = entry.locked || entry.isRunning;
  const selectable = !entry.isRunning && !entry.invoiced && Boolean(onSelectedChange);
  const durationDisplay = entry.isRunning && liveDuration
    ? liveDuration
    : formatDurationMinutes(entry.durationMinutes);
  const durationClass = entry.isRunning
    ? `${liveCounterClass} text-sm`
    : `${numericValueClass} text-sm`;
  const editable = !frozen && !isMobile;
  const lockedReadOnlyHelp = entry.locked
    ? t("tracker.invoicedReadOnlyHelp")
    : undefined;
  const splitDisabledReason = entry.invoiced
    ? t("tracker.splitDisabledInvoiced")
    : undefined;
  const splitDisabledReasonId = useId();

  const [activeField, setActiveField] = useState<EditableField | null>(null);
  const [splitOpen, setSplitOpen] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState(entry.description ?? "");
  const [projectDraft, setProjectDraft] = useState(entry.projectId ?? "");
  const [startTimeDraft, setStartTimeDraft] = useState(
    localTimeValue(new Date(entry.startedAt)),
  );
  const [endTimeDraft, setEndTimeDraft] = useState(
    entry.endedAt ? localTimeValue(new Date(entry.endedAt)) : "",
  );
  const [dateDraft, setDateDraft] = useState(
    localDateValue(new Date(entry.startedAt)),
  );

  const saveDescription = async () => {
    setActiveField(null);
    const trimmed = descriptionDraft.trim();
    if (trimmed === (entry.description ?? "").trim()) {
      return;
    }
    try {
      await onPatch({ description: trimmed });
    } catch {
      setDescriptionDraft(entry.description ?? "");
    }
  };

  const applyDescriptionSuggestion = async (suggestion: DescriptionSuggestion) => {
    setDescriptionDraft(suggestion.description);
    setProjectDraft(suggestion.projectId ?? "");
    setActiveField(null);
    try {
      await onPatch({
        description: suggestion.description,
        projectId: suggestion.projectId,
      });
    } catch {
      setDescriptionDraft(entry.description ?? "");
      setProjectDraft(entry.projectId ?? "");
    }
  };

  const saveProject = async (nextProjectId: string) => {
    setActiveField(null);
    const normalized = nextProjectId || null;
    if (normalized === entry.projectId) {
      return;
    }
    try {
      await onPatch({ projectId: normalized });
    } catch {
      setProjectDraft(entry.projectId ?? "");
    }
  };

  const saveStart = async () => {
    setActiveField(null);
    const originalTime = localTimeValue(new Date(entry.startedAt));
    if (startTimeDraft === originalTime) {
      return;
    }
    const dateYmd = localDateValue(new Date(entry.startedAt));
    try {
      await onPatch({
        startedAt: localDateAndTimeToIso(dateYmd, startTimeDraft),
      });
    } catch {
      setStartTimeDraft(originalTime);
    }
  };

  const saveEnd = async () => {
    setActiveField(null);
    if (!endTimeDraft || !entry.endedAt) {
      return;
    }
    const originalTime = localTimeValue(new Date(entry.endedAt));
    if (endTimeDraft === originalTime) {
      return;
    }
    const dateYmd = localDateValue(new Date(entry.endedAt));
    try {
      await onPatch({
        endedAt: localDateAndTimeToIso(dateYmd, endTimeDraft),
      });
    } catch {
      setEndTimeDraft(originalTime);
    }
  };

  const saveDate = async () => {
    setActiveField(null);
    const originalDate = localDateValue(new Date(entry.startedAt));
    if (dateDraft === originalDate) {
      return;
    }
    const patch: UpdateTimeEntryInput = {
      startedAt: shiftInstantByLocalDateDelta(
        entry.startedAt,
        originalDate,
        dateDraft,
      ),
    };
    if (entry.endedAt) {
      patch.endedAt = shiftInstantByLocalDateDelta(
        entry.endedAt,
        originalDate,
        dateDraft,
      );
    }
    try {
      await onPatch(patch);
    } catch {
      setDateDraft(originalDate);
    }
  };

  const descriptionDisplay =
    entry.description?.trim() || (
      <span className="text-muted italic">{t("tracker.noDescription")}</span>
    );

  const rowSummaryLabel = [
    entry.description?.trim() || t("tracker.noDescription"),
    projectName ?? t("tracker.noProject"),
    formatDateTime(entry.startedAt),
    entry.endedAt ? formatDateTime(entry.endedAt) : "",
  ]
    .filter(Boolean)
    .join(", ");

  const projectLabel = (
    <ProjectLabel
      name={projectName ?? t("tracker.noProject")}
      color={projectColor}
    />
  );

  return (
    <li
      data-entry-id={entry.id}
      data-highlighted={highlighted ? "true" : undefined}
      data-hovered={hovered ? "true" : undefined}
      onPointerEnter={() => onHoverChange?.(entry.id)}
      onPointerLeave={() => onHoverChange?.(null)}
      className={`group flex items-start justify-between gap-3 px-4 py-4 transition-colors${
        entry.isRunning ? " bg-accent-muted" : ""
      }${
        highlighted
          ? " bg-surface-hover ring-1 ring-inset ring-focus"
          : hovered
            ? " ring-1 ring-inset ring-secondary-border"
            : ""
      }`}
    >
      {selectable ? (
        <div className="pt-1">
          <input
            type="checkbox"
            checked={selected}
            onChange={(event) => onSelectedChange?.(event.target.checked)}
            aria-label={t("tracker.selectEntry")}
            className="size-4 accent-accent"
          />
        </div>
      ) : null}
      <div className="min-w-0 flex-1" title={lockedReadOnlyHelp}>
        {isMobile && !frozen ? (
          <button
            type="button"
            onClick={onMobileEdit}
            className="w-full text-left"
          >
            <p className="font-medium text-content">{descriptionDisplay}</p>
            <p className={`mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 ${metaTextClass}`}>
              {projectLabel}
              <span aria-hidden="true">·</span>
              <span>
                {formatDateTime(entry.startedAt)}
                {entry.endedAt && ` – ${formatDateTime(entry.endedAt)}`}
              </span>
            </p>
          </button>
        ) : (
          <>
            {editable && activeField === "description" ? (
              <DescriptionAutocomplete
                label={t("tracker.description")}
                hideLabel
                value={descriptionDraft}
                onChange={setDescriptionDraft}
                onSuggestionSelect={(suggestion) => {
                  void applyDescriptionSuggestion(suggestion);
                }}
                onBlur={() => {
                  void saveDescription();
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                  if (event.key === "Escape") {
                    setDescriptionDraft(entry.description ?? "");
                    setActiveField(null);
                  }
                }}
                autoFocus
                inputClassName={inputClass}
              />
            ) : (
              <p className="font-medium text-content">
                {editable ? (
                  <button
                    type="button"
                    onClick={() => {
                      setDescriptionDraft(entry.description ?? "");
                      setActiveField("description");
                    }}
                    className="text-left hover:underline"
                  >
                    {descriptionDisplay}
                  </button>
                ) : (
                  descriptionDisplay
                )}
              </p>
            )}

            <div className={`mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 ${metaTextClass}`}>
              {editable && activeField === "project" ? (
                <select
                  aria-label={t("tracker.projectOptional")}
                  value={projectDraft}
                  onChange={(event) => {
                    const value = event.target.value;
                    setProjectDraft(value);
                    void saveProject(value);
                  }}
                  onBlur={() => setActiveField(null)}
                  autoFocus
                  className={selectClass}
                >
                  <option value="">{t("tracker.noProject")}</option>
                  {projectGroups.map((group) => (
                    <optgroup key={group.clientId} label={group.clientName}>
                      {group.projects.map((project) => (
                        <option key={project.id} value={project.id}>
                          {project.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              ) : editable ? (
                <button
                  type="button"
                  onClick={() => {
                    setProjectDraft(entry.projectId ?? "");
                    setActiveField("project");
                  }}
                  className="inline-flex items-center hover:underline"
                >
                  {projectLabel}
                </button>
              ) : (
                projectLabel
              )}

              <span aria-hidden="true">·</span>

              {editable && activeField === "start" ? (
                <input
                  aria-label={t("tracker.start")}
                  type="time"
                  value={startTimeDraft}
                  onChange={(event) => setStartTimeDraft(event.target.value)}
                  onBlur={() => void saveStart()}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.currentTarget.blur();
                    }
                    if (event.key === "Escape") {
                      setStartTimeDraft(localTimeValue(new Date(entry.startedAt)));
                      setActiveField(null);
                    }
                  }}
                  autoFocus
                  className={inputClass}
                />
              ) : editable ? (
                <button
                  type="button"
                  aria-label={`${t("tracker.start")}: ${formatDateTime(entry.startedAt)}`}
                  onClick={() => {
                    setStartTimeDraft(localTimeValue(new Date(entry.startedAt)));
                    setActiveField("start");
                  }}
                  className="hover:underline"
                >
                  {formatDateTime(entry.startedAt)}
                </button>
              ) : (
                <span>{formatDateTime(entry.startedAt)}</span>
              )}

              {entry.endedAt && (
                <>
                  <span aria-hidden="true">–</span>
                  {editable && activeField === "end" ? (
                    <input
                      aria-label={t("tracker.end")}
                      type="time"
                      value={endTimeDraft}
                      onChange={(event) => setEndTimeDraft(event.target.value)}
                      onBlur={() => void saveEnd()}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.currentTarget.blur();
                        }
                        if (event.key === "Escape") {
                          setEndTimeDraft(localTimeValue(new Date(entry.endedAt!)));
                          setActiveField(null);
                        }
                      }}
                      autoFocus
                      className={inputClass}
                    />
                  ) : editable ? (
                    <button
                      type="button"
                      aria-label={`${t("tracker.end")}: ${formatDateTime(entry.endedAt)}`}
                      onClick={() => {
                        setEndTimeDraft(localTimeValue(new Date(entry.endedAt!)));
                        setActiveField("end");
                      }}
                      className="hover:underline"
                    >
                      {formatDateTime(entry.endedAt)}
                    </button>
                  ) : (
                    <span>{formatDateTime(entry.endedAt)}</span>
                  )}
                </>
              )}

              {editable && activeField === "date" ? (
                <input
                  aria-label={t("tracker.date")}
                  type="date"
                  value={dateDraft}
                  onChange={(event) => setDateDraft(event.target.value)}
                  onBlur={() => void saveDate()}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.currentTarget.blur();
                    }
                    if (event.key === "Escape") {
                      setDateDraft(localDateValue(new Date(entry.startedAt)));
                      setActiveField(null);
                    }
                  }}
                  autoFocus
                  className={inputClass}
                />
              ) : editable ? (
                <button
                  type="button"
                  aria-label={t("tracker.changeDate")}
                  onClick={() => {
                    setDateDraft(localDateValue(new Date(entry.startedAt)));
                    setActiveField("date");
                  }}
                  className="inline-flex items-center text-muted hover:text-content"
                >
                  <Calendar
                    size={CALENDAR_ICON_SIZE}
                    strokeWidth={CALENDAR_ICON_STROKE}
                    aria-hidden="true"
                  />
                </button>
              ) : null}
            </div>
          </>
        )}

        {!entry.billableComplete && !entry.isRunning && (
          <p className={`mt-1 ${metaTextClass}`}>{t("tracker.incomplete")}</p>
        )}
        {entry.originalStartedAt && formatMovedFromDate ? (
          <p className={`mt-1 ${metaTextClass}`}>
            {t("tracker.movedFrom", {
              date: formatMovedFromDate(entry.originalStartedAt),
            })}
          </p>
        ) : null}
        {plannedSplit ? (
          <p
            className={`mt-1 border-t border-dashed border-divider pt-1 ${metaTextClass}`}
            role="status"
          >
            {t("tracker.willSplitAt", {
              time: formatDateTime(plannedSplit.splitAt),
              hours: plannedSplit.moveHours,
            })}
          </p>
        ) : null}
      </div>

      <div className="flex shrink-0 items-start gap-2">
        <div className="text-right">
          <p
            aria-label={`${t("tracker.duration")}: ${durationDisplay}`}
            className={durationClass}
          >
            {durationDisplay}
            {entry.amount !== null && (
              <span className={`ml-2 ${numericValueClass} text-sm`}>
                {formatCurrency(entry.amount)}
              </span>
            )}
          </p>
          {entry.isRunning && (
            <span className={`block ${metaTextClass}`}>{t("tracker.running")}</span>
          )}
        </div>
        {entry.locked ? (
          <button
            type="button"
            disabled
            aria-label={t("tracker.invoiced")}
            title={lockedReadOnlyHelp}
            className={`${mutedOutlineButtonClass} px-3 py-1.5 text-sm`}
          >
            {t("tracker.invoiced")}
          </button>
        ) : !entry.isRunning ? (
          <div className="flex flex-col items-end gap-1">
            {entry.originalStartedAt && onMoveBack && !entry.invoiced ? (
              <button
                type="button"
                onClick={onMoveBack}
                disabled={saving}
                aria-label={t("tracker.moveBack")}
                className={
                  isMobile
                    ? "rounded-md px-2 py-1.5 text-sm text-muted hover:bg-surface-hover hover:text-content"
                    : "rounded-md px-2 py-1.5 text-sm text-muted opacity-0 hover:bg-surface-hover hover:text-content focus:opacity-100 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
                }
              >
                {t("tracker.moveBack")}
              </button>
            ) : null}
            {allowSplit ? (
              <>
                <button
                  type="button"
                  onClick={() => setSplitOpen(true)}
                  disabled={saving || Boolean(splitDisabledReason)}
                  aria-label={t("tracker.splitEntry")}
                  aria-describedby={
                    splitDisabledReason ? splitDisabledReasonId : undefined
                  }
                  title={splitDisabledReason}
                  className={
                    isMobile
                      ? "rounded-md px-2 py-1.5 text-sm text-muted hover:bg-surface-hover hover:text-content disabled:cursor-not-allowed disabled:opacity-50"
                      : "rounded-md px-2 py-1.5 text-sm text-muted opacity-0 hover:bg-surface-hover hover:text-content focus:opacity-100 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 disabled:cursor-not-allowed disabled:opacity-50"
                  }
                >
                  {isMobile ? t("tracker.split") : t("tracker.splitEntry")}
                </button>
                {splitDisabledReason ? (
                  <span id={splitDisabledReasonId} className="sr-only">
                    {splitDisabledReason}
                  </span>
                ) : null}
              </>
            ) : null}
            <button
              type="button"
              onClick={onDelete}
              disabled={saving}
              aria-label={t("common.delete")}
              className={
                isMobile
                  ? "rounded-md px-2 py-1.5 text-sm text-muted hover:bg-surface-hover hover:text-danger"
                  : "rounded-md px-2 py-1.5 text-sm text-muted opacity-0 hover:bg-surface-hover hover:text-danger focus:opacity-100 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
              }
            >
              {isMobile ? "…" : t("common.delete")}
            </button>
          </div>
        ) : null}
      </div>

      <span className="sr-only">{rowSummaryLabel}</span>

      {splitOpen && entry.endedAt ? (
        <SplitEntryDialog
          entry={entry}
          onClose={() => setSplitOpen(false)}
          onConfirm={onSplit}
        />
      ) : null}
    </li>
  );
}
