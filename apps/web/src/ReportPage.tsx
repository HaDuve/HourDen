import type { Client, ClientReport } from "@hourden/domain";
import {
  formatDurationHMM,
  previousBillingPeriod,
  shiftBillingPeriod,
  suggestBillingPeriod,
} from "@hourden/domain";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { DateRangeFilter } from "./DateRangeFilter.js";
import {
  billingPeriodFromSearchParams,
  currentMonthRange,
  shiftMonthRange,
  type DateRange,
} from "./date-range.js";
import { PageMain } from "./layout/PageMain.js";
import { mobilePrimaryButtonClass } from "./layout/tap-targets.js";
import {
  cardClass,
  emptyStateClass,
  errorBannerClass,
  fieldLabelClass,
  metaTextClass,
  numericMetaValueClass,
  pageTitleClass,
  panelClass,
  selectClass,
} from "./layout/ui-classes.js";
import { useIsMobile } from "./layout/use-is-mobile.js";
import { useLocaleFormat } from "./locale/use-locale-format.js";

type ReportResponse = {
  from: string;
  to: string;
  clients: ClientReport[];
};

type InvoicePeriodRef = {
  clientId: string;
  periodStart: string;
  periodEnd: string;
  status: string;
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function clientIdFromSearchParams(searchParams: URLSearchParams): string {
  const clientId = searchParams.get("clientId");
  if (!clientId || !UUID_RE.test(clientId)) {
    return "";
  }
  return clientId;
}

function reportQuery(from: string, to: string, clientId: string): string {
  const params = new URLSearchParams({ from, to });
  if (clientId) {
    params.set("clientId", clientId);
  }
  return params.toString();
}

async function fetchReport(
  from: string,
  to: string,
  clientId: string,
): Promise<ReportResponse> {
  const res = await fetch(`/api/reports?${reportQuery(from, to, clientId)}`);
  if (!res.ok) {
    throw new Error(`Failed to load report (${res.status})`);
  }
  return res.json() as Promise<ReportResponse>;
}

async function fetchClients(): Promise<Client[]> {
  const res = await fetch("/api/clients");
  if (!res.ok) {
    throw new Error(`Failed to load clients (${res.status})`);
  }
  const data = (await res.json()) as { clients: Client[] };
  return data.clients;
}

async function fetchInvoicePeriods(): Promise<InvoicePeriodRef[]> {
  const res = await fetch("/api/invoices");
  if (!res.ok) {
    throw new Error(`Failed to load invoices (${res.status})`);
  }
  const data = (await res.json()) as {
    invoices?: Array<{
      clientId: string;
      periodStart: string;
      periodEnd: string;
      status: string;
    }>;
  };
  return (data.invoices ?? []).map((invoice) => ({
    clientId: invoice.clientId,
    periodStart: invoice.periodStart,
    periodEnd: invoice.periodEnd,
    status: invoice.status,
  }));
}

export default function ReportPage() {
  const { t } = useTranslation();
  const { formatCurrency, formatIsoDate } = useLocaleFormat();
  const [searchParams, setSearchParams] = useSearchParams();
  const periodFromUrl = billingPeriodFromSearchParams(searchParams);
  const initialRange = periodFromUrl ?? currentMonthRange();
  const initialClientId = clientIdFromSearchParams(searchParams);
  const isMobile = useIsMobile();
  const primaryButtonClass = mobilePrimaryButtonClass(isMobile);
  const [clientOptions, setClientOptions] = useState<Client[]>([]);
  const [invoicePeriods, setInvoicePeriods] = useState<InvoicePeriodRef[]>([]);
  const [clientId, setClientId] = useState(initialClientId);
  const [from, setFrom] = useState(initialRange.from);
  const [to, setTo] = useState(initialRange.to);
  const [clients, setClients] = useState<ClientReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const skipClientPeriodSuggestionRef = useRef(
    periodFromUrl !== null && initialClientId !== "",
  );
  const periodSuggestionClientIdRef = useRef<string | null>(
    periodFromUrl !== null && initialClientId !== "" ? initialClientId : null,
  );

  const selectedClient = useMemo(
    () => clientOptions.find((client) => client.id === clientId) ?? null,
    [clientId, clientOptions],
  );

  const suggestedPeriod = useMemo(() => {
    if (!selectedClient) {
      return null;
    }
    return suggestBillingPeriod(
      selectedClient.billingCycle,
      invoicePeriods
        .filter((invoice) => invoice.clientId === selectedClient.id)
        .map((invoice) => ({
          periodStart: invoice.periodStart,
          periodEnd: invoice.periodEnd,
          status: invoice.status,
        })),
    );
  }, [invoicePeriods, selectedClient]);

  const cycleAware = selectedClient?.billingCycle != null;

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [loadedClients, loadedInvoices] = await Promise.all([
          fetchClients(),
          fetchInvoicePeriods(),
        ]);
        if (!active) {
          return;
        }
        setClientOptions(loadedClients);
        setInvoicePeriods(loadedInvoices);
      } catch {
        if (active) {
          setError(t("report.loadFailed"));
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [t]);

  useEffect(() => {
    if (!clientId || clientOptions.length === 0) {
      return;
    }
    if (skipClientPeriodSuggestionRef.current) {
      skipClientPeriodSuggestionRef.current = false;
      periodSuggestionClientIdRef.current = clientId;
      return;
    }
    if (periodSuggestionClientIdRef.current === clientId) {
      return;
    }
    periodSuggestionClientIdRef.current = clientId;
    if (!suggestedPeriod) {
      return;
    }
    setFrom(suggestedPeriod.from);
    setTo(suggestedPeriod.to);
  }, [clientId, clientOptions.length, suggestedPeriod]);

  useEffect(() => {
    const params = new URLSearchParams();
    if (clientId) {
      params.set("clientId", clientId);
    }
    params.set("from", from);
    params.set("to", to);
    setSearchParams(params, { replace: true });
  }, [clientId, from, to, setSearchParams]);

  useEffect(() => {
    let active = true;

    setLoading(true);
    setError(null);

    void (async () => {
      try {
        const report = await fetchReport(from, to, clientId);
        if (!active) {
          return;
        }
        setClients(report.clients);
      } catch {
        if (!active) {
          return;
        }
        setError(t("report.loadFailed"));
        setClients([]);
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [from, to, clientId, t]);

  async function handleExport() {
    setExporting(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/reports/export?${reportQuery(from, to, clientId)}`,
      );
      if (!res.ok) {
        throw new Error(`Failed to export report (${res.status})`);
      }
      const blob = await res.blob();
      const disposition = res.headers.get("Content-Disposition") ?? "";
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match?.[1] ?? `report_${from}_${to}.csv`;

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      setError(t("report.exportFailed"));
    } finally {
      setExporting(false);
    }
  }

  function handleClientChange(nextClientId: string) {
    periodSuggestionClientIdRef.current = null;
    setClientId(nextClientId);
  }

  function handleRangeChange(range: DateRange) {
    setFrom(range.from);
    setTo(range.to);
  }

  return (
    <PageMain>
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <h1 className={pageTitleClass}>{t("report.title")}</h1>
        <button
          type="button"
          onClick={() => void handleExport()}
          disabled={exporting || loading}
          className={primaryButtonClass}
        >
          {exporting ? t("report.exporting") : t("report.exportCsv")}
        </button>
      </div>

      <div className={`mb-8 flex flex-wrap gap-6 ${panelClass}`}>
        <label
          className={`flex min-w-[12rem] flex-1 flex-col gap-1 ${fieldLabelClass}`}
        >
          {t("report.client")}
          <select
            value={clientId}
            onChange={(e) => handleClientChange(e.target.value)}
            className={`${selectClass}${isMobile ? " min-h-11 w-full" : ""}`}
          >
            <option value="">{t("report.allClients")}</option>
            {clientOptions.map((client) => (
              <option key={client.id} value={client.id}>
                {client.name}
              </option>
            ))}
          </select>
        </label>
        <DateRangeFilter
          from={from}
          to={to}
          onChange={handleRangeChange}
          shiftRange={
            cycleAware
              ? (range, delta) => shiftBillingPeriod(range, delta)
              : shiftMonthRange
          }
          thisRange={
            cycleAware && suggestedPeriod
              ? () => suggestedPeriod
              : undefined
          }
          lastRange={
            cycleAware && suggestedPeriod
              ? () => previousBillingPeriod(suggestedPeriod)
              : undefined
          }
        />
      </div>

      {error ? (
        <p className={`mb-4 ${errorBannerClass}`}>
          {error}
        </p>
      ) : null}

      {loading ? (
        <p className={metaTextClass}>{t("report.loading")}</p>
      ) : clients.length === 0 ? (
        <p className={`${emptyStateClass} py-6`}>
          {t("report.empty")}
        </p>
      ) : (
        <div className="space-y-8">
          {clients.map((client) => (
            <section key={client.clientName}>
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2 border-b border-divider pb-2">
                <h2 className="text-lg font-medium text-content">
                  {client.clientName || t("report.noClient")}
                </h2>
                <p className={numericMetaValueClass}>
                  {formatDurationHMM(client.totalDurationMinutes)} ·{" "}
                  {formatCurrency(client.totalAmount)}
                </p>
              </div>
              <ul className="space-y-2">
                {client.lines.map((line) =>
                  isMobile ? (
                    <li
                      key={`${line.date}-${line.description}`}
                      data-testid="report-line-card"
                      className={`${cardClass} p-3`}
                    >
                      <dl className="grid gap-2 text-sm">
                        <div className="flex justify-between gap-3">
                          <dt className="text-muted">{t("report.date")}</dt>
                          <dd className="text-content">
                            {formatIsoDate(line.date)}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3">
                          <dt className="text-muted">{t("report.description")}</dt>
                          <dd className="text-right text-content">
                            {line.description}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3">
                          <dt className="text-muted">{t("report.duration")}</dt>
                          <dd className={numericMetaValueClass}>
                            {formatDurationHMM(line.durationMinutes)}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3">
                          <dt className="text-muted">{t("report.amount")}</dt>
                          <dd className={numericMetaValueClass}>
                            {formatCurrency(line.amount)}
                          </dd>
                        </div>
                      </dl>
                    </li>
                  ) : (
                    <li
                      key={`${line.date}-${line.description}`}
                      className="flex flex-wrap items-baseline justify-between gap-2 text-sm"
                    >
                      <span className="text-content">
                        <span className="text-muted">
                          {formatIsoDate(line.date)}
                        </span>{" "}
                        {line.description}
                      </span>
                      <span className={numericMetaValueClass}>
                        {formatDurationHMM(line.durationMinutes)} ·{" "}
                        {formatCurrency(line.amount)}
                      </span>
                    </li>
                  ),
                )}
              </ul>
            </section>
          ))}
        </div>
      )}
    </PageMain>
  );
}
