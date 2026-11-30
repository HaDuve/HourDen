import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import i18n from "./i18n/i18n.js";
import ReportPage from "./ReportPage.js";
import { mockDesktopViewport } from "./test/viewport.js";

const bandaoClient = {
  id: "c0000000-0000-4000-8000-000000000001",
  name: "Bandao",
  defaultRate: 60,
  legalName: "BANDAO Guidance GmbH",
  addressLine1: null,
  addressLine2: null,
  invoicePrefix: null,
  invoiceNumberSeqBeforeYear: false,
  recipientEmail: null,
  emailGreetingName: null,
  invoiceEmailSubject: null,
  invoiceEmailBody: null,
  billingCycle: null as { from: string; to: string } | null,
};

const hannahClient = {
  ...bandaoClient,
  id: "c0000000-0000-4000-8000-000000000002",
  name: "Hannah",
  defaultRate: 80,
  billingCycle: null as { from: string; to: string } | null,
};

function renderReportPage(initialPath = "/report") {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <ReportPage />
    </MemoryRouter>,
  );
}

function reportFetchMock(clients: unknown[] = []) {
  return vi.fn().mockImplementation((url: string) => {
    if (url === "/api/clients") {
      return Promise.resolve({
        ok: true,
        json: async () => ({ clients }),
      });
    }
    if (url === "/api/invoices") {
      return Promise.resolve({
        ok: true,
        json: async () => ({ invoices: [] }),
      });
    }
    if (url.startsWith("/api/reports?")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({ from: "2026-06-01", to: "2026-06-30", clients: [] }),
      });
    }
    return Promise.reject(new Error(`Unexpected fetch: ${url}`));
  });
}

