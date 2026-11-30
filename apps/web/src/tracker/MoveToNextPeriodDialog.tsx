import type { SkippedInvoice } from "@hourden/domain";
import { useTranslation } from "react-i18next";
import { ResponsiveOverlay } from "../layout/ResponsiveOverlay.js";
import {
  metaTextClass,
  mutedOutlineButtonClass,
  primaryButtonClass,
} from "../layout/ui-classes.js";

export type PlannedMoveRow = {
  id: string;
  description: string | null;
  fromStartedAt: string;
  toStartedAt: string;
  targetPeriod: { from: string; to: string };
  skippedInvoices: SkippedInvoice[];
};

type MoveToNextPeriodDialogProps = {
  moves: PlannedMoveRow[];
  saving: boolean;
  formatDateTime: (iso: string) => string;
  formatPeriod: (period: { from: string; to: string }) => string;
  formatSkippedSummary: (skipped: SkippedInvoice[]) => string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

export function MoveToNextPeriodDialog({
  moves,
  saving,
  formatDateTime,
  formatPeriod,
  formatSkippedSummary,
  onConfirm,
  onCancel,
}: MoveToNextPeriodDialogProps) {
  const { t } = useTranslation();

  return (
    <ResponsiveOverlay
      ariaLabel={t("tracker.moveToNextPeriodTitle")}
      onClose={onCancel}
      onBackdropClick={onCancel}
    >
      <h2 className="text-lg font-semibold text-content">
        {t("tracker.moveToNextPeriodTitle")}
      </h2>
      <p className={`mt-1 ${metaTextClass}`}>
        {t("tracker.moveToNextPeriodHelp")}
      </p>

      <ul className="mt-4 max-h-64 space-y-3 overflow-y-auto">
        {moves.map((move) => {
          const skipped = formatSkippedSummary(move.skippedInvoices);
          return (
            <li key={move.id} className="border-b border-divider pb-3 last:border-0">
              <p className="font-medium text-content">
                {move.description?.trim() || t("tracker.noDescription")}
              </p>
              <p className={`mt-1 ${metaTextClass}`}>
                {formatDateTime(move.fromStartedAt)}
                {" → "}
                {formatDateTime(move.toStartedAt)}
              </p>
              <p className={`mt-1 ${metaTextClass}`}>
                {t("tracker.moveLandsIn", {
                  period: formatPeriod(move.targetPeriod),
                })}
                {skipped ? ` · ${skipped}` : ""}
              </p>
            </li>
          );
        })}
      </ul>

      <div className="mt-6 flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className={mutedOutlineButtonClass}
        >
          {t("common.cancel")}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={saving}
          className={primaryButtonClass}
        >
          {saving ? t("common.saving") : t("tracker.moveToNextPeriodConfirm")}
        </button>
      </div>
    </ResponsiveOverlay>
  );
}
