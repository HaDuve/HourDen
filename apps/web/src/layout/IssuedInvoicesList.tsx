import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  fillInvoiceEmailTemplate,
  invoiceEmailPlaceholderLiterals,
  invoiceEmailPlaceholderVars,
  resolveInvoiceEmailTemplates,
} from "../invoices/invoice-email-template.js";
import { buildMailtoHref } from "../invoices/open-mailto.js";
import { POST_ISSUE_PREPARE_EMAIL_BLINK_MS } from "../invoices/post-issue-email-handoff.js";
import { useLocaleFormat } from "../locale/use-locale-format.js";
import { InvoicePdfToolbar } from "./InvoicePdfToolbar.js";
import {
  destructiveButtonClass,
  fieldLabelClass,
  inputClass,
  listPanelClass,
  metaTextClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "./ui-classes.js";

export type IssuedInvoice = {
  id: string;
  clientId: string;
  recipient: string;
  invoiceNumber: string;
  periodStart: string;
  periodEnd: string;
  totalAmount: number;
  status: "issued" | "sent" | string;
};

export type ClientMailSettings = {
  recipientEmail: string | null;
  emailGreetingName: string | null;
  invoiceEmailSubject: string | null;
  invoiceEmailBody: string | null;
};

export type WorkspaceMailTemplate = {
  invoiceEmailSubject: string | null;
  invoiceEmailBody: string | null;
};

export type PostIssueEmailHandoff = {
  invoiceId: string;
  blinkPrepareEmail: boolean;
};

type Tab = "pdf" | "edit" | "email";

/** Post–Prepare Email confirmation: mail opened? → then sent? */
type EmailConfirmStep = null | "mailOpened" | "sent" | "mailFailed";

type ListRow =
  | { kind: "year"; year: string }
  | { kind: "month"; key: string; label: string }
  | { kind: "invoice"; inv: IssuedInvoice };

type IssuedInvoicesListProps = {
  invoices: IssuedInvoice[];
  downloadingId: string | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDownload: (invoice: IssuedInvoice) => void;
  onRefreshLines: (invoice: IssuedInvoice) => Promise<void>;
  onSaveNumber: (
    invoice: IssuedInvoice,
    invoiceNumber: string,
    numberingStrategy?: "sequential" | "from_last",
  ) => Promise<void>;
  onPrepareEmail: (invoice: IssuedInvoice) => Promise<void>;
  onMarkSent: (invoice: IssuedInvoice) => Promise<void>;
  onVoid: (invoice: IssuedInvoice) => Promise<void>;
  loadClientMail: (clientId: string) => Promise<ClientMailSettings>;
  loadWorkspaceTemplate: () => Promise<WorkspaceMailTemplate>;
  operatorName: string;
  formatBillingPeriod: (start: string, end: string) => string;
  formatAmount: (amount: number) => string;
  pdfUrl: (invoiceId: string) => string;
  postIssueEmailHandoff?: PostIssueEmailHandoff | null;
  onPostIssueEmailHandoffComplete?: () => void;
};

function buildGroupedRows(
  invoices: IssuedInvoice[],
  monthLabel: (monthIndex: number) => string,
): ListRow[] {
  const sorted = [...invoices].sort((a, b) =>
    b.periodEnd.localeCompare(a.periodEnd),
  );
  const rows: ListRow[] = [];
  let lastYear = "";
  let lastMonthKey = "";

  for (const inv of sorted) {
    const year = inv.periodEnd.slice(0, 4);
    const monthIdx = Number(inv.periodEnd.slice(5, 7)) - 1;
    const monthKey = inv.periodEnd.slice(0, 7);
    if (year !== lastYear) {
      rows.push({ kind: "year", year });
      lastYear = year;
      lastMonthKey = "";
    }
    if (monthKey !== lastMonthKey) {
      rows.push({
        kind: "month",
        key: monthKey,
        label: monthLabel(monthIdx),
      });
      lastMonthKey = monthKey;
    }
    rows.push({ kind: "invoice", inv });
  }
  return rows;
}

export function IssuedInvoicesList({
  invoices,
  downloadingId,
  selectedId,
  onSelect,
  onDownload,
  onRefreshLines,
  onSaveNumber,
  onPrepareEmail,
  onMarkSent,
  onVoid,
  loadClientMail,
  loadWorkspaceTemplate,
  operatorName,
  formatBillingPeriod,
  formatAmount,
  pdfUrl,
  postIssueEmailHandoff = null,
  onPostIssueEmailHandoffComplete,
}: IssuedInvoicesListProps) {
  const { t, i18n } = useTranslation();
  const { locale } = useLocaleFormat();
  const emailPanelRef = useRef<HTMLDivElement>(null);
  const prepareEmailBlinkTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const onPostIssueEmailHandoffCompleteRef = useRef(
    onPostIssueEmailHandoffComplete,
  );
  onPostIssueEmailHandoffCompleteRef.current = onPostIssueEmailHandoffComplete;
  const [tab, setTab] = useState<Tab>("pdf");
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [emailConfirmStep, setEmailConfirmStep] =
    useState<EmailConfirmStep>(null);
  const [voidConfirmOpen, setVoidConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draftCopied, setDraftCopied] = useState(false);
  const [editNumber, setEditNumber] = useState("");
  const [numberingStrategy, setNumberingStrategy] = useState<
    "sequential" | "from_last" | ""
  >("");
  const [mail, setMail] = useState<ClientMailSettings | null>(null);
  const [workspaceTemplate, setWorkspaceTemplate] =
    useState<WorkspaceMailTemplate | null>(null);
  const [prepareEmailBlinking, setPrepareEmailBlinking] = useState(false);
  const [handoffScrollPending, setHandoffScrollPending] = useState(false);

  const selected =
    invoices.find((inv) => inv.id === selectedId) ?? invoices[0] ?? null;

  const rows = useMemo(
    () =>
      buildGroupedRows(invoices, (monthIndex) =>
        new Intl.DateTimeFormat(i18n.language, { month: "long" }).format(
          new Date(Date.UTC(2020, monthIndex, 1)),
        ),
      ),
    [invoices, i18n.language],
  );

  useEffect(() => {
    if (!selected) return;
    setTab("pdf");
    setEditNumber(selected.invoiceNumber);
    setNumberingStrategy("");
    setEmailConfirmStep(null);
    setVoidConfirmOpen(false);
    setFullscreenOpen(false);
    setDraftCopied(false);
  }, [selected?.id]);

  useEffect(() => {
    if (!fullscreenOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setFullscreenOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreenOpen]);

  useEffect(() => {
    if (!selected || tab !== "email") return;
    let cancelled = false;
    void (async () => {
      try {
        const [clientMail, workspace] = await Promise.all([
          loadClientMail(selected.clientId),
          loadWorkspaceTemplate(),
        ]);
        if (!cancelled) {
          setMail(clientMail);
          setWorkspaceTemplate(workspace);
        }
      } catch {
        // Client may disappear during workspace reset / teardown; ignore.
        if (!cancelled) {
          setMail(null);
          setWorkspaceTemplate(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selected?.id, selected?.clientId, tab, loadClientMail, loadWorkspaceTemplate]);

  useEffect(() => {
    return () => {
      if (prepareEmailBlinkTimeoutRef.current) {
        clearTimeout(prepareEmailBlinkTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!postIssueEmailHandoff || !selected) return;
    if (postIssueEmailHandoff.invoiceId !== selected.id) return;

    setTab("email");
    setHandoffScrollPending(true);

    if (postIssueEmailHandoff.blinkPrepareEmail) {
      setPrepareEmailBlinking(true);
      if (prepareEmailBlinkTimeoutRef.current) {
        clearTimeout(prepareEmailBlinkTimeoutRef.current);
      }
      prepareEmailBlinkTimeoutRef.current = setTimeout(() => {
        setPrepareEmailBlinking(false);
        prepareEmailBlinkTimeoutRef.current = null;
      }, POST_ISSUE_PREPARE_EMAIL_BLINK_MS);
    }

    onPostIssueEmailHandoffCompleteRef.current?.();
  }, [postIssueEmailHandoff, selected?.id]);

  useLayoutEffect(() => {
    if (!handoffScrollPending || tab !== "email") return;
    emailPanelRef.current?.scrollIntoView?.({
      behavior: "smooth",
      block: "nearest",
    });
    setHandoffScrollPending(false);
  }, [handoffScrollPending, tab]);

  if (invoices.length === 0) {
    return null;
  }

  const issued = selected?.status === "issued";
  const sent = selected?.status === "sent";
  const { subjectTemplate, bodyTemplate } = resolveInvoiceEmailTemplates({
    clientSubject: mail?.invoiceEmailSubject,
    clientBody: mail?.invoiceEmailBody,
    workspaceSubject: workspaceTemplate?.invoiceEmailSubject,
    workspaceBody: workspaceTemplate?.invoiceEmailBody,
    defaultSubject: t(
      "clients.invoiceEmailSubjectDefault",
      invoiceEmailPlaceholderLiterals,
    ),
    defaultBody: t(
      "clients.invoiceEmailBodyDefault",
      invoiceEmailPlaceholderLiterals,
    ),
  });
  const previewVars = selected
    ? invoiceEmailPlaceholderVars({
        greetingName:
          mail?.emailGreetingName?.trim() || selected.recipient,
        invoiceNumber: selected.invoiceNumber,
        periodStart: selected.periodStart,
        periodEnd: selected.periodEnd,
        operatorName,
        locale,
      })
    : null;
  const subject = previewVars
    ? fillInvoiceEmailTemplate(subjectTemplate, previewVars)
    : subjectTemplate;
  const body = previewVars
    ? fillInvoiceEmailTemplate(bodyTemplate, previewVars)
    : bodyTemplate;
  const mailtoHref =
    mail?.recipientEmail?.trim()
      ? buildMailtoHref(mail.recipientEmail.trim(), subject, body)
      : null;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,18rem)_1fr]">
      <ul className={listPanelClass}>
        {rows.map((row) => {
          if (row.kind === "year") {
            return (
              <li
                key={`year-${row.year}`}
                className="border-t border-divider bg-surface-hover px-4 py-2 text-xs font-semibold uppercase tracking-wide text-muted first:border-t-0"
              >
                {row.year}
              </li>
            );
          }
          if (row.kind === "month") {
            return (
              <li
                key={`month-${row.key}`}
                className="px-4 pb-1 pt-3 text-xs font-medium text-muted"
              >
                {row.label}
              </li>
            );
          }
          const { inv } = row;
          return (
            <li key={inv.id}>
              <button
                type="button"
                className={`flex w-full flex-col gap-1 px-4 py-2.5 text-left hover:bg-surface-hover ${
                  selected?.id === inv.id ? "bg-surface-hover" : ""
                }`}
                onClick={() => {
                  onSelect(inv.id);
                  setTab("pdf");
                }}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="font-medium text-content">
                    {inv.invoiceNumber}
                  </span>
                  <StatusPill status={inv.status} />
                </span>
                <span className={metaTextClass}>{inv.recipient}</span>
              </button>
            </li>
          );
        })}
      </ul>

      {selected ? (
        <div className="rounded-lg border border-divider bg-surface p-4">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-lg font-semibold text-content">
                {selected.invoiceNumber}
              </h3>
              <p className={metaTextClass}>
                {selected.recipient} ·{" "}
                {formatBillingPeriod(selected.periodStart, selected.periodEnd)}{" "}
                · {formatAmount(selected.totalAmount)}
              </p>
            </div>
            <StatusPill status={selected.status} />
          </div>

          <div className="mb-4 flex gap-1 border-b border-divider">
            {(
              [
                ["pdf", t("invoices.pdfTab")],
                ["edit", t("invoices.editTab")],
                ["email", t("invoices.emailTab")],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`px-3 py-2 text-sm ${
                  tab === key
                    ? "border-b-2 border-content font-medium text-content"
                    : "text-muted hover:text-content"
                }`}
                onClick={() => setTab(key)}
              >
                {label}
                {key === "edit" && !issued
                  ? ` (${t("invoices.editLocked")})`
                  : ""}
              </button>
            ))}
          </div>

          {tab === "pdf" ? (
            <div className="space-y-3">
              <iframe
                title={t("invoices.readerTitle", {
                  number: selected.invoiceNumber,
                })}
                src={`${pdfUrl(selected.id)}#toolbar=0`}
                className="h-[28rem] w-full rounded-md border border-divider"
              />
              <InvoicePdfToolbar
                buttonClass={secondaryButtonClass}
                fullscreenAriaLabel={t("invoices.fullscreenReader")}
                downloadAriaLabel={t("invoices.downloadInvoice", {
                  number: selected.invoiceNumber,
                })}
                downloadDisabled={downloadingId === selected.id}
                downloading={downloadingId === selected.id}
                onFullscreen={() => setFullscreenOpen(true)}
                onDownload={() => onDownload(selected)}
              />
            </div>
          ) : null}

          {tab === "edit" ? (
            issued ? (
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void (async () => {
                    setBusy(true);
                    try {
                      await onSaveNumber(
                        selected,
                        editNumber.trim(),
                        numberingStrategy || undefined,
                      );
                    } finally {
                      setBusy(false);
                    }
                  })();
                }}
              >
                <p className={metaTextClass}>{t("invoices.editHint")}</p>
                <label className={`flex flex-col gap-1 ${fieldLabelClass}`}>
                  {t("invoices.invoiceNumber")}
                  <input
                    className={inputClass}
                    value={editNumber}
                    onChange={(e) => setEditNumber(e.target.value)}
                  />
                </label>
                {editNumber.trim() !== selected.invoiceNumber ? (
                  <fieldset className="space-y-2">
                    <legend className={fieldLabelClass}>
                      {t("invoices.chooseNumberingStrategy")}
                    </legend>
                    <label className="flex items-center gap-2 text-sm text-content">
                      <input
                        type="radio"
                        name="numberingStrategy"
                        checked={numberingStrategy === "sequential"}
                        onChange={() => setNumberingStrategy("sequential")}
                      />
                      {t("invoices.continueSuggestedSequence")}
                    </label>
                    <label className="flex items-center gap-2 text-sm text-content">
                      <input
                        type="radio"
                        name="numberingStrategy"
                        checked={numberingStrategy === "from_last"}
                        onChange={() => setNumberingStrategy("from_last")}
                      />
                      {t("invoices.continueFromThisNumber")}
                    </label>
                  </fieldset>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="submit"
                    className={primaryButtonClass}
                    disabled={
                      busy ||
                      (editNumber.trim() !== selected.invoiceNumber &&
                        !numberingStrategy)
                    }
                  >
                    {busy ? t("invoices.saving") : t("invoices.save")}
                  </button>
                  <button
                    type="button"
                    className={secondaryButtonClass}
                    disabled={busy}
                    onClick={() => {
                      void (async () => {
                        setBusy(true);
                        try {
                          await onRefreshLines(selected);
                        } finally {
                          setBusy(false);
                        }
                      })();
                    }}
                  >
                    {t("invoices.refreshLines")}
                  </button>
                </div>
              </form>
            ) : (
              <p className={metaTextClass}>{t("invoices.editFrozenHint")}</p>
            )
          ) : null}

          {tab === "email" ? (
            <div
              ref={emailPanelRef}
              data-testid="issued-invoice-email-panel"
              className="space-y-3"
            >
              {issued ? (
                <>
                  <p className={metaTextClass}>
                    {t("invoices.prepareEmailHint")}
                  </p>
                  <dl className="space-y-1 text-sm">
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted">
                        {t("invoices.recipientEmail")}
                      </dt>
                      <dd>{mail?.recipientEmail || "—"}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted">
                        {t("invoices.emailGreetingName")}
                      </dt>
                      <dd>{mail?.emailGreetingName || "—"}</dd>
                    </div>
                  </dl>
                  <pre className="whitespace-pre-wrap rounded-md border border-divider p-3 text-xs text-muted">
                    {subject}
                    {"\n\n"}
                    {body}
                  </pre>
                  {mailtoHref ? (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={secondaryButtonClass}
                        disabled={busy}
                        onClick={() => {
                          void (async () => {
                            const to = mail?.recipientEmail?.trim();
                            const draft = to
                              ? `To: ${to}\n\n${subject}\n\n${body}`
                              : `${subject}\n\n${body}`;
                            try {
                              await navigator.clipboard.writeText(draft);
                              setDraftCopied(true);
                            } catch {
                              setDraftCopied(false);
                            }
                          })();
                        }}
                      >
                        {draftCopied
                          ? t("invoices.copyEmailDraftDone")
                          : t("invoices.copyEmailDraft")}
                      </button>
                      <a
                        href={mailtoHref}
                        className={secondaryButtonClass}
                      >
                        {t("invoices.openMailApp")}
                      </a>
                    </div>
                  ) : null}
                  <button
                    type="button"
                    className={`${primaryButtonClass}${
                      prepareEmailBlinking ? " prepare-email-attention" : ""
                    }`}
                    disabled={busy || !mail?.recipientEmail}
                    onClick={() => {
                      void (async () => {
                        setBusy(true);
                        try {
                          await onPrepareEmail(selected);
                          setEmailConfirmStep("mailOpened");
                        } finally {
                          setBusy(false);
                        }
                      })();
                    }}
                  >
                    {t("invoices.prepareEmail")}
                  </button>
                  {!mail?.recipientEmail ? (
                    <p className={metaTextClass}>
                      {t("invoices.recipientEmailRequired")}
                    </p>
                  ) : null}
                </>
              ) : sent ? (
                <div className="space-y-3">
                  <p className={metaTextClass}>{t("invoices.voidHint")}</p>
                  <button
                    type="button"
                    className={destructiveButtonClass}
                    onClick={() => setVoidConfirmOpen(true)}
                  >
                    {t("invoices.voidAndReplace")}
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {emailConfirmStep === "mailOpened" ? (
            <div className="mt-4 rounded-md border border-divider bg-surface-hover p-4">
              <p className="font-medium text-content">
                {t("invoices.didMailOpenTitle")}
              </p>
              <p className={`mt-1 ${metaTextClass}`}>
                {t("invoices.didMailOpenBody")}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  className={primaryButtonClass}
                  disabled={busy}
                  onClick={() => setEmailConfirmStep("sent")}
                >
                  {t("invoices.didMailOpenYes")}
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={busy}
                  onClick={() => setEmailConfirmStep("mailFailed")}
                >
                  {t("invoices.didMailOpenNo")}
                </button>
              </div>
            </div>
          ) : null}

          {emailConfirmStep === "mailFailed" ? (
            <div className="mt-4 rounded-md border border-divider bg-surface-hover p-4">
              <p className={`mt-0 ${metaTextClass}`}>
                {t("invoices.mailDidNotOpenTip")}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  className={primaryButtonClass}
                  disabled={busy}
                  onClick={() => setEmailConfirmStep("sent")}
                >
                  {t("invoices.mailOpenedNowContinue")}
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={busy}
                  onClick={() => setEmailConfirmStep(null)}
                >
                  {t("invoices.mailDidNotOpenDismiss")}
                </button>
              </div>
            </div>
          ) : null}

          {emailConfirmStep === "sent" ? (
            <div className="mt-4 rounded-md border border-divider bg-surface-hover p-4">
              <p className="font-medium text-content">
                {t("invoices.didYouSendTitle")}
              </p>
              <p className={`mt-1 ${metaTextClass}`}>
                {t("invoices.didYouSendBody")}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  className={primaryButtonClass}
                  disabled={busy}
                  onClick={() => {
                    void (async () => {
                      setBusy(true);
                      try {
                        await onMarkSent(selected);
                        setEmailConfirmStep(null);
                      } finally {
                        setBusy(false);
                      }
                    })();
                  }}
                >
                  {t("invoices.didYouSendYes")}
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={busy}
                  onClick={() => setEmailConfirmStep(null)}
                >
                  {t("invoices.didYouSendNo")}
                </button>
              </div>
            </div>
          ) : null}

          {voidConfirmOpen ? (
            <div className="mt-4 rounded-md border border-destructive-border bg-destructive-muted p-4">
              <p className="font-medium text-danger">
                {t("invoices.voidConfirmTitle")}
              </p>
              <p className={`mt-1 ${metaTextClass}`}>
                {t("invoices.voidConfirmBody")}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  className={destructiveButtonClass}
                  disabled={busy}
                  onClick={() => {
                    void (async () => {
                      setBusy(true);
                      try {
                        await onVoid(selected);
                        setVoidConfirmOpen(false);
                      } finally {
                        setBusy(false);
                      }
                    })();
                  }}
                >
                  {t("invoices.voidConfirm")}
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={busy}
                  onClick={() => setVoidConfirmOpen(false)}
                >
                  {t("invoices.cancel")}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <p className={metaTextClass}>{t("invoices.selectInvoice")}</p>
      )}
      {selected && fullscreenOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("invoices.fullscreenReader")}
          className="fixed inset-0 z-50 flex flex-col bg-background"
        >
          <InvoicePdfToolbar
            className="flex items-center justify-end gap-2 border-b border-divider px-4 py-3"
            buttonClass={secondaryButtonClass}
            downloadAriaLabel={t("invoices.downloadInvoice", {
              number: selected.invoiceNumber,
            })}
            closeAriaLabel={t("invoices.closeFullscreenReader")}
            downloadDisabled={downloadingId === selected.id}
            downloading={downloadingId === selected.id}
            onDownload={() => onDownload(selected)}
            onClose={() => setFullscreenOpen(false)}
          />
          <iframe
            title={t("invoices.fullscreenReader")}
            src={`${pdfUrl(selected.id)}#toolbar=0`}
            className="min-h-0 w-full flex-1 border-0"
          />
        </div>
      ) : null}
    </div>
  );
}

function StatusPill({ status }: { status: string }) {
  const { t } = useTranslation();
  const label =
    status === "issued"
      ? t("invoices.statusIssued")
      : status === "sent"
        ? t("invoices.statusSent")
        : status;
  return (
    <span className="rounded-md border border-divider px-2 py-0.5 text-xs font-medium text-muted">
      {label}
    </span>
  );
}
