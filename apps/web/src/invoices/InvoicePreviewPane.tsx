import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { InvoicePdfToolbar } from "../layout/InvoicePdfToolbar.js";
import {
  emptyStateClass,
  infoPanelClass,
  secondaryButtonClass,
} from "../layout/ui-classes.js";
import { overflowTrackerHref } from "../tracker/overflowTrackerHref.js";
import { BlockerLink } from "./BlockerLink.js";
import type { InvoiceAlert } from "./invoice-alert.js";
import {
  invoiceBlockerHref,
  invoiceBlockerMessageKey,
} from "./invoice-blocker-link.js";
import { isQuietInvoiceConflictMessage } from "./invoice-preview-quiet.js";

export type OverCapWarning = {
  overCapByHours: number;
  trackedHours: number;
  monthlyHourCap: number;
  clientId: string;
  from: string;
  to: string;
};

type InvoicePreviewPaneProps = {
  previewing: boolean;
  previewUrl: string | null;
  previewAlert: InvoiceAlert | null;
  overCapWarning?: OverCapWarning | null;
  previewIframeSrc: (blobUrl: string) => string;
  buttonClass: string;
  onDownload: () => void;
  onFullscreen: () => void;
  onRetry?: () => void;
};

function InvoicePreviewQuietMessage({
  alert,
  onRetry,
}: {
  alert: InvoiceAlert;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();

  if (alert.kind === "blocker") {
    const href = invoiceBlockerHref(alert.code, { clientId: alert.clientId });
    const linkClassName = "font-medium underline hover:text-content";

    return (
      <p className={`${emptyStateClass} py-6`}>
        <Trans
          i18nKey={invoiceBlockerMessageKey(alert.code)}
          components={{
            actionLink: <BlockerLink to={href} className={linkClassName} />,
          }}
        />
      </p>
    );
  }

  if (isQuietInvoiceConflictMessage(alert.message)) {
    return (
      <p className={`${infoPanelClass} text-center`}>{alert.message}</p>
    );
  }

  return (
    <div className={`${emptyStateClass} space-y-3 py-6`}>
      <p>{alert.message}</p>
      {alert.canRetry && onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className={secondaryButtonClass}
        >
          {t("invoices.previewRetry")}
        </button>
      ) : null}
    </div>
  );
}

export function InvoicePreviewPane({
  previewing,
  previewUrl,
  previewAlert,
  overCapWarning = null,
  previewIframeSrc,
  buttonClass,
  onDownload,
  onFullscreen,
  onRetry,
}: InvoicePreviewPaneProps) {
  const { t } = useTranslation();

  const showPreviewChrome = Boolean(previewUrl) || (previewing && !previewAlert);

  return (
    <section
      role="region"
      aria-label={t("invoices.invoicePreview")}
      className="mb-8 space-y-3"
    >
      {overCapWarning ? (
        <p className={infoPanelClass} role="status">
          {t("invoices.overCapWarning", {
            over: overCapWarning.overCapByHours,
            tracked: overCapWarning.trackedHours,
            cap: overCapWarning.monthlyHourCap,
          })}{" "}
          <Link
            to={overflowTrackerHref({
              clientId: overCapWarning.clientId,
              from: overCapWarning.from,
              to: overCapWarning.to,
              overCapByHours: overCapWarning.overCapByHours,
            })}
            className="font-medium underline underline-offset-2 hover:text-content"
          >
            {t("invoices.selectOverflow")}
          </Link>
        </p>
      ) : null}

      {previewAlert ? (
        <InvoicePreviewQuietMessage alert={previewAlert} onRetry={onRetry} />
      ) : null}

      {showPreviewChrome ? (
        <div className="space-y-3">
          {previewUrl ? (
            <InvoicePdfToolbar
              buttonClass={buttonClass}
              fullscreenAriaLabel={t("invoices.fullscreenPreview")}
              downloadAriaLabel={t("invoices.downloadPreviewPdf")}
              onFullscreen={onFullscreen}
              onDownload={onDownload}
            />
          ) : (
            <div
              aria-hidden
              className="flex h-9 justify-end gap-2"
              data-testid="invoice-preview-toolbar-spacer"
            />
          )}
          {previewUrl ? (
            <iframe
              title={t("invoices.invoicePreview")}
              src={previewIframeSrc(previewUrl)}
              className="h-[70vh] w-full rounded-md border border-divider"
            />
          ) : (
            <div
              role="status"
              aria-label={t("invoices.previewing")}
              data-testid="invoice-preview-skeleton"
              className="flex h-[70vh] w-full items-center justify-center rounded-md border border-divider bg-surface"
            >
              <span className={`${emptyStateClass} border-0 bg-transparent py-0`}>
                {t("invoices.previewing")}
              </span>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
