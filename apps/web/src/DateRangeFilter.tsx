import {
  currentMonthRange,
  isLastMonthRange,
  isThisMonthRange,
  lastMonthRange,
  shiftMonthRange,
  type DateRange,
} from "./date-range.js";
import {
  fieldLabelClass,
  inputClass,
  inputClassMobile,
  secondaryButtonClass,
} from "./layout/ui-classes.js";
import { useIsMobile } from "./layout/use-is-mobile.js";
import { useTranslation } from "react-i18next";

type DateRangeFilterProps = {
  from: string;
  to: string;
  onChange: (range: DateRange) => void;
  periodLabel?: string;
  /** When set, ‹ › use this instead of calendar-month stepping. */
  shiftRange?: (range: DateRange, delta: number) => DateRange;
  /** Aria labels for ‹ › — default month; period when stepping a Billing Cycle. */
  stepLabel?: "month" | "period";
  /** When set with lastRange, this/last quick controls use these instead of calendar months. */
  thisRange?: () => DateRange;
  lastRange?: () => DateRange;
  /** Read-only summary; date pickers stay behind Change period when not editing. */
  periodSummary?: string;
  editingPeriod?: boolean;
  onEditPeriod?: () => void;
};

const quickButtonShared = "rounded-md border border-secondary-border text-sm";
const quickButtonInactive = `${quickButtonShared} bg-secondary text-secondary-content hover:bg-secondary-hover`;
const quickButtonActive = `${quickButtonShared} bg-surface-active font-medium text-content`;
const navButtonBase = `${quickButtonShared} bg-secondary text-secondary-content hover:bg-secondary-hover`;

export function DateRangeFilter({
  from,
  to,
  onChange,
  periodLabel,
  shiftRange = shiftMonthRange,
  stepLabel = "month",
  thisRange,
  lastRange,
  periodSummary,
  editingPeriod = true,
  onEditPeriod,
}: DateRangeFilterProps) {
  const { t } = useTranslation();
  const range = { from, to };
  const isMobile = useIsMobile();
  const periodQuickControls =
    thisRange !== undefined && lastRange !== undefined;
  const usePeriodNavLabels =
    stepLabel === "period" ||
    periodQuickControls ||
    shiftRange !== shiftMonthRange;
  const resolvedThis = thisRange?.() ?? currentMonthRange();
  const resolvedLast = lastRange?.() ?? lastMonthRange();
  const thisActive = periodQuickControls
    ? range.from === resolvedThis.from && range.to === resolvedThis.to
    : isThisMonthRange(range);
  const lastActive = periodQuickControls
    ? range.from === resolvedLast.from && range.to === resolvedLast.to
    : isLastMonthRange(range);
  const previousLabel = usePeriodNavLabels
    ? t("dateRange.previousPeriod")
    : t("dateRange.previousMonth");
  const nextLabel = usePeriodNavLabels
    ? t("dateRange.nextPeriod")
    : t("dateRange.nextMonth");
  const lastLabel = periodQuickControls
    ? t("dateRange.lastPeriod")
    : t("dateRange.lastMonth");
  const thisLabel = periodQuickControls
    ? t("dateRange.thisPeriod")
    : t("dateRange.thisMonth");
  const showPickers = editingPeriod || periodSummary === undefined;
  const quickButtonClass = (active: boolean) =>
    isMobile
      ? `min-h-11 px-3 ${active ? quickButtonActive : quickButtonInactive}`
      : `px-2 py-1 ${active ? quickButtonActive : quickButtonInactive}`;
  const navButtonClass = isMobile
    ? `min-h-11 min-w-11 ${navButtonBase} px-3 text-sm`
    : `${navButtonBase} px-2 py-1 text-sm`;
  const dateInputClass = isMobile ? inputClassMobile : inputClass;
  const changePeriodClass = isMobile
    ? `min-h-11 ${secondaryButtonClass}`
    : secondaryButtonClass;

  return (
    <div className="flex flex-col gap-2">
      {periodLabel ? (
        <span className={fieldLabelClass}>{periodLabel}</span>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
        <button
          type="button"
          aria-label={previousLabel}
          className={navButtonClass}
          onClick={() => onChange(shiftRange(range, -1))}
        >
          ‹
        </button>
        <button
          type="button"
          className={quickButtonClass(lastActive)}
          aria-pressed={lastActive}
          onClick={() => onChange(lastRange ? lastRange() : lastMonthRange())}
        >
          {lastLabel}
        </button>
        <button
          type="button"
          className={quickButtonClass(thisActive)}
          aria-pressed={thisActive}
          onClick={() => onChange(thisRange ? thisRange() : currentMonthRange())}
        >
          {thisLabel}
        </button>
        <button
          type="button"
          aria-label={nextLabel}
          className={navButtonClass}
          onClick={() => onChange(shiftRange(range, 1))}
        >
          ›
        </button>
      </div>
      {periodSummary !== undefined && !showPickers ? (
        <div
          className={`flex flex-wrap items-center gap-3 ${isMobile ? "flex-col items-stretch" : ""}`}
        >
          <p
            className="font-numeric text-sm text-content"
            data-testid="billing-period-summary"
          >
            {periodSummary}
          </p>
          {onEditPeriod ? (
            <button
              type="button"
              className={changePeriodClass}
              onClick={onEditPeriod}
            >
              {t("dateRange.changePeriod")}
            </button>
          ) : null}
        </div>
      ) : null}
      {showPickers ? (
        <div className={`flex gap-4 ${isMobile ? "flex-col" : "flex-wrap"}`}>
          <label className={`flex min-w-0 flex-1 flex-col gap-1 text-sm text-muted`}>
            {t("dateRange.from")}
            <input
              type="date"
              value={from}
              onChange={(e) => onChange({ from: e.target.value, to })}
              className={dateInputClass}
            />
          </label>
          <label className={`flex min-w-0 flex-1 flex-col gap-1 text-sm text-muted`}>
            {t("dateRange.to")}
            <input
              type="date"
              value={to}
              onChange={(e) => onChange({ from, to: e.target.value })}
              className={dateInputClass}
            />
          </label>
        </div>
      ) : null}
    </div>
  );
}