describe("ReportPage", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows a clear empty state when there is no billable time in the range", async () => {
    vi.stubGlobal("fetch", reportFetchMock());

    renderReportPage();

    await waitFor(() => {
      expect(
        screen.getByText("No billable time in this date range."),
      ).toBeInTheDocument();
    });
  });

  it("shows the German empty state when the active locale is de", async () => {
    await i18n.changeLanguage("de");
    vi.stubGlobal("fetch", reportFetchMock());

    renderReportPage();

    await waitFor(() => {
      expect(
        screen.getByText("Keine abrechenbare Zeit in diesem Zeitraum."),
      ).toBeInTheDocument();
    });
  });

  it("sets the date range to last month when the last month quick control is clicked", async () => {
    vi.stubGlobal("fetch", reportFetchMock());
    vi.setSystemTime(new Date(2026, 5, 18));

    renderReportPage();

    await waitFor(() => {
      expect(screen.getByLabelText(/^from$/i)).toHaveValue("2026-06-01");
    });

    fireEvent.click(screen.getByRole("button", { name: /^last month$/i }));

    await waitFor(() => {
      expect(screen.getByLabelText(/^from$/i)).toHaveValue("2026-05-01");
      expect(screen.getByLabelText(/^to$/i)).toHaveValue("2026-05-31");
    });
  });

  it("defaults the Client selector to All clients", async () => {
    vi.stubGlobal("fetch", reportFetchMock([bandaoClient, hannahClient]));

    renderReportPage();

    await waitFor(() => {
      expect(screen.getByLabelText(/^client$/i)).toHaveValue("");
    });
    expect(screen.getByLabelText(/^client$/i)).toHaveDisplayValue("All clients");
  });

  it("requests the report with clientId when a Client is selected", async () => {
    const fetchMock = reportFetchMock([bandaoClient, hannahClient]);
    vi.stubGlobal("fetch", fetchMock);
    vi.setSystemTime(new Date(2026, 5, 18));

    renderReportPage();

    await waitFor(() => {
      expect(screen.getByLabelText(/^client$/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/^client$/i), {
      target: { value: bandaoClient.id },
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(`clientId=${bandaoClient.id}`),
      );
    });
  });

  it("prefills a sliding Billing Cycle when selecting a Client", async () => {
    const cycleClient = {
      ...bandaoClient,
      billingCycle: { from: "2026-10-25", to: "2026-11-24" },
    };
    vi.stubGlobal("fetch", reportFetchMock([cycleClient]));
    vi.setSystemTime(new Date(2026, 11, 5));

    renderReportPage();

    await waitFor(() => {
      expect(screen.getByLabelText(/^client$/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/^client$/i), {
      target: { value: cycleClient.id },
    });

    await waitFor(() => {
      expect(screen.getByLabelText(/^from$/i)).toHaveValue("2026-10-25");
      expect(screen.getByLabelText(/^to$/i)).toHaveValue("2026-11-24");
    });
  });

  it("steps one Billing Cycle with the period controls for a Client with a cycle", async () => {
    const cycleClient = {
      ...bandaoClient,
      billingCycle: { from: "2026-10-25", to: "2026-11-24" },
    };
    vi.stubGlobal("fetch", reportFetchMock([cycleClient]));
    vi.setSystemTime(new Date(2026, 11, 5));

    renderReportPage();

    await waitFor(() => {
      expect(screen.getByLabelText(/^client$/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/^client$/i), {
      target: { value: cycleClient.id },
    });

    await waitFor(() => {
      expect(screen.getByLabelText(/^from$/i)).toHaveValue("2026-10-25");
    });

    fireEvent.click(screen.getByRole("button", { name: /^next period$/i }));

    await waitFor(() => {
      expect(screen.getByLabelText(/^from$/i)).toHaveValue("2026-11-25");
      expect(screen.getByLabelText(/^to$/i)).toHaveValue("2026-12-24");
    });
  });

  it("uses calendar months when selecting a Client without a cycle", async () => {
    vi.stubGlobal("fetch", reportFetchMock([bandaoClient]));
    vi.setSystemTime(new Date(2026, 5, 18));

    renderReportPage();

    await waitFor(() => {
      expect(screen.getByLabelText(/^from$/i)).toHaveValue("2026-06-01");
    });

    fireEvent.change(screen.getByLabelText(/^client$/i), {
      target: { value: bandaoClient.id },
    });

    await waitFor(() => {
      expect(screen.getByLabelText(/^from$/i)).toHaveValue("2026-06-01");
      expect(screen.getByLabelText(/^to$/i)).toHaveValue("2026-06-30");
    });

    fireEvent.click(screen.getByRole("button", { name: /^previous month$/i }));

    await waitFor(() => {
      expect(screen.getByLabelText(/^from$/i)).toHaveValue("2026-05-01");
      expect(screen.getByLabelText(/^to$/i)).toHaveValue("2026-05-31");
    });
  });

  it("does not save the Billing Cycle when dates are edited by hand", async () => {
    const cycleClient = {
      ...bandaoClient,
      billingCycle: { from: "2026-10-25", to: "2026-11-24" },
    };
    const fetchMock = reportFetchMock([cycleClient]);
    vi.stubGlobal("fetch", fetchMock);
    vi.setSystemTime(new Date(2026, 11, 5));

    renderReportPage();

    await waitFor(() => {
      expect(screen.getByLabelText(/^client$/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/^client$/i), {
      target: { value: cycleClient.id },
    });

    await waitFor(() => {
      expect(screen.getByLabelText(/^from$/i)).toHaveValue("2026-10-25");
    });

    fireEvent.change(screen.getByLabelText(/^from$/i), {
      target: { value: "2026-10-01" },
    });

    await waitFor(() => {
      expect(screen.getByLabelText(/^from$/i)).toHaveValue("2026-10-01");
    });

    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringMatching(/^\/api\/clients\//),
      expect.objectContaining({ method: "PATCH" }),
    );
  });

  it("round-trips clientId and range via URL search params", async () => {
    vi.stubGlobal("fetch", reportFetchMock([bandaoClient]));
    vi.setSystemTime(new Date(2026, 5, 18));

    renderReportPage(
      `/report?clientId=${bandaoClient.id}&from=2026-05-01&to=2026-05-31`,
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/^client$/i)).toHaveValue(bandaoClient.id);
      expect(screen.getByLabelText(/^from$/i)).toHaveValue("2026-05-01");
      expect(screen.getByLabelText(/^to$/i)).toHaveValue("2026-05-31");
    });
  });

  it("exports CSV with the Client filter and selected range", async () => {
    const fetchMock = reportFetchMock([bandaoClient]);
    fetchMock.mockImplementation((url: string) => {
      if (url === "/api/clients") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ clients: [bandaoClient] }),
        });
      }
      if (url === "/api/invoices") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ invoices: [] }),
        });
      }
      if (url.startsWith("/api/reports/export?")) {
        return Promise.resolve({
          ok: true,
          blob: async () => new Blob(["csv"], { type: "text/csv" }),
          headers: {
            get: (name: string) =>
              name === "Content-Disposition"
                ? 'attachment; filename="report.csv"'
                : null,
          },
        });
      }
      if (url.startsWith("/api/reports?")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ from: "2026-06-01", to: "2026-06-30", clients: [] }),
        });
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.setSystemTime(new Date(2026, 5, 18));

    renderReportPage();

    await waitFor(() => {
      expect(screen.getByLabelText(/^client$/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/^client$/i), {
      target: { value: bandaoClient.id },
    });

    await waitFor(() => {
      expect(screen.getByLabelText(/^from$/i)).toHaveValue("2026-06-01");
    });

    fireEvent.click(screen.getByRole("button", { name: /^export csv$/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringMatching(
          new RegExp(
            `/api/reports/export\\?.*clientId=${bandaoClient.id}.*from=2026-06-01.*to=2026-06-30|/api/reports/export\\?.*from=2026-06-01.*to=2026-06-30.*clientId=${bandaoClient.id}`,
          ),
        ),
      );
    });
  });

  it("shows German Client selector labels when the active locale is de", async () => {
    await i18n.changeLanguage("de");
    vi.stubGlobal("fetch", reportFetchMock([bandaoClient]));

    renderReportPage();

    await waitFor(() => {
      expect(screen.getByLabelText(/^kunde$/i)).toHaveDisplayValue("Alle Kunden");
    });
  });

  it("formats amounts and dates for German locale", async () => {
    await i18n.changeLanguage("de");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (url === "/api/clients") {
          return Promise.resolve({
            ok: true,
            json: async () => ({ clients: [] }),
          });
        }
        if (url === "/api/invoices") {
          return Promise.resolve({
            ok: true,
            json: async () => ({ invoices: [] }),
          });
        }
        if (url.startsWith("/api/reports?")) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              from: "2026-06-01",
              to: "2026-06-30",
              clients: [
                {
                  clientId: "c1",
                  clientName: "Acme",
                  totalDurationMinutes: 60,
                  totalAmount: 1234.56,
                  lines: [
                    {
                      date: "2026-06-15",
                      description: "Work",
                      durationMinutes: 60,
                      amount: 1234.56,
                    },
                  ],
                },
              ],
            }),
          });
        }
        return Promise.reject(new Error(`Unexpected fetch: ${url}`));
      }),
    );

    renderReportPage();

    await waitFor(() => {
      expect(screen.getAllByText(/1\.234,56/).length).toBeGreaterThan(0);
      expect(screen.getByText("15.06.2026")).toBeInTheDocument();
    });
  });

  it("renders line duration and amount with tabular numeric styling on desktop", async () => {
    mockDesktopViewport();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (url === "/api/clients") {
          return Promise.resolve({
            ok: true,
            json: async () => ({ clients: [] }),
          });
        }
        if (url === "/api/invoices") {
          return Promise.resolve({
            ok: true,
            json: async () => ({ invoices: [] }),
          });
        }
        if (url.startsWith("/api/reports?")) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              from: "2026-06-01",
              to: "2026-06-30",
              clients: [
                {
                  clientId: "c1",
                  clientName: "Acme",
                  totalDurationMinutes: 90,
                  totalAmount: 150,
                  lines: [
                    {
                      date: "2026-06-15",
                      description: "Work",
                      durationMinutes: 90,
                      amount: 150,
                    },
                  ],
                },
              ],
            }),
          });
        }
        return Promise.reject(new Error(`Unexpected fetch: ${url}`));
      }),
    );

    renderReportPage();

    await waitFor(() => {
      expect(screen.getByText("Work")).toBeInTheDocument();
    });

    const line = screen.getByText("Work").closest("li");
    expect(line).not.toBeNull();
    const amountNode = within(line as HTMLElement).getByText(/€150\.00/);
    expect(amountNode).toHaveClass("tabular-nums", "font-numeric");
  });
});
