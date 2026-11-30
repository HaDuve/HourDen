import {
  defaultSplitAt,
  isValidSplitAt,
  type TimeEntry,
} from "@hourden/domain";
import { useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  bodyTextClass,
  fieldLabelClass,
  inputClass,
  metaTextClass,
  pageSubtitleClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "../layout/ui-classes.js";
import { ResponsiveOverlay } from "../layout/ResponsiveOverlay.js";
import { localDatetimeValue } from "./localDatetimeValue.js";

type SplitEntryDialogProps = {
  entry: TimeEntry;
  onClose: () => void;
  onConfirm: (splitAt: string) => Promise<void>;
};

export function SplitEntryDialog({
  entry,
  onClose,
  onConfirm,
}: SplitEntryDialogProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const inputId = useId();
  const endedAt = entry.endedAt!;
  const [draft, setDraft] = useState(() =>
    localDatetimeValue(new Date(defaultSplitAt(entry.startedAt, endedAt))),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const submittingRef = useRef(false);

  const min = localDatetimeValue(new Date(entry.startedAt));
  const max = localDatetimeValue(new Date(endedAt));

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submittingRef.current) return;

    const splitAt = new Date(draft).toISOString();
    if (!isValidSplitAt(entry.startedAt, endedAt, splitAt)) {
      setError(t("tracker.splitInvalid"));
      return;
    }

    submittingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await onConfirm(splitAt);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("tracker.splitFailed"));
    } finally {
      submittingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <ResponsiveOverlay
      ariaLabel={t("tracker.splitEntry")}
      labelledBy={titleId}
      onClose={onClose}
      onBackdropClick={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <h2 id={titleId} className="text-lg font-semibold text-content">
            {t("tracker.splitEntry")}
          </h2>
          <p className={`mt-1 ${pageSubtitleClass}`}>{t("tracker.splitHint")}</p>
        </div>

        <div>
          <label htmlFor={inputId} className={fieldLabelClass}>
            {t("tracker.splitAt")}
          </label>
          <input
            id={inputId}
            type="datetime-local"
            value={draft}
            min={min}
            max={max}
            onChange={(event) => {
              setDraft(event.target.value);
              setError(null);
            }}
            disabled={saving}
            className={`mt-1 w-full ${inputClass}`}
          />
          <p className={`mt-1 ${metaTextClass}`}>
            {t("tracker.splitBounds", {
              start: localDatetimeValue(new Date(entry.startedAt)),
              end: localDatetimeValue(new Date(endedAt)),
            })}
          </p>
        </div>

        {error ? (
          <p className={`${bodyTextClass} text-danger`} role="alert">
            {error}
          </p>
        ) : null}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className={secondaryButtonClass}
          >
            {t("common.cancel")}
          </button>
          <button type="submit" disabled={saving} className={primaryButtonClass}>
            {saving ? t("tracker.splitting") : t("tracker.split")}
          </button>
        </div>
      </form>
    </ResponsiveOverlay>
  );
}
